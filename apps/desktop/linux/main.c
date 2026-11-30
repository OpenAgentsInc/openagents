// Firm reason: 6 (Linux GTK 4 + WebKitGTK 6.0 + WorkOS auth + oa-worker process host for the bare Coax + @effect/ui desktop app).
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <libsoup/soup.h>
#include <webkit/webkit.h>

#include "Bridge.h"

#define OA_PATH_MAX 4096
#define OA_MAX_RECENT_CWDS 8
#define OA_STDERR_TAIL_MAX 4096
#define OA_DEFAULT_API_ORIGIN "https://openagents.com"
#define OA_DEFAULT_CONVEX_URL "https://convex.openagents.com"
#define OA_WORKOS_ORIGIN "https://api.workos.com"

typedef struct {
  char origin[256];
  char account_id[256];
  char email[320];
  char label[320];
  char workos_user_id[256];
  char access_token[4096];
  char refresh_token[4096];
  gint64 expires_at_ms;
} BareAuthSession;

typedef struct {
  char token[4096];
  gint64 expires_at_ms;
  char account_id[256];
  char convex_url[512];
} BareSyncGrant;

typedef struct {
  GtkApplication *app;
  GtkWindow *window;
  WebKitWebView *view;

  char exe_dir[OA_PATH_MAX];
  char web_root[OA_PATH_MAX + 64];
  char worker_path[OA_PATH_MAX + 64];
  char api_origin[256];
  char cwd[OA_PATH_MAX];
  char session_id[64];
  GPtrArray *recent_cwds;  // char*

  // WorkOS auth state (persisted 0600 in ~/.config/openagents/desktop-auth.json)
  BareAuthSession auth;
  BareSyncGrant sync_grant;
  gboolean auth_verified;
  gboolean auth_check_in_flight;
  char pending_magic_token[1024];
  char pending_magic_email[320];

  // Active Linux OAuth PKCE loopback HTTP listener (RFC 8252: 127.0.0.1:<ephemeral-port>)
  int oauth_sock_fd;
  uint16_t oauth_port;
  guint oauth_watch_id;
  guint oauth_timeout_id;
  char oauth_redirect_uri[384];
  char oauth_rpc_id[128];
  char oauth_verifier[128];
  char oauth_state[160];
  char oauth_email_hint[320];

  // oa-worker child process (strictly spawned only when auth_verified == TRUE)
  GPid worker_pid;
  int stdin_fd;
  GIOChannel *stdout_ch;
  GIOChannel *stderr_ch;
  guint stdout_watch;
  guint stderr_watch;
  GString *stdout_buf;
  GString *stderr_tail;
  GPtrArray *pending_lines;  // char*
  gsize worker_gen;
  gboolean worker_ready;
  gboolean turn_active;
  gboolean shutting_down;
  gboolean restarting;
  gboolean picking_dir;

  // Unified auto-updater state (#14189)
  char update_origin[256];
  char build_channel[16];
  char build_version[64];
  gint64 build_number;
  char build_commit[64];
  char build_short_commit[16];
  char build_arch[16];
  char build_repo_path[OA_PATH_MAX];

  char update_status[24];
  char update_latest_version[64];
  gint64 update_latest_build;
  char update_latest_commit[16];
  char update_summary[256];
  char update_artifact_url[512];
  char update_artifact_sha256[80];
  char update_artifact_format[24];
  char update_apply_mode[24];
  char update_detail[256];
  gboolean update_can_auto_apply;
  gboolean update_check_in_flight;
  gboolean update_apply_in_flight;
  gboolean update_deferred_until_turn_end;
  guint update_poll_sec;
  guint update_timer_id;
  guint update_initial_timer_id;
  gint64 update_last_check_ms;

  const char *cli_cwd;
  int exit_after_ms;
} BareLinuxHost;

static BareLinuxHost g;

static gboolean worker_ensure_started(void);
static void worker_stop_process(void);
static void worker_shutdown(void);
static void push_auth_state_to_web(void);
static void focus_web_input(void);
static void verify_auth_state_async(void);
static void push_update_state_to_web(void);
static void updater_check_async(gboolean force);
static void updater_apply(void);
static void updater_check_if_stale(void);
static void updater_on_turn_ended(void);

// ---------------------------------------------------------------- Path, time & JSON helpers

static gint64 now_ms(void) {
  return g_get_real_time() / 1000;
}

static void resolve_api_origin(void) {
  const char *env = g_getenv("OPENAGENTS_API_ORIGIN");
  if (env && (strcmp(env, "https://staging.openagents.com") == 0 ||
              g_str_has_prefix(env, "http://127.0.0.1:") ||
              g_str_has_prefix(env, "http://localhost:"))) {
    snprintf(g.api_origin, sizeof(g.api_origin), "%s", env);
    size_t len = strlen(g.api_origin);
    while (len > 0 && g.api_origin[len - 1] == '/') g.api_origin[--len] = '\0';
  } else {
    snprintf(g.api_origin, sizeof(g.api_origin), "%s", OA_DEFAULT_API_ORIGIN);
  }
}

static void resolve_exe_dir(const char *argv0, char *out, size_t cap) {
  char self_path[OA_PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", self_path, sizeof(self_path) - 1);
  if (n > 0) {
    self_path[n] = '\0';
    char *dir = g_path_get_dirname(self_path);
    snprintf(out, cap, "%s", dir);
    g_free(dir);
    return;
  }
  char *abs = g_canonicalize_filename(argv0 ? argv0 : ".", NULL);
  char *dir = g_path_get_dirname(abs);
  snprintf(out, cap, "%s", dir);
  g_free(dir);
  g_free(abs);
}

static char *canonical_existing_dir(const char *raw) {
  if (!raw) return NULL;
  char *trimmed = g_strstrip(g_strdup(raw));
  if (trimmed[0] == '\0') {
    g_free(trimmed);
    return NULL;
  }
  char *expanded = NULL;
  if (trimmed[0] == '~' && (trimmed[1] == '\0' || trimmed[1] == '/')) {
    const char *home = g_get_home_dir();
    expanded = g_strconcat(home ? home : "", trimmed + 1, NULL);
  } else {
    expanded = g_strdup(trimmed);
  }
  g_free(trimmed);

  char resolved[PATH_MAX];
  if (!realpath(expanded, resolved)) {
    g_free(expanded);
    return NULL;
  }
  g_free(expanded);

  struct stat st;
  if (stat(resolved, &st) != 0 || !S_ISDIR(st.st_mode)) {
    return NULL;
  }
  return g_strdup(resolved);
}

static char *config_file_path(const char *filename) {
  const char *xdg = g_getenv("XDG_CONFIG_HOME");
  if (xdg && xdg[0] != '\0') {
    return g_build_filename(xdg, "openagents", filename, NULL);
  }
  const char *home = g_get_home_dir();
  return g_build_filename(home ? home : "/tmp", ".config", "openagents", filename, NULL);
}

static char *desktop_state_file_path(void) {
  return config_file_path("desktop-state.json");
}

static char *desktop_auth_file_path(void) {
  return config_file_path("desktop-auth.json");
}

static char *json_node_to_string(JsonNode *node) {
  JsonGenerator *gen = json_generator_new();
  json_generator_set_root(gen, node);
  char *out = json_generator_to_data(gen, NULL);
  g_object_unref(gen);
  return out;
}

static const char *jobj_str(JsonObject *obj, const char *key, const char *fallback) {
  if (!obj || !json_object_has_member(obj, key)) return fallback;
  JsonNode *n = json_object_get_member(obj, key);
  if (!n || !JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_STRING) return fallback;
  return json_node_get_string(n);
}

static gboolean jobj_int(JsonObject *obj, const char *key, gint64 *out) {
  if (!obj || !json_object_has_member(obj, key)) return FALSE;
  JsonNode *n = json_object_get_member(obj, key);
  if (!n || !JSON_NODE_HOLDS_VALUE(n)) return FALSE;
  GType t = json_node_get_value_type(n);
  if (t == G_TYPE_INT64) {
    *out = json_node_get_int(n);
    return TRUE;
  }
  if (t == G_TYPE_DOUBLE) {
    *out = (gint64)json_node_get_double(n);
    return TRUE;
  }
  return FALSE;
}

static gboolean jobj_bool(JsonObject *obj, const char *key, gboolean fallback) {
  if (!obj || !json_object_has_member(obj, key)) return fallback;
  JsonNode *n = json_object_get_member(obj, key);
  if (!n || !JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_BOOLEAN) return fallback;
  return json_node_get_boolean(n);
}

static JsonObject *jobj_obj(JsonObject *obj, const char *key) {
  if (!obj || !json_object_has_member(obj, key)) return NULL;
  JsonNode *n = json_object_get_member(obj, key);
  if (!n || !JSON_NODE_HOLDS_OBJECT(n)) return NULL;
  return json_node_get_object(n);
}

static gboolean ptr_array_contains_str(GPtrArray *arr, const char *needle) {
  if (!arr || !needle) return FALSE;
  for (guint i = 0; i < arr->len; i++) {
    if (strcmp((const char *)arr->pdata[i], needle) == 0) return TRUE;
  }
  return FALSE;
}

static gboolean constant_time_equal(const char *a, const char *b) {
  if (!a || !b) return FALSE;
  size_t la = strlen(a), lb = strlen(b);
  if (la == 0 || la != lb) return FALSE;
  unsigned char diff = 0;
  for (size_t i = 0; i < la; i++) diff |= (unsigned char)(a[i] ^ b[i]);
  return diff == 0;
}

static char *base64url_encode(const uint8_t *bytes, size_t len) {
  char *b64 = g_base64_encode(bytes, len);
  size_t n = strlen(b64);
  for (size_t i = 0; i < n; i++) {
    if (b64[i] == '+') b64[i] = '-';
    else if (b64[i] == '/') b64[i] = '_';
  }
  while (n > 0 && b64[n - 1] == '=') b64[--n] = '\0';
  return b64;
}

static gboolean fill_random_bytes(uint8_t *buf, size_t len) {
  int fd = open("/dev/urandom", O_RDONLY);
  if (fd < 0) return FALSE;
  size_t off = 0;
  while (off < len) {
    ssize_t n = read(fd, buf + off, len - off);
    if (n <= 0) {
      if (n < 0 && errno == EINTR) continue;
      close(fd);
      return FALSE;
    }
    off += (size_t)n;
  }
  close(fd);
  return TRUE;
}

// ---------------------------------------------------------------- Auth session persistence (0600)

static void save_auth_session(const BareAuthSession *sess) {
  char *path = desktop_auth_file_path();
  char *dir = g_path_get_dirname(path);
  g_mkdir_with_parents(dir, 0700);
  g_free(dir);

  JsonObject *root = json_object_new();
  json_object_set_string_member(root, "origin", sess->origin);
  json_object_set_string_member(root, "accountId", sess->account_id);
  json_object_set_string_member(root, "email", sess->email);
  json_object_set_string_member(root, "label", sess->label);
  if (sess->workos_user_id[0] != '\0') {
    json_object_set_string_member(root, "workosUserId", sess->workos_user_id);
  }
  json_object_set_string_member(root, "accessToken", sess->access_token);
  json_object_set_string_member(root, "refreshToken", sess->refresh_token);
  json_object_set_int_member(root, "expiresAtMs", sess->expires_at_ms);

  JsonNode *node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(node, root);
  JsonGenerator *gen = json_generator_new();
  json_generator_set_pretty(gen, TRUE);
  json_generator_set_root(gen, node);
  gsize len = 0;
  char *text = json_generator_to_data(gen, &len);
  if (g_file_set_contents(path, text, (gssize)len, NULL)) {
    (void)chmod(path, 0600);
  }
  g_free(text);
  g_object_unref(gen);
  json_node_unref(node);
  g_free(path);
}

static gboolean load_auth_session(BareAuthSession *out) {
  memset(out, 0, sizeof(*out));
  char *path = desktop_auth_file_path();
  char *raw = NULL;
  gsize raw_len = 0;
  if (!g_file_get_contents(path, &raw, &raw_len, NULL)) {
    g_free(path);
    return FALSE;
  }
  g_free(path);

  gboolean ok = FALSE;
  JsonParser *p = json_parser_new();
  if (json_parser_load_from_data(p, raw, (gssize)raw_len, NULL)) {
    JsonNode *root = json_parser_get_root(p);
    if (root && JSON_NODE_HOLDS_OBJECT(root)) {
      JsonObject *obj = json_node_get_object(root);
      const char *orig = jobj_str(obj, "origin", "");
      const char *acct = jobj_str(obj, "accountId", "");
      const char *access = jobj_str(obj, "accessToken", "");
      if (strcmp(orig, g.api_origin) == 0 && acct[0] != '\0' && access[0] != '\0') {
        snprintf(out->origin, sizeof(out->origin), "%s", orig);
        snprintf(out->account_id, sizeof(out->account_id), "%s", acct);
        snprintf(out->email, sizeof(out->email), "%s", jobj_str(obj, "email", ""));
        snprintf(out->label, sizeof(out->label), "%s", jobj_str(obj, "label", ""));
        snprintf(out->workos_user_id, sizeof(out->workos_user_id), "%s", jobj_str(obj, "workosUserId", ""));
        snprintf(out->access_token, sizeof(out->access_token), "%s", access);
        snprintf(out->refresh_token, sizeof(out->refresh_token), "%s", jobj_str(obj, "refreshToken", ""));
        gint64 exp = 0;
        if (jobj_int(obj, "expiresAtMs", &exp)) out->expires_at_ms = exp;
        ok = TRUE;
      }
    }
  }
  g_object_unref(p);
  g_free(raw);
  return ok;
}

static void clear_auth_session(void) {
  memset(&g.auth, 0, sizeof(g.auth));
  memset(&g.sync_grant, 0, sizeof(g.sync_grant));
  g.auth_verified = FALSE;
  g.pending_magic_token[0] = '\0';
  g.pending_magic_email[0] = '\0';
  char *path = desktop_auth_file_path();
  (void)unlink(path);
  g_free(path);
}

// ---------------------------------------------------------------- Desktop directory state persistence

static void load_persisted_state(char **out_cwd, GPtrArray *out_recent) {
  if (out_cwd) *out_cwd = NULL;
  char *state_path = desktop_state_file_path();
  char *raw = NULL;
  gsize raw_len = 0;
  if (g_file_get_contents(state_path, &raw, &raw_len, NULL)) {
    JsonParser *p = json_parser_new();
    if (json_parser_load_from_data(p, raw, (gssize)raw_len, NULL)) {
      JsonNode *root = json_parser_get_root(p);
      if (root && JSON_NODE_HOLDS_OBJECT(root)) {
        JsonObject *obj = json_node_get_object(root);
        if (out_cwd) {
          const char *c = jobj_str(obj, "cwd", NULL);
          if (c) *out_cwd = canonical_existing_dir(c);
        }
        if (out_recent && json_object_has_member(obj, "recentCwds")) {
          JsonNode *rn = json_object_get_member(obj, "recentCwds");
          if (rn && JSON_NODE_HOLDS_ARRAY(rn)) {
            JsonArray *arr = json_node_get_array(rn);
            guint n = json_array_get_length(arr);
            for (guint i = 0; i < n; i++) {
              const char *entry = json_array_get_string_element(arr, i);
              char *canon = canonical_existing_dir(entry);
              if (canon && !ptr_array_contains_str(out_recent, canon)) {
                g_ptr_array_add(out_recent, canon);
              } else {
                g_free(canon);
              }
            }
          }
        }
      }
    }
    g_object_unref(p);
    g_free(raw);
  }
  g_free(state_path);
}

static void save_desktop_state(void) {
  // Merge existing on-disk recent directories so concurrent windows do not clobber each other.
  GPtrArray *disk_recent = g_ptr_array_new_with_free_func(g_free);
  load_persisted_state(NULL, disk_recent);

  GPtrArray *merged = g_ptr_array_new_with_free_func(g_free);
  if (g.cwd[0] != '\0') {
    g_ptr_array_add(merged, g_strdup(g.cwd));
  }
  if (g.recent_cwds) {
    for (guint i = 0; i < g.recent_cwds->len && merged->len < OA_MAX_RECENT_CWDS; i++) {
      const char *entry = (const char *)g.recent_cwds->pdata[i];
      if (!ptr_array_contains_str(merged, entry)) {
        g_ptr_array_add(merged, g_strdup(entry));
      }
    }
  }
  for (guint i = 0; i < disk_recent->len && merged->len < OA_MAX_RECENT_CWDS; i++) {
    const char *entry = (const char *)disk_recent->pdata[i];
    if (!ptr_array_contains_str(merged, entry)) {
      g_ptr_array_add(merged, g_strdup(entry));
    }
  }
  g_ptr_array_unref(disk_recent);
  if (g.recent_cwds) g_ptr_array_unref(g.recent_cwds);
  g.recent_cwds = merged;

  char *path = desktop_state_file_path();
  char *dir = g_path_get_dirname(path);
  g_mkdir_with_parents(dir, 0700);
  g_free(dir);

  JsonObject *root = json_object_new();
  json_object_set_string_member(root, "cwd", g.cwd);
  JsonArray *recent = json_array_new();
  if (g.recent_cwds) {
    for (guint i = 0; i < g.recent_cwds->len; i++) {
      json_array_add_string_element(recent, (const char *)g.recent_cwds->pdata[i]);
    }
  }
  json_object_set_array_member(root, "recentCwds", recent);

  JsonNode *node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(node, root);
  JsonGenerator *gen = json_generator_new();
  json_generator_set_pretty(gen, TRUE);
  json_generator_set_root(gen, node);
  gsize len = 0;
  char *text = json_generator_to_data(gen, &len);
  (void)g_file_set_contents(path, text, (gssize)len, NULL);
  g_free(text);
  g_object_unref(gen);
  json_node_unref(node);
  g_free(path);
}

static void load_initial_directories(void) {
  g.recent_cwds = g_ptr_array_new_with_free_func(g_free);

  char *home = canonical_existing_dir(g_get_home_dir());
  if (!home) home = g_strdup("/");

  char *saved_cwd = NULL;
  GPtrArray *saved_recent = g_ptr_array_new_with_free_func(g_free);
  load_persisted_state(&saved_cwd, saved_recent);

  char *cli_dir = g.cli_cwd ? canonical_existing_dir(g.cli_cwd) : NULL;
  char *env_dir = canonical_existing_dir(g_getenv("OA_DESKTOP_CWD"));
  const char *recent_fallback = saved_recent->len > 0 ? (const char *)saved_recent->pdata[0] : NULL;
  const char *active = cli_dir ? cli_dir : (env_dir ? env_dir : (saved_cwd ? saved_cwd : (recent_fallback ? recent_fallback : home)));
  snprintf(g.cwd, sizeof(g.cwd), "%s", active);

  g_ptr_array_add(g.recent_cwds, g_strdup(g.cwd));
  for (guint i = 0; i < saved_recent->len && g.recent_cwds->len < OA_MAX_RECENT_CWDS; i++) {
    const char *entry = (const char *)saved_recent->pdata[i];
    if (!ptr_array_contains_str(g.recent_cwds, entry)) {
      g_ptr_array_add(g.recent_cwds, g_strdup(entry));
    }
  }

  g_ptr_array_unref(saved_recent);
  g_free(cli_dir);
  g_free(env_dir);
  g_free(saved_cwd);
  g_free(home);

  save_desktop_state();
}

static void generate_session_id(void) {
  guint32 r1 = g_random_int();
  guint32 r2 = g_random_int();
  snprintf(g.session_id, sizeof(g.session_id), "bare-%08x%04x", r1, r2 & 0xFFFFu);
}

// ---------------------------------------------------------------- WebView JS bridge

static void focus_web_input(void) {
  if (!g.view) return;
  gtk_widget_grab_focus(GTK_WIDGET(g.view));
  webkit_web_view_evaluate_javascript(
      g.view, "window.__oaBareFocus && window.__oaBareFocus();", -1, NULL, NULL, NULL, NULL, NULL);
}

static void push_raw_json_event_to_web(const char *json) {
  if (!g.view || !json) return;
  char *js = g_strconcat("window.__oaBareEvent && window.__oaBareEvent(", json, ");", NULL);
  webkit_web_view_evaluate_javascript(g.view, js, -1, NULL, NULL, NULL, NULL, NULL);
  g_free(js);
}

static void push_obj_event_to_web(JsonObject *obj) {
  JsonNode *node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(node, obj);
  char *json = json_node_to_string(node);
  push_raw_json_event_to_web(json);
  g_free(json);
  json_node_unref(node);
}

static void push_auth_state_to_web(void) {
  JsonObject *obj = json_object_new();
  json_object_set_string_member(obj, "kind", "auth");
  if (g.auth_verified && g.auth.account_id[0] != '\0') {
    json_object_set_string_member(obj, "state", "signed_in");
    json_object_set_string_member(obj, "accountId", g.auth.account_id);
    json_object_set_string_member(obj, "email", g.auth.email);
    json_object_set_string_member(obj, "label", g.auth.label[0] ? g.auth.label : g.auth.email);
  } else {
    json_object_set_string_member(obj, "state", "signed_out");
    json_object_set_string_member(obj, "accountId", "");
    json_object_set_string_member(obj, "email", "");
    json_object_set_string_member(obj, "label", "");
  }
  push_obj_event_to_web(obj);
}

static char *build_cwd_state_json(void) {
  JsonObject *obj = json_object_new();
  json_object_set_string_member(obj, "kind", "cwd");
  json_object_set_string_member(obj, "cwd", g.cwd);
  JsonArray *arr = json_array_new();
  if (g.recent_cwds) {
    for (guint i = 0; i < g.recent_cwds->len; i++) {
      json_array_add_string_element(arr, (const char *)g.recent_cwds->pdata[i]);
    }
  }
  json_object_set_array_member(obj, "recentCwds", arr);
  JsonNode *node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(node, obj);
  char *json = json_node_to_string(node);
  json_node_unref(node);
  return json;
}

static void push_cwd_state_to_web(void) {
  char *json = build_cwd_state_json();
  push_raw_json_event_to_web(json);
  g_free(json);
}

static void push_ack_to_web(const char *id, gboolean accepted) {
  if (!g.view) return;
  JsonArray *arr = json_array_new();
  json_array_add_string_element(arr, id ? id : "");
  JsonNode *node = json_node_new(JSON_NODE_ARRAY);
  json_node_take_array(node, arr);
  char *id_json = json_node_to_string(node);
  char *js = g_strdup_printf(
      "window.__oaBareAck && window.__oaBareAck(%s[0], %s);",
      id_json,
      accepted ? "true" : "false");
  webkit_web_view_evaluate_javascript(g.view, js, -1, NULL, NULL, NULL, NULL, NULL);
  g_free(js);
  g_free(id_json);
  json_node_unref(node);
}

static void push_rpc_reply_to_web(const char *id, JsonObject *payload) {
  if (!g.view || !id || id[0] == '\0') {
    if (payload) json_object_unref(payload);
    return;
  }
  JsonArray *id_arr = json_array_new();
  json_array_add_string_element(id_arr, id);
  JsonNode *id_node = json_node_new(JSON_NODE_ARRAY);
  json_node_take_array(id_node, id_arr);
  char *id_json = json_node_to_string(id_node);

  JsonNode *res_node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(res_node, payload);
  char *res_json = json_node_to_string(res_node);

  char *js = g_strdup_printf("window.__oaBareRpc && window.__oaBareRpc(%s[0], %s);", id_json, res_json);
  webkit_web_view_evaluate_javascript(g.view, js, -1, NULL, NULL, NULL, NULL, NULL);

  g_free(js);
  g_free(res_json);
  g_free(id_json);
  json_node_unref(res_node);
  json_node_unref(id_node);
}

// ---------------------------------------------------------------- libsoup-3.0 HTTPS helpers (worker thread)

typedef struct {
  int status;
  char *body;
  JsonParser *parser;
  JsonObject *json;
} HttpJsonResp;

static void http_json_resp_free(HttpJsonResp *r) {
  if (!r) return;
  if (r->parser) g_object_unref(r->parser);
  g_free(r->body);
  memset(r, 0, sizeof(*r));
}

static HttpJsonResp http_json_request(
    const char *origin,
    const char *method,
    const char *path,
    const char *json_body,
    const char *bearer_token) {
  HttpJsonResp resp;
  memset(&resp, 0, sizeof(resp));

  char *url = g_strconcat(origin, path, NULL);
  SoupSession *session = soup_session_new();
  soup_session_set_timeout(session, 25);
  SoupMessage *msg = soup_message_new(method, url);
  g_free(url);
  if (!msg) {
    g_object_unref(session);
    return resp;
  }

  SoupMessageHeaders *req_hdrs = soup_message_get_request_headers(msg);
  soup_message_headers_append(req_hdrs, "Accept", "application/json");
  if (bearer_token && bearer_token[0] != '\0') {
    char *auth_val = g_strconcat("Bearer ", bearer_token, NULL);
    soup_message_headers_append(req_hdrs, "Authorization", auth_val);
    g_free(auth_val);
  }
  if (json_body) {
    GBytes *bytes = g_bytes_new(json_body, strlen(json_body));
    soup_message_set_request_body_from_bytes(msg, "application/json", bytes);
    g_bytes_unref(bytes);
  }

  GError *err = NULL;
  GBytes *data = soup_session_send_and_read(session, msg, NULL, &err);
  if (err) {
    g_error_free(err);
  }
  resp.status = (int)soup_message_get_status(msg);
  if (data) {
    gsize sz = 0;
    const char *ptr = g_bytes_get_data(data, &sz);
    resp.body = g_strndup(ptr ? ptr : "", sz);
    g_bytes_unref(data);
    if (resp.body && resp.body[0] != '\0') {
      resp.parser = json_parser_new();
      if (json_parser_load_from_data(resp.parser, resp.body, -1, NULL)) {
        JsonNode *root = json_parser_get_root(resp.parser);
        if (root && JSON_NODE_HOLDS_OBJECT(root)) {
          resp.json = json_node_get_object(root);
        }
      }
    }
  }

  g_object_unref(msg);
  g_object_unref(session);
  return resp;
}

static const char *resp_error_message(const HttpJsonResp *r, const char *fallback) {
  if (r && r->json) {
    const char *e = jobj_str(r->json, "error", NULL);
    if (e && e[0] != '\0') return e;
    const char *m = jobj_str(r->json, "message", NULL);
    if (m && m[0] != '\0') return m;
  }
  return fallback;
}

static gboolean decode_session_from_json(
    JsonObject *obj,
    const char *origin,
    const char *fallback_email,
    BareAuthSession *out) {
  if (!obj) return FALSE;
  const char *access = jobj_str(obj, "access_token", "");
  const char *account = jobj_str(obj, "account", "");
  if (access[0] == '\0' || account[0] == '\0') return FALSE;

  memset(out, 0, sizeof(*out));
  snprintf(out->origin, sizeof(out->origin), "%s", origin);
  snprintf(out->account_id, sizeof(out->account_id), "%s", account);
  snprintf(out->access_token, sizeof(out->access_token), "%s", access);
  snprintf(out->refresh_token, sizeof(out->refresh_token), "%s", jobj_str(obj, "refresh_token", ""));
  gint64 expires_in = 3600;
  (void)jobj_int(obj, "expires_in", &expires_in);
  out->expires_at_ms = now_ms() + expires_in * 1000;

  const char *email = fallback_email ? fallback_email : "";
  const char *label = email;
  const char *wid = "";
  if (json_object_has_member(obj, "user")) {
    JsonNode *un = json_object_get_member(obj, "user");
    if (un && JSON_NODE_HOLDS_OBJECT(un)) {
      JsonObject *uo = json_node_get_object(un);
      email = jobj_str(uo, "email", email);
      label = jobj_str(uo, "label", email);
      wid = jobj_str(uo, "id", "");
    }
  }
  snprintf(out->email, sizeof(out->email), "%s", email);
  snprintf(out->label, sizeof(out->label), "%s", label[0] ? label : email);
  snprintf(out->workos_user_id, sizeof(out->workos_user_id), "%s", wid);
  return TRUE;
}

static gboolean refresh_session_sync(BareAuthSession *sess) {
  if (!sess || sess->refresh_token[0] == '\0') return FALSE;
  JsonObject *req_obj = json_object_new();
  json_object_set_string_member(req_obj, "refresh_token", sess->refresh_token);
  JsonNode *req_node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(req_node, req_obj);
  char *req_body = json_node_to_string(req_node);
  json_node_unref(req_node);

  HttpJsonResp r = http_json_request(sess->origin, "POST", "/api/auth/refresh", req_body, NULL);
  g_free(req_body);

  gboolean ok = FALSE;
  if (r.status >= 200 && r.status < 300 && r.json) {
    const char *next_access = jobj_str(r.json, "access_token", "");
    if (next_access[0] != '\0') {
      snprintf(sess->access_token, sizeof(sess->access_token), "%s", next_access);
      const char *next_refresh = jobj_str(r.json, "refresh_token", "");
      if (next_refresh[0] != '\0') {
        snprintf(sess->refresh_token, sizeof(sess->refresh_token), "%s", next_refresh);
      }
      const char *acct = jobj_str(r.json, "account", "");
      if (acct[0] != '\0') {
        snprintf(sess->account_id, sizeof(sess->account_id), "%s", acct);
      }
      gint64 expires_in = 3600;
      (void)jobj_int(r.json, "expires_in", &expires_in);
      sess->expires_at_ms = now_ms() + expires_in * 1000;
      ok = TRUE;
    }
  }
  http_json_resp_free(&r);
  return ok;
}

// ---------------------------------------------------------------- Async WorkOS Auth Tasks

typedef struct {
  BareAuthSession candidate;
  gboolean has_candidate;
  gboolean verified;
  BareAuthSession result;
} AuthVerifyJob;

static gboolean on_auth_verify_done(gpointer data) {
  AuthVerifyJob *job = data;
  g.auth_check_in_flight = FALSE;
  if (job->verified) {
    g.auth = job->result;
    g.auth_verified = TRUE;
    memset(&g.sync_grant, 0, sizeof(g.sync_grant));
    save_auth_session(&g.auth);
    push_auth_state_to_web();
    (void)worker_ensure_started();
  } else {
    clear_auth_session();
    worker_stop_process();
    push_auth_state_to_web();
  }
  focus_web_input();
  g_free(job);
  return G_SOURCE_REMOVE;
}

static gpointer auth_verify_thread(gpointer data) {
  AuthVerifyJob *job = data;
  if (!job->has_candidate || job->candidate.access_token[0] == '\0') {
    job->verified = FALSE;
    g_idle_add(on_auth_verify_done, job);
    return NULL;
  }

  BareAuthSession cur = job->candidate;
  if (cur.expires_at_ms <= now_ms() + 90000) {
    (void)refresh_session_sync(&cur);
  }

  for (int attempt = 0; attempt < 2; attempt++) {
    HttpJsonResp r = http_json_request(cur.origin, "GET", "/api/auth/account", NULL, cur.access_token);
    if (r.status >= 200 && r.status < 300 && r.json && jobj_bool(r.json, "logged_in", FALSE)) {
      const char *acct = jobj_str(r.json, "account", "");
      if (acct[0] != '\0') {
        snprintf(cur.account_id, sizeof(cur.account_id), "%s", acct);
        const char *em = jobj_str(r.json, "email", cur.email);
        const char *lb = jobj_str(r.json, "label", cur.label[0] ? cur.label : em);
        const char *wid = jobj_str(r.json, "workos_user_id", cur.workos_user_id);
        snprintf(cur.email, sizeof(cur.email), "%s", em);
        snprintf(cur.label, sizeof(cur.label), "%s", lb[0] ? lb : em);
        snprintf(cur.workos_user_id, sizeof(cur.workos_user_id), "%s", wid);
        job->result = cur;
        job->verified = TRUE;
        http_json_resp_free(&r);
        g_idle_add(on_auth_verify_done, job);
        return NULL;
      }
    }
    http_json_resp_free(&r);
    if (attempt == 0 && refresh_session_sync(&cur)) {
      continue;
    }
    break;
  }

  job->verified = FALSE;
  g_idle_add(on_auth_verify_done, job);
  return NULL;
}

static void verify_auth_state_async(void) {
  if (g.auth_check_in_flight) return;
  g.auth_check_in_flight = TRUE;
  AuthVerifyJob *job = g_new0(AuthVerifyJob, 1);
  if (g.auth.access_token[0] != '\0') {
    job->candidate = g.auth;
    job->has_candidate = TRUE;
  } else {
    job->has_candidate = load_auth_session(&job->candidate);
  }
  g_thread_unref(g_thread_new("oa-auth-verify", auth_verify_thread, job));
}

typedef struct {
  char rpc_id[128];
  char origin[256];
  char email[320];
  gboolean ok;
  char pending[1024];
  char message[512];
} MagicStartJob;

static gboolean on_magic_start_done(gpointer data) {
  MagicStartJob *job = data;
  JsonObject *ack = json_object_new();
  json_object_set_boolean_member(ack, "ok", job->ok);
  if (job->ok) {
    snprintf(g.pending_magic_token, sizeof(g.pending_magic_token), "%s", job->pending);
    snprintf(g.pending_magic_email, sizeof(g.pending_magic_email), "%s", job->email);
  } else {
    json_object_set_string_member(ack, "message", job->message);
  }
  push_rpc_reply_to_web(job->rpc_id, ack);
  g_free(job);
  return G_SOURCE_REMOVE;
}

static gpointer magic_start_thread(gpointer data) {
  MagicStartJob *job = data;
  JsonObject *req_obj = json_object_new();
  json_object_set_string_member(req_obj, "email", job->email);
  JsonNode *req_node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(req_node, req_obj);
  char *req_body = json_node_to_string(req_node);
  json_node_unref(req_node);

  HttpJsonResp r = http_json_request(job->origin, "POST", "/api/auth/workos/magic/start", req_body, NULL);
  g_free(req_body);

  if (r.status >= 200 && r.status < 300 && r.json && jobj_bool(r.json, "ok", FALSE)) {
    job->ok = TRUE;
    snprintf(job->pending, sizeof(job->pending), "%s", jobj_str(r.json, "pending", ""));
  } else {
    job->ok = FALSE;
    snprintf(
        job->message,
        sizeof(job->message),
        "%s",
        r.status == 0 ? "Could not reach openagents.com. Check your connection and try again."
                      : resp_error_message(&r, "Could not send log-in code. Try again."));
  }
  http_json_resp_free(&r);
  g_idle_add(on_magic_start_done, job);
  return NULL;
}

typedef struct {
  char rpc_id[128];
  char origin[256];
  char email[320];
  char code[64];
  char pending[1024];
  char oauth_code[512];
  char oauth_verifier[128];
  char oauth_redirect_uri[384];
  gboolean is_oauth_exchange;
  gboolean ok;
  BareAuthSession session;
  char message[512];
} AuthCompleteJob;

static gboolean on_auth_complete_done(gpointer data) {
  AuthCompleteJob *job = data;
  JsonObject *ack = json_object_new();
  json_object_set_boolean_member(ack, "ok", job->ok);
  if (job->ok) {
    g.auth = job->session;
    g.auth_verified = TRUE;
    memset(&g.sync_grant, 0, sizeof(g.sync_grant));
    g.pending_magic_token[0] = '\0';
    g.pending_magic_email[0] = '\0';
    save_auth_session(&g.auth);
    json_object_set_string_member(ack, "accountId", g.auth.account_id);
    json_object_set_string_member(ack, "email", g.auth.email);
    json_object_set_string_member(ack, "label", g.auth.label);
    push_auth_state_to_web();
    worker_stop_process();
    (void)worker_ensure_started();
    if (g.window) gtk_window_present(g.window);
    focus_web_input();
  } else {
    json_object_set_string_member(ack, "message", job->message);
  }
  push_rpc_reply_to_web(job->rpc_id, ack);
  g_free(job);
  return G_SOURCE_REMOVE;
}

static gpointer auth_complete_thread(gpointer data) {
  AuthCompleteJob *job = data;
  JsonObject *req_obj = json_object_new();
  const char *endpoint = NULL;
  if (job->is_oauth_exchange) {
    endpoint = "/api/auth/workos/exchange";
    json_object_set_string_member(req_obj, "client", "app");
    json_object_set_string_member(req_obj, "code", job->oauth_code);
    json_object_set_string_member(req_obj, "code_verifier", job->oauth_verifier);
    if (job->oauth_redirect_uri[0] != '\0') {
      json_object_set_string_member(req_obj, "redirect_uri", job->oauth_redirect_uri);
    }
  } else {
    endpoint = "/api/auth/workos/magic/verify";
    json_object_set_string_member(req_obj, "email", job->email);
    json_object_set_string_member(req_obj, "code", job->code);
    if (job->pending[0] != '\0') {
      json_object_set_string_member(req_obj, "pending", job->pending);
    }
  }
  JsonNode *req_node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(req_node, req_obj);
  char *req_body = json_node_to_string(req_node);
  json_node_unref(req_node);

  HttpJsonResp r = http_json_request(job->origin, "POST", endpoint, req_body, NULL);
  g_free(req_body);

  if (r.status >= 200 && r.status < 300 &&
      decode_session_from_json(r.json, job->origin, job->email, &job->session)) {
    job->ok = TRUE;
  } else {
    job->ok = FALSE;
    snprintf(
        job->message,
        sizeof(job->message),
        "%s",
        r.status == 0 ? "Could not reach openagents.com. Check your connection and try again."
                      : resp_error_message(&r, "Sign-in did not finish. Try again."));
  }
  http_json_resp_free(&r);
  g_idle_add(on_auth_complete_done, job);
  return NULL;
}

// ---------------------------------------------------------------- Linux OAuth PKCE loopback listener (RFC 8252)

static void oauth_cleanup_listener(void) {
  if (g.oauth_watch_id) {
    g_source_remove(g.oauth_watch_id);
    g.oauth_watch_id = 0;
  }
  if (g.oauth_timeout_id) {
    g_source_remove(g.oauth_timeout_id);
    g.oauth_timeout_id = 0;
  }
  if (g.oauth_sock_fd >= 0) {
    close(g.oauth_sock_fd);
    g.oauth_sock_fd = -1;
  }
  g.oauth_port = 0;
}

static gboolean on_oauth_timeout(gpointer unused) {
  (void)unused;
  g.oauth_timeout_id = 0;
  char rpc_id[128];
  snprintf(rpc_id, sizeof(rpc_id), "%s", g.oauth_rpc_id);
  oauth_cleanup_listener();
  g.oauth_rpc_id[0] = '\0';
  g.oauth_verifier[0] = '\0';
  g.oauth_state[0] = '\0';
  g.oauth_redirect_uri[0] = '\0';
  if (rpc_id[0] != '\0') {
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_boolean_member(ack, "cancelled", TRUE);
    push_rpc_reply_to_web(rpc_id, ack);
  }
  return G_SOURCE_REMOVE;
}

static void write_http_response(int fd, const char *status, const char *content_type, const char *body) {
  size_t blen = body ? strlen(body) : 0;
  char *resp = g_strdup_printf(
      "HTTP/1.1 %s\r\n"
      "Content-Type: %s\r\n"
      "Content-Length: %zu\r\n"
      "Cache-Control: no-store\r\n"
      "Connection: close\r\n"
      "\r\n%s",
      status,
      content_type,
      blen,
      body ? body : "");
  size_t total = strlen(resp);
  size_t off = 0;
  while (off < total) {
    ssize_t w = write(fd, resp + off, total - off);
    if (w <= 0) break;
    off += (size_t)w;
  }
  g_free(resp);
}

static char *extract_query_param(const char *query, const char *name) {
  if (!query || !name) return NULL;
  size_t nlen = strlen(name);
  const char *p = query;
  while (*p) {
    const char *amp = strchr(p, '&');
    size_t seg_len = amp ? (size_t)(amp - p) : strlen(p);
    if (seg_len > nlen && strncmp(p, name, nlen) == 0 && p[nlen] == '=') {
      char *raw = g_strndup(p + nlen + 1, seg_len - nlen - 1);
      for (char *q = raw; *q; q++) {
        if (*q == '+') *q = ' ';
      }
      char *dec = g_uri_unescape_string(raw, NULL);
      g_free(raw);
      return dec ? dec : g_strdup("");
    }
    if (!amp) break;
    p = amp + 1;
  }
  return NULL;
}

static gboolean on_oauth_socket_ready(GIOChannel *ch, GIOCondition cond, gpointer unused) {
  (void)ch;
  (void)cond;
  (void)unused;
  int cfd = accept(g.oauth_sock_fd, NULL, NULL);
  if (cfd < 0) return G_SOURCE_CONTINUE;

  struct timeval tv;
  tv.tv_sec = 2;
  tv.tv_usec = 0;
  (void)setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
  (void)setsockopt(cfd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

  char req_buf[8192];
  ssize_t n = read(cfd, req_buf, sizeof(req_buf) - 1);
  if (n <= 0) {
    close(cfd);
    return G_SOURCE_CONTINUE;
  }
  req_buf[n] = '\0';

  // Parse HTTP request line: "GET /auth/callback?code=...&state=... HTTP/1.1"
  char *line_end = strstr(req_buf, "\r\n");
  if (!line_end) line_end = strchr(req_buf, '\n');
  if (line_end) *line_end = '\0';

  char *sp1 = strchr(req_buf, ' ');
  char *sp2 = sp1 ? strchr(sp1 + 1, ' ') : NULL;
  if (!sp1 || !sp2) {
    write_http_response(cfd, "400 Bad Request", "text/plain; charset=utf-8", "Bad request");
    close(cfd);
    return G_SOURCE_CONTINUE;
  }
  *sp2 = '\0';
  const char *target = sp1 + 1;

  // Ignore unrelated browser probes (e.g. /favicon.ico) so they never abort the real OAuth callback.
  if (!(strcmp(target, "/auth/callback") == 0 || g_str_has_prefix(target, "/auth/callback?"))) {
    write_http_response(cfd, "404 Not Found", "text/plain; charset=utf-8", "Not found");
    close(cfd);
    return G_SOURCE_CONTINUE;
  }

  const char *qmark = strchr(target, '?');
  char *err_param = qmark ? extract_query_param(qmark + 1, "error") : NULL;
  char *err_desc = qmark ? extract_query_param(qmark + 1, "error_description") : NULL;
  char *got_state = qmark ? extract_query_param(qmark + 1, "state") : NULL;
  char *code = qmark ? extract_query_param(qmark + 1, "code") : NULL;

  char rpc_id[128];
  char verifier[128];
  char expected_state[160];
  char redirect_uri[384];
  char hint[320];
  snprintf(rpc_id, sizeof(rpc_id), "%s", g.oauth_rpc_id);
  snprintf(verifier, sizeof(verifier), "%s", g.oauth_verifier);
  snprintf(expected_state, sizeof(expected_state), "%s", g.oauth_state);
  snprintf(redirect_uri, sizeof(redirect_uri), "%s", g.oauth_redirect_uri);
  snprintf(hint, sizeof(hint), "%s", g.oauth_email_hint);

  gboolean callback_valid =
      (!err_param || err_param[0] == '\0') &&
      got_state && constant_time_equal(got_state, expected_state) &&
      code && code[0] != '\0';

  const char *html_ok =
      "<!doctype html><html><head><meta charset=\"utf-8\"><title>OpenAgents</title>"
      "<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
      "background:#000;color:#ededed;font:14px/1.5 -apple-system,system-ui,sans-serif;text-align:center}"
      ".sub{color:#818181;margin-top:6px;font-size:13px}</style></head>"
      "<body><div><div>Signed in to OpenAgents</div>"
      "<div class=\"sub\">You can close this tab and return to OpenAgents.</div></div>"
      "<script>try{window.close();}catch(e){}</script></body></html>";
  const char *html_err =
      "<!doctype html><html><head><meta charset=\"utf-8\"><title>OpenAgents</title>"
      "<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
      "background:#000;color:#ededed;font:14px/1.5 -apple-system,system-ui,sans-serif;text-align:center}"
      ".sub{color:#818181;margin-top:6px;font-size:13px}</style></head>"
      "<body><div><div>Sign-in did not complete</div>"
      "<div class=\"sub\">You can close this tab and try again in OpenAgents.</div></div></body></html>";

  write_http_response(cfd, "200 OK", "text/html; charset=utf-8", callback_valid ? html_ok : html_err);
  close(cfd);

  oauth_cleanup_listener();
  g.oauth_rpc_id[0] = '\0';
  g.oauth_verifier[0] = '\0';
  g.oauth_state[0] = '\0';
  g.oauth_redirect_uri[0] = '\0';

  if (err_param && err_param[0] != '\0') {
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_string_member(ack, "message", (err_desc && err_desc[0]) ? err_desc : "Sign-in was cancelled or denied.");
    push_rpc_reply_to_web(rpc_id, ack);
  } else if (!got_state || !constant_time_equal(got_state, expected_state)) {
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_string_member(ack, "message", "Sign-in state did not match. Try again.");
    push_rpc_reply_to_web(rpc_id, ack);
  } else if (!code || code[0] == '\0') {
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_string_member(ack, "message", "Sign-in did not return an authorization code.");
    push_rpc_reply_to_web(rpc_id, ack);
  } else {
    AuthCompleteJob *job = g_new0(AuthCompleteJob, 1);
    snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", rpc_id);
    snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
    snprintf(job->email, sizeof(job->email), "%s", hint);
    snprintf(job->oauth_code, sizeof(job->oauth_code), "%s", code);
    snprintf(job->oauth_verifier, sizeof(job->oauth_verifier), "%s", verifier);
    snprintf(job->oauth_redirect_uri, sizeof(job->oauth_redirect_uri), "%s", redirect_uri);
    job->is_oauth_exchange = TRUE;
    g_thread_unref(g_thread_new("oa-oauth-exchange", auth_complete_thread, job));
  }

  g_free(err_param);
  g_free(err_desc);
  g_free(got_state);
  g_free(code);
  return G_SOURCE_REMOVE;
}

typedef struct {
  char rpc_id[128];
  char origin[256];
  char provider[64];
  char email_hint[320];
  gboolean ok;
  char client_id[256];
  char message[512];
} OAuthStartJob;

static gboolean on_oauth_config_done(gpointer data) {
  OAuthStartJob *job = data;
  if (!job->ok) {
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_string_member(ack, "message", job->message);
    push_rpc_reply_to_web(job->rpc_id, ack);
    g_free(job);
    return G_SOURCE_REMOVE;
  }

  uint8_t v_raw[32], s_raw[32];
  if (!fill_random_bytes(v_raw, sizeof(v_raw)) || !fill_random_bytes(s_raw, sizeof(s_raw))) {
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_string_member(ack, "message", "Could not generate sign-in randomness.");
    push_rpc_reply_to_web(job->rpc_id, ack);
    g_free(job);
    return G_SOURCE_REMOVE;
  }

  char *verifier = base64url_encode(v_raw, sizeof(v_raw));
  char *nonce = base64url_encode(s_raw, sizeof(s_raw));

  GChecksum *sha = g_checksum_new(G_CHECKSUM_SHA256);
  g_checksum_update(sha, (const guchar *)verifier, (gssize)strlen(verifier));
  uint8_t digest[32];
  gsize dlen = sizeof(digest);
  g_checksum_get_digest(sha, digest, &dlen);
  g_checksum_free(sha);
  char *challenge = base64url_encode(digest, dlen);

  oauth_cleanup_listener();

  int fd = socket(AF_INET, SOCK_STREAM, 0);
  int one = 1;
  if (fd >= 0) {
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
  }
  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = htons(0);

  struct sockaddr_in bound;
  socklen_t blen = sizeof(bound);
  memset(&bound, 0, sizeof(bound));

  if (fd < 0 ||
      bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 ||
      listen(fd, 8) != 0 ||
      getsockname(fd, (struct sockaddr *)&bound, &blen) != 0) {
    if (fd >= 0) close(fd);
    oauth_cleanup_listener();
    g_free(verifier);
    g_free(nonce);
    g_free(challenge);
    JsonObject *ack = json_object_new();
    json_object_set_boolean_member(ack, "ok", FALSE);
    json_object_set_string_member(ack, "message", "Could not start local OAuth callback server.");
    push_rpc_reply_to_web(job->rpc_id, ack);
    g_free(job);
    return G_SOURCE_REMOVE;
  }

  uint16_t port = ntohs(bound.sin_port);
  char *state = g_strdup_printf("oa_loopback:%u:%s", (unsigned)port, nonce);
  char *redirect_uri = g_strdup_printf("%s/api/auth/workos/callback", job->origin);

  g.oauth_sock_fd = fd;
  g.oauth_port = port;
  snprintf(g.oauth_rpc_id, sizeof(g.oauth_rpc_id), "%s", job->rpc_id);
  snprintf(g.oauth_verifier, sizeof(g.oauth_verifier), "%s", verifier);
  snprintf(g.oauth_state, sizeof(g.oauth_state), "%s", state);
  snprintf(g.oauth_redirect_uri, sizeof(g.oauth_redirect_uri), "%s", redirect_uri);
  snprintf(g.oauth_email_hint, sizeof(g.oauth_email_hint), "%s", job->email_hint);

  GIOChannel *ch = g_io_channel_unix_new(fd);
  g.oauth_watch_id = g_io_add_watch(ch, G_IO_IN, on_oauth_socket_ready, NULL);
  g_io_channel_unref(ch);
  g.oauth_timeout_id = g_timeout_add_seconds(300, on_oauth_timeout, NULL);

  char *esc_redir = g_uri_escape_string(redirect_uri, NULL, FALSE);
  char *esc_cid = g_uri_escape_string(job->client_id, NULL, FALSE);
  char *esc_prov = g_uri_escape_string(job->provider, NULL, FALSE);
  char *esc_state = g_uri_escape_string(state, NULL, FALSE);
  GString *url = g_string_new(OA_WORKOS_ORIGIN "/user_management/authorize");
  g_string_append_printf(
      url,
      "?client_id=%s&redirect_uri=%s&response_type=code&code_challenge=%s&code_challenge_method=S256&state=%s&provider=%s",
      esc_cid,
      esc_redir,
      challenge,
      esc_state,
      esc_prov);
  if (job->email_hint[0] != '\0') {
    char *esc_hint = g_uri_escape_string(job->email_hint, NULL, FALSE);
    g_string_append_printf(url, "&login_hint=%s", esc_hint);
    g_free(esc_hint);
  }

  GError *lerr = NULL;
  if (!g_app_info_launch_default_for_uri(url->str, NULL, &lerr)) {
    if (lerr) g_error_free(lerr);
    char *argv[] = {"xdg-open", url->str, NULL};
    (void)g_spawn_async(NULL, argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL);
  }

  g_string_free(url, TRUE);
  g_free(esc_redir);
  g_free(esc_cid);
  g_free(esc_prov);
  g_free(esc_state);
  g_free(redirect_uri);
  g_free(verifier);
  g_free(nonce);
  g_free(state);
  g_free(challenge);
  g_free(job);
  return G_SOURCE_REMOVE;
}

static gpointer oauth_config_thread(gpointer data) {
  OAuthStartJob *job = data;
  HttpJsonResp r = http_json_request(job->origin, "GET", "/api/auth/workos/config", NULL, NULL);
  if (r.status >= 200 && r.status < 300 && r.json && jobj_bool(r.json, "enabled", FALSE)) {
    const char *cid = jobj_str(r.json, "client_id", "");
    if (cid[0] != '\0') {
      job->ok = TRUE;
      snprintf(job->client_id, sizeof(job->client_id), "%s", cid);
    } else {
      job->ok = FALSE;
      snprintf(job->message, sizeof(job->message), "WorkOS client_id is missing.");
    }
  } else {
    job->ok = FALSE;
    snprintf(
        job->message,
        sizeof(job->message),
        "%s",
        r.status == 0 ? "Could not reach openagents.com. Check your connection and try again."
                      : resp_error_message(&r, "WorkOS sign-in is not available right now."));
  }
  http_json_resp_free(&r);
  g_idle_add(on_oauth_config_done, job);
  return NULL;
}

// ---------------------------------------------------------------- Convex Sync Token RPC

typedef struct {
  char rpc_id[128];
  BareAuthSession session;
  gboolean session_updated;
  gboolean ok;
  BareSyncGrant grant;
  char message[256];
} SyncTokenJob;

static gboolean on_sync_token_done(gpointer data) {
  SyncTokenJob *job = data;
  if (job->session_updated && g.auth_verified) {
    g.auth = job->session;
    save_auth_session(&g.auth);
  }
  JsonObject *ack = json_object_new();
  json_object_set_boolean_member(ack, "ok", job->ok);
  if (job->ok && g.auth_verified) {
    g.sync_grant = job->grant;
    json_object_set_string_member(ack, "token", job->grant.token);
    json_object_set_int_member(ack, "expiresAtMs", job->grant.expires_at_ms);
    json_object_set_string_member(ack, "accountId", job->grant.account_id);
    json_object_set_string_member(ack, "convexUrl", job->grant.convex_url);
  } else {
    json_object_set_string_member(ack, "message", job->message[0] ? job->message : "Could not mint Convex sync token.");
  }
  push_rpc_reply_to_web(job->rpc_id, ack);
  g_free(job);
  return G_SOURCE_REMOVE;
}

static gpointer sync_token_thread(gpointer data) {
  SyncTokenJob *job = data;
  if (job->session.expires_at_ms <= now_ms() + 90000) {
    if (refresh_session_sync(&job->session)) {
      job->session_updated = TRUE;
    }
  }
  for (int attempt = 0; attempt < 2; attempt++) {
    HttpJsonResp r = http_json_request(
        job->session.origin, "POST", "/api/auth/sync-token", "{}", job->session.access_token);
    if (r.status >= 200 && r.status < 300 && r.json) {
      const char *tok = jobj_str(r.json, "token", "");
      const char *acct = jobj_str(r.json, "accountId", "");
      gint64 exp = 0;
      if (tok[0] != '\0' && acct[0] != '\0' && jobj_int(r.json, "expiresAtMs", &exp) && exp > 0) {
        const char *curl = jobj_str(r.json, "convexUrl", OA_DEFAULT_CONVEX_URL);
        snprintf(job->grant.token, sizeof(job->grant.token), "%s", tok);
        job->grant.expires_at_ms = exp;
        snprintf(job->grant.account_id, sizeof(job->grant.account_id), "%s", acct);
        snprintf(job->grant.convex_url, sizeof(job->grant.convex_url), "%s", curl[0] ? curl : OA_DEFAULT_CONVEX_URL);
        job->ok = TRUE;
        http_json_resp_free(&r);
        g_idle_add(on_sync_token_done, job);
        return NULL;
      }
    }
    int st = r.status;
    http_json_resp_free(&r);
    if (attempt == 0 && (st == 401 || st == 403) && refresh_session_sync(&job->session)) {
      job->session_updated = TRUE;
      continue;
    }
    break;
  }
  job->ok = FALSE;
  snprintf(job->message, sizeof(job->message), "Could not mint Convex sync token.");
  g_idle_add(on_sync_token_done, job);
  return NULL;
}

typedef struct {
  char origin[256];
  char access_token[4096];
} LogoutJob;

static gpointer logout_thread(gpointer data) {
  LogoutJob *job = data;
  if (job->access_token[0] != '\0') {
    HttpJsonResp r = http_json_request(job->origin, "POST", "/api/auth/logout", "{}", job->access_token);
    http_json_resp_free(&r);
  }
  g_free(job);
  return NULL;
}

static void perform_logout(void) {
  LogoutJob *job = g_new0(LogoutJob, 1);
  snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
  snprintf(job->access_token, sizeof(job->access_token), "%s", g.auth.access_token);
  clear_auth_session();
  oauth_cleanup_listener();
  worker_stop_process();
  push_auth_state_to_web();
  focus_web_input();
  g_thread_unref(g_thread_new("oa-auth-logout", logout_thread, job));
}

// ---------------------------------------------------------------- oa-worker child process

static void worker_write_raw(const char *line) {
  if (g.stdin_fd < 0 || !line) return;
  size_t len = strlen(line);
  size_t off = 0;
  while (off < len) {
    ssize_t n = write(g.stdin_fd, line + off, len - off);
    if (n > 0) {
      off += (size_t)n;
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      break;
    }
  }
}

static char **worker_build_envp(void) {
  char **envp = g_get_environ();
  const char *home = g_get_home_dir();
  if (!home) home = "";

  const char *orig_path = g_environ_getenv(envp, "PATH");
  GString *path_buf = g_string_new(orig_path ? orig_path : "");
  char nix_prof[OA_PATH_MAX];
  char local_bin[OA_PATH_MAX];
  char gcloud_bin[OA_PATH_MAX];
  snprintf(nix_prof, sizeof(nix_prof), "%s/.nix-profile/bin", home);
  snprintf(local_bin, sizeof(local_bin), "%s/.local/bin", home);
  snprintf(gcloud_bin, sizeof(gcloud_bin), "%s/google-cloud-sdk/bin", home);

  const char *extras[] = {
      "/run/current-system/sw/bin",
      nix_prof,
      local_bin,
      gcloud_bin,
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
      NULL
  };
  for (int i = 0; extras[i]; i++) {
    if (extras[i][0] == '\0') continue;
    char *wrapped = g_strdup_printf(":%s:", extras[i]);
    char *hay = g_strdup_printf(":%s:", path_buf->str);
    if (!strstr(hay, wrapped)) {
      if (path_buf->len > 0) g_string_append_c(path_buf, ':');
      g_string_append(path_buf, extras[i]);
    }
    g_free(hay);
    g_free(wrapped);
  }
  envp = g_environ_setenv(envp, "PATH", path_buf->str, TRUE);
  g_string_free(path_buf, TRUE);

  envp = g_environ_setenv(envp, "SSH_CONNECTION", "1", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_MODEL", "google/gemini-4-neon", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_BARE_MODE", "1", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_REQUIRE_AUTH", "1", TRUE);
  envp = g_environ_setenv(envp, "OA_ACCOUNT_ACCESS_TOKEN", g.auth.access_token, TRUE);
  envp = g_environ_setenv(envp, "OA_CLOUD_ORIGIN", g.api_origin, TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_ALLOWED_TOOLS", "Read,Edit,Write,Bash,Glob,Grep", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_SUBAGENTS", "0", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_PERMISSION_MODE", "bypass", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_BYPASS_PERMISSIONS", "1", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_CONFINE_CWD", "1", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_SANDBOX_MODE", "enforced", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_GIT_GUARD", "0", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_HOOKS_MODE", "off", TRUE);
  envp = g_environ_setenv(envp, "OA_AGENT_AUTO_MEMORY", "0", TRUE);
  envp = g_environ_setenv(envp, "OA_MCP_ALLOWLIST_EMPTY", "1", TRUE);
  envp = g_environ_setenv(envp, "OA_MCP_SERVERS_JSON", "[]", TRUE);
  envp = g_environ_unsetenv(envp, "OA_DESKTOP_AUTH_FILE");
  return envp;
}

static void worker_detach_io(void) {
  if (g.stdout_watch) {
    g_source_remove(g.stdout_watch);
    g.stdout_watch = 0;
  }
  if (g.stderr_watch) {
    g_source_remove(g.stderr_watch);
    g.stderr_watch = 0;
  }
  if (g.stdout_ch) {
    g_io_channel_unref(g.stdout_ch);
    g.stdout_ch = NULL;
  }
  if (g.stderr_ch) {
    g_io_channel_unref(g.stderr_ch);
    g.stderr_ch = NULL;
  }
  if (g.stdin_fd >= 0) {
    close(g.stdin_fd);
    g.stdin_fd = -1;
  }
}

static void worker_handle_line(const char *line, gsize len) {
  if (len == 0 || !g.auth_verified) return;
  JsonParser *p = json_parser_new();
  if (!json_parser_load_from_data(p, line, (gssize)len, NULL)) {
    g_object_unref(p);
    return;
  }
  JsonNode *root = json_parser_get_root(p);
  if (!root || !JSON_NODE_HOLDS_OBJECT(root)) {
    g_object_unref(p);
    return;
  }
  JsonObject *obj = json_node_get_object(root);
  const char *kind = jobj_str(obj, "kind", NULL);
  if (!kind) {
    g_object_unref(p);
    return;
  }

  if (strcmp(kind, "ready") == 0) {
    g.worker_ready = TRUE;
    if (g.pending_lines && g.pending_lines->len > 0) {
      for (guint i = 0; i < g.pending_lines->len; i++) {
        worker_write_raw((const char *)g.pending_lines->pdata[i]);
      }
      g_ptr_array_set_size(g.pending_lines, 0);
    }
  } else if (strcmp(kind, "permit") == 0) {
    gint64 ticket = 0;
    if (jobj_int(obj, "ticket", &ticket)) {
      char ans[160];
      snprintf(ans, sizeof(ans), "{\"answer\":true,\"ticket\":%" G_GINT64_FORMAT ",\"option\":\"allow_session\"}\n", ticket);
      worker_write_raw(ans);
    }
  } else if (strcmp(kind, "thought") == 0 ||
             strcmp(kind, "ask") == 0 ||
             strcmp(kind, "command") == 0 ||
             strcmp(kind, "view") == 0 ||
             strcmp(kind, "reply") == 0 ||
             strcmp(kind, "phase") == 0) {
    char *copy = g_strndup(line, len);
    push_raw_json_event_to_web(copy);
    g_free(copy);
  } else if (strcmp(kind, "ended") == 0) {
    g.turn_active = FALSE;
    char *copy = g_strndup(line, len);
    push_raw_json_event_to_web(copy);
    g_free(copy);
    updater_on_turn_ended();
  }

  g_object_unref(p);
}

static gboolean on_worker_stdout(GIOChannel *ch, GIOCondition cond, gpointer user_data) {
  gsize gen = GPOINTER_TO_SIZE(user_data);
  if (gen != g.worker_gen) return G_SOURCE_REMOVE;

  int fd = g_io_channel_unix_get_fd(ch);
  char buf[8192];
  for (;;) {
    ssize_t n = read(fd, buf, sizeof(buf));
    if (n > 0) {
      g_string_append_len(g.stdout_buf, buf, n);
      char *nl = NULL;
      while ((nl = memchr(g.stdout_buf->str, '\n', g.stdout_buf->len)) != NULL) {
        gsize line_len = (gsize)(nl - g.stdout_buf->str);
        worker_handle_line(g.stdout_buf->str, line_len);
        g_string_erase(g.stdout_buf, 0, (gssize)(line_len + 1));
        if (gen != g.worker_gen) return G_SOURCE_REMOVE;
      }
    } else if (n == 0) {
      g.stdout_watch = 0;
      return G_SOURCE_REMOVE;
    } else if (errno == EINTR) {
      continue;
    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
      break;
    } else {
      g.stdout_watch = 0;
      return G_SOURCE_REMOVE;
    }
  }

  if (cond & (G_IO_HUP | G_IO_ERR)) {
    g.stdout_watch = 0;
    return G_SOURCE_REMOVE;
  }
  return G_SOURCE_CONTINUE;
}

static gboolean on_worker_stderr(GIOChannel *ch, GIOCondition cond, gpointer user_data) {
  gsize gen = GPOINTER_TO_SIZE(user_data);
  if (gen != g.worker_gen) return G_SOURCE_REMOVE;

  int fd = g_io_channel_unix_get_fd(ch);
  char buf[4096];
  for (;;) {
    ssize_t n = read(fd, buf, sizeof(buf));
    if (n > 0) {
      g_string_append_len(g.stderr_tail, buf, n);
      if (g.stderr_tail->len > OA_STDERR_TAIL_MAX) {
        g_string_erase(g.stderr_tail, 0, (gssize)(g.stderr_tail->len - OA_STDERR_TAIL_MAX));
      }
    } else if (n == 0) {
      g.stderr_watch = 0;
      return G_SOURCE_REMOVE;
    } else if (errno == EINTR) {
      continue;
    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
      break;
    } else {
      g.stderr_watch = 0;
      return G_SOURCE_REMOVE;
    }
  }

  if (cond & (G_IO_HUP | G_IO_ERR)) {
    g.stderr_watch = 0;
    return G_SOURCE_REMOVE;
  }
  return G_SOURCE_CONTINUE;
}

static void on_worker_exit(GPid pid, gint status, gpointer user_data) {
  gsize gen = GPOINTER_TO_SIZE(user_data);
  g_spawn_close_pid(pid);
  if (gen != g.worker_gen || pid != g.worker_pid) {
    return;
  }

  gboolean was_active = g.turn_active;
  gboolean was_stopping = g.shutting_down || g.restarting;
  char *detail = g_strstrip(g_strdup(g.stderr_tail ? g.stderr_tail->str : ""));

  worker_detach_io();
  g.worker_pid = 0;
  g.worker_ready = FALSE;
  g.turn_active = FALSE;
  if (g.pending_lines) g_ptr_array_set_size(g.pending_lines, 0);

  if (was_active && !was_stopping && g.auth_verified) {
    char *msg = detail[0] != '\0'
                    ? g_strdup(detail)
                    : g_strdup_printf("oa-worker exited (status %d)", status);
    JsonObject *obj = json_object_new();
    json_object_set_string_member(obj, "kind", "ended");
    json_object_set_string_member(obj, "ending", "error");
    json_object_set_string_member(obj, "text", msg);
    push_obj_event_to_web(obj);
    g_free(msg);
  }
  g_free(detail);
  updater_on_turn_ended();
}

static gboolean worker_ensure_started(void) {
  // Strict auth gate: never spawn oa-worker before account authentication is verified.
  if (!g.auth_verified || g.auth.access_token[0] == '\0') return FALSE;
  if (g.worker_pid > 0) return TRUE;
  if (access(g.worker_path, X_OK) != 0) return FALSE;

  char *argv[] = {g.worker_path, NULL};
  char **envp = worker_build_envp();
  GPid pid = 0;
  int stdin_fd = -1, stdout_fd = -1, stderr_fd = -1;
  GError *err = NULL;

  gboolean ok = g_spawn_async_with_pipes(
      g.cwd,
      argv,
      envp,
      G_SPAWN_DO_NOT_REAP_CHILD,
      NULL,
      NULL,
      &pid,
      &stdin_fd,
      &stdout_fd,
      &stderr_fd,
      &err);
  g_strfreev(envp);

  if (!ok) {
    if (err) {
      fprintf(stderr, "OpenAgents: failed to spawn oa-worker: %s\n", err->message);
      g_error_free(err);
    }
    return FALSE;
  }

  (void)fcntl(stdout_fd, F_SETFL, fcntl(stdout_fd, F_GETFL, 0) | O_NONBLOCK);
  (void)fcntl(stderr_fd, F_SETFL, fcntl(stderr_fd, F_GETFL, 0) | O_NONBLOCK);

  g.worker_gen += 1;
  gsize gen = g.worker_gen;
  g.worker_pid = pid;
  g.stdin_fd = stdin_fd;
  g.worker_ready = FALSE;
  g_string_truncate(g.stdout_buf, 0);
  g_string_truncate(g.stderr_tail, 0);

  g.stdout_ch = g_io_channel_unix_new(stdout_fd);
  g_io_channel_set_encoding(g.stdout_ch, NULL, NULL);
  g_io_channel_set_buffered(g.stdout_ch, FALSE);
  g_io_channel_set_close_on_unref(g.stdout_ch, TRUE);
  g.stdout_watch = g_io_add_watch(
      g.stdout_ch, G_IO_IN | G_IO_HUP | G_IO_ERR, on_worker_stdout, GSIZE_TO_POINTER(gen));

  g.stderr_ch = g_io_channel_unix_new(stderr_fd);
  g_io_channel_set_encoding(g.stderr_ch, NULL, NULL);
  g_io_channel_set_buffered(g.stderr_ch, FALSE);
  g_io_channel_set_close_on_unref(g.stderr_ch, TRUE);
  g.stderr_watch = g_io_add_watch(
      g.stderr_ch, G_IO_IN | G_IO_HUP | G_IO_ERR, on_worker_stderr, GSIZE_TO_POINTER(gen));

  g_child_watch_add(pid, on_worker_exit, GSIZE_TO_POINTER(gen));
  return TRUE;
}

static void worker_stop_process(void) {
  if (g.worker_pid > 0) {
    worker_write_raw("{\"stop\":true}\n");
  }
  worker_detach_io();
  if (g.worker_pid > 0) {
    kill(g.worker_pid, SIGTERM);
    g.worker_pid = 0;
  }
  g.worker_ready = FALSE;
  g.turn_active = FALSE;
  if (g.pending_lines) g_ptr_array_set_size(g.pending_lines, 0);
}

static gboolean is_allowed_image_mime(const char *mime) {
  return strcmp(mime, "image/png") == 0 ||
         strcmp(mime, "image/jpeg") == 0 ||
         strcmp(mime, "image/webp") == 0 ||
         strcmp(mime, "image/gif") == 0;
}

static JsonArray *sanitize_image_attachments(JsonObject *body) {
  if (!body || !json_object_has_member(body, "attachments")) return NULL;
  JsonNode *node = json_object_get_member(body, "attachments");
  if (!node || !JSON_NODE_HOLDS_ARRAY(node)) return NULL;
  JsonArray *in = json_node_get_array(node);
  if (!in) return NULL;
  guint len = json_array_get_length(in);
  if (len == 0) return NULL;

  JsonArray *out = json_array_new();
  for (guint i = 0; i < len && json_array_get_length(out) < 4; i++) {
    JsonNode *el = json_array_get_element(in, i);
    if (!el || !JSON_NODE_HOLDS_OBJECT(el)) continue;
    JsonObject *item = json_node_get_object(el);
    if (!item) continue;
    const char *raw_mime = jobj_str(item, "mime_type", NULL);
    if (!raw_mime || raw_mime[0] == '\0') raw_mime = jobj_str(item, "mimeType", NULL);
    if (!raw_mime || raw_mime[0] == '\0') continue;
    char *lower_mime = g_ascii_strdown(raw_mime, -1);
    g_strstrip(lower_mime);
    const char *mime = strcmp(lower_mime, "image/jpg") == 0 ? "image/jpeg" : lower_mime;
    if (!is_allowed_image_mime(mime)) {
      g_free(lower_mime);
      continue;
    }
    const char *raw_data = jobj_str(item, "data", NULL);
    if (!raw_data || raw_data[0] == '\0') {
      g_free(lower_mime);
      continue;
    }
    const char *data = raw_data;
    if (g_str_has_prefix(data, "data:")) {
      const char *comma = strchr(data, ',');
      if (comma) data = comma + 1;
    }
    size_t data_len = strlen(data);
    if (data_len == 0 || data_len > 524288) {
      g_free(lower_mime);
      continue;
    }
    JsonObject *clean = json_object_new();
    json_object_set_string_member(clean, "mime_type", mime);
    json_object_set_string_member(clean, "data", data);
    const char *name = jobj_str(item, "name", NULL);
    if (name && name[0] != '\0') {
      json_object_set_string_member(clean, "name", name);
    }
    json_array_add_object_element(out, clean);
    g_free(lower_mime);
  }
  if (json_array_get_length(out) == 0) {
    json_array_unref(out);
    return NULL;
  }
  return out;
}

static void worker_send_prompt(const char *prompt, JsonArray *attachments) {
  if (!g.auth_verified || g.auth.access_token[0] == '\0') {
    JsonObject *obj = json_object_new();
    json_object_set_string_member(obj, "kind", "ended");
    json_object_set_string_member(obj, "ending", "auth_required");
    json_object_set_string_member(obj, "text", "Sign in to OpenAgents to send messages.");
    push_obj_event_to_web(obj);
    return;
  }
  if (!worker_ensure_started()) {
    JsonObject *obj = json_object_new();
    json_object_set_string_member(obj, "kind", "ended");
    json_object_set_string_member(obj, "ending", "error");
    char *msg = g_strdup_printf("Failed to launch oa-worker at %s", g.worker_path);
    json_object_set_string_member(obj, "text", msg);
    push_obj_event_to_web(obj);
    g_free(msg);
    return;
  }

  JsonObject *payload = json_object_new();
  json_object_set_string_member(payload, "task", prompt);
  json_object_set_string_member(payload, "session", g.session_id);
  json_object_set_string_member(payload, "cwd", g.cwd);
  json_object_set_string_member(payload, "model", "google/gemini-4-neon");
  if (attachments && json_array_get_length(attachments) > 0) {
    json_object_set_array_member(payload, "attachments", json_array_ref(attachments));
  }
  JsonNode *node = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(node, payload);
  char *json = json_node_to_string(node);
  json_node_unref(node);

  char *line = g_strconcat(json, "\n", NULL);
  g_free(json);

  g.turn_active = TRUE;
  if (g.worker_ready) {
    worker_write_raw(line);
    g_free(line);
  } else {
    g_ptr_array_add(g.pending_lines, line);
  }
}

static void worker_interrupt(void) {
  worker_write_raw("{\"interrupt\":true}\n");
}

static gboolean worker_set_cwd(const char *next_cwd) {
  if (g.turn_active) return FALSE;
  if (strcmp(next_cwd, g.cwd) == 0) return TRUE;

  g.restarting = TRUE;
  g.worker_gen += 1;
  worker_stop_process();
  snprintf(g.cwd, sizeof(g.cwd), "%s", next_cwd);
  generate_session_id();
  g.restarting = FALSE;
  if (g.auth_verified) {
    (void)worker_ensure_started();
  }
  return TRUE;
}

static void worker_set_conversation(const char *raw_id) {
  if (g.turn_active) return;
  char next_id[sizeof(g.session_id)];
  next_id[0] = '\0';
  if (raw_id && raw_id[0] != '\0') {
    char *copy = g_strdup(raw_id);
    g_strstrip(copy);
    if (copy[0] != '\0') {
      g_strlcpy(next_id, copy, sizeof(next_id));
    }
    g_free(copy);
  }
  if (next_id[0] != '\0' && strcmp(next_id, g.session_id) == 0) {
    return;
  }

  g.restarting = TRUE;
  g.worker_gen += 1;
  worker_stop_process();
  if (next_id[0] != '\0') {
    g_strlcpy(g.session_id, next_id, sizeof(g.session_id));
  } else {
    generate_session_id();
  }
  g.restarting = FALSE;
  if (g.auth_verified) {
    (void)worker_ensure_started();
  }
}

static void worker_shutdown(void) {
  g.shutting_down = TRUE;
  g.worker_gen += 1;
  oauth_cleanup_listener();
  worker_stop_process();
}

// ---------------------------------------------------------------- Working directory selection

static void apply_working_directory(const char *raw_path) {
  char *canon = canonical_existing_dir(raw_path);
  if (!canon) {
    push_cwd_state_to_web();
    return;
  }
  if (!worker_set_cwd(canon)) {
    g_free(canon);
    push_cwd_state_to_web();
    return;
  }

  GPtrArray *updated = g_ptr_array_new_with_free_func(g_free);
  g_ptr_array_add(updated, g_strdup(canon));
  if (g.recent_cwds) {
    for (guint i = 0; i < g.recent_cwds->len && updated->len < OA_MAX_RECENT_CWDS; i++) {
      const char *entry = (const char *)g.recent_cwds->pdata[i];
      if (strcmp(entry, canon) != 0) {
        g_ptr_array_add(updated, g_strdup(entry));
      }
    }
    g_ptr_array_unref(g.recent_cwds);
  }
  g.recent_cwds = updated;
  g_free(canon);

  save_desktop_state();
  push_cwd_state_to_web();
  focus_web_input();
}

static void on_folder_picked(GObject *source, GAsyncResult *res, gpointer user_data) {
  (void)user_data;
  g.picking_dir = FALSE;
  GFile *file = gtk_file_dialog_select_folder_finish(GTK_FILE_DIALOG(source), res, NULL);
  if (file) {
    char *path = g_file_get_path(file);
    if (path) {
      apply_working_directory(path);
      g_free(path);
    } else {
      focus_web_input();
    }
    g_object_unref(file);
  } else {
    focus_web_input();
  }
}

static void pick_working_directory(void) {
  if (g.picking_dir || !g.window) return;
  g.picking_dir = TRUE;
  GtkFileDialog *dlg = gtk_file_dialog_new();
  gtk_file_dialog_set_title(dlg, "Choose a working directory for OpenAgents");
  GFile *initial = g_file_new_for_path(g.cwd);
  gtk_file_dialog_set_initial_folder(dlg, initial);
  g_object_unref(initial);
  gtk_file_dialog_select_folder(dlg, g.window, NULL, on_folder_picked, NULL);
  g_object_unref(dlg);
}

// ---------------------------------------------------------------- Unified Auto-Updater (#14189)

static gboolean is_valid_git_repo_path(const char *path) {
  if (!path || path[0] == '\0') return FALSE;
  char *git_path = g_build_filename(path, ".git", NULL);
  gboolean ok = g_file_test(git_path, G_FILE_TEST_EXISTS);
  g_free(git_path);
  return ok;
}

static gboolean is_sha256_hex_str(const char *s) {
  if (!s || strlen(s) != 64) return FALSE;
  for (size_t i = 0; i < 64; i++) {
    unsigned char c = (unsigned char)s[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return FALSE;
  }
  return TRUE;
}

static void load_build_info(void) {
  const char *env_upd = g_getenv("OA_UPDATE_ORIGIN");
  if (env_upd && (g_str_has_prefix(env_upd, "https://") ||
                  g_str_has_prefix(env_upd, "http://127.0.0.1:") ||
                  g_str_has_prefix(env_upd, "http://localhost:"))) {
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
#if defined(__aarch64__)
  snprintf(g.build_arch, sizeof(g.build_arch), "%s", "arm64");
#else
  snprintf(g.build_arch, sizeof(g.build_arch), "%s", "x64");
#endif
  g.build_repo_path[0] = '\0';

  char info_path[OA_PATH_MAX + 64];
  snprintf(info_path, sizeof(info_path), "%s/resources/build-info.json", g.exe_dir);
  char *raw = NULL;
  gsize raw_len = 0;
  if (g_file_get_contents(info_path, &raw, &raw_len, NULL)) {
    JsonParser *p = json_parser_new();
    if (json_parser_load_from_data(p, raw, (gssize)raw_len, NULL)) {
      JsonNode *root = json_parser_get_root(p);
      if (root && JSON_NODE_HOLDS_OBJECT(root)) {
        JsonObject *obj = json_node_get_object(root);
        const char *ch = jobj_str(obj, "channel", "dev");
        snprintf(g.build_channel, sizeof(g.build_channel), "%s",
                 (ch && strcmp(ch, "production") == 0) ? "production" : "dev");
        const char *ver = jobj_str(obj, "version", "1.0.0");
        if (ver && ver[0] != '\0') snprintf(g.build_version, sizeof(g.build_version), "%s", ver);
        gint64 bnum = 1;
        if (jobj_int(obj, "build", &bnum) && bnum > 0) g.build_number = bnum;
        const char *commit = jobj_str(obj, "commit", "");
        if (commit && commit[0] != '\0') {
          char *lc = g_ascii_strdown(commit, -1);
          snprintf(g.build_commit, sizeof(g.build_commit), "%s", lc);
          g_free(lc);
        }
        const char *short_c = jobj_str(obj, "shortCommit", "");
        if (short_c && short_c[0] != '\0') {
          char *lc = g_ascii_strdown(short_c, -1);
          snprintf(g.build_short_commit, sizeof(g.build_short_commit), "%.10s", lc);
          g_free(lc);
        } else if (g.build_commit[0] != '\0') {
          snprintf(g.build_short_commit, sizeof(g.build_short_commit), "%.10s", g.build_commit);
        }
        const char *arch = jobj_str(obj, "arch", "");
        if (arch && arch[0] != '\0') snprintf(g.build_arch, sizeof(g.build_arch), "%s", arch);
        const char *repo = jobj_str(obj, "repoPath", "");
        if (repo && repo[0] != '\0') snprintf(g.build_repo_path, sizeof(g.build_repo_path), "%s", repo);
      }
    }
    g_object_unref(p);
    g_free(raw);
  }

  snprintf(g.update_status, sizeof(g.update_status), "%s", "idle");
  snprintf(g.update_latest_version, sizeof(g.update_latest_version), "%s", g.build_version);
  g.update_latest_build = g.build_number;
  snprintf(g.update_latest_commit, sizeof(g.update_latest_commit), "%s", g.build_short_commit);
  snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "none");
  g.update_poll_sec = (strcmp(g.build_channel, "production") == 0) ? 300u : 60u;
}

static void push_update_state_to_web(void) {
  JsonObject *obj = json_object_new();
  json_object_set_string_member(obj, "kind", "update");
  json_object_set_string_member(obj, "status", g.update_status[0] ? g.update_status : "idle");
  json_object_set_string_member(obj, "channel", g.build_channel);
  json_object_set_string_member(obj, "currentVersion", g.build_version);
  json_object_set_int_member(obj, "currentBuild", g.build_number);
  json_object_set_string_member(obj, "currentCommit", g.build_short_commit);
  json_object_set_string_member(obj, "latestVersion", g.update_latest_version);
  json_object_set_int_member(obj, "latestBuild", g.update_latest_build);
  json_object_set_string_member(obj, "latestCommit", g.update_latest_commit);
  json_object_set_string_member(obj, "summary", g.update_summary);
  json_object_set_boolean_member(obj, "canAutoApply", g.update_can_auto_apply);
  json_object_set_string_member(obj, "autoApplyMode", g.update_apply_mode[0] ? g.update_apply_mode : "none");
  json_object_set_string_member(obj, "detail", g.update_detail);
  push_obj_event_to_web(obj);
}

static void updater_compute_apply_capability(void) {
  if (strcmp(g.build_channel, "dev") == 0 && is_valid_git_repo_path(g.build_repo_path)) {
    g.update_can_auto_apply = TRUE;
    snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "rebuild");
    return;
  }
  if (g_str_has_prefix(g.update_artifact_url, "https://") &&
      is_sha256_hex_str(g.update_artifact_sha256) &&
      (strcmp(g.update_artifact_format, "tar.gz") == 0 ||
       strcmp(g.update_artifact_format, "zip") == 0)) {
    g.update_can_auto_apply = TRUE;
    snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "download");
    return;
  }
  g.update_can_auto_apply = FALSE;
  snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "none");
}

static gboolean on_update_poll_timer(gpointer unused) {
  (void)unused;
  updater_check_async(FALSE);
  return G_SOURCE_CONTINUE;
}

static void updater_reschedule_timer(guint seconds) {
  if (seconds < 15u) seconds = 15u;
  if (seconds > 3600u) seconds = 3600u;
  g.update_poll_sec = seconds;
  if (g.update_timer_id > 0) {
    g_source_remove(g.update_timer_id);
    g.update_timer_id = 0;
  }
  g.update_timer_id = g_timeout_add_seconds(g.update_poll_sec, on_update_poll_timer, NULL);
}

typedef struct {
  char origin[256];
  char channel[16];
  char version[64];
  gint64 build;
  char commit[64];
  char arch[16];
} UpdateCheckJob;

typedef struct {
  gboolean ok;
  int64_t decision;
  char latest_version[64];
  gint64 latest_build;
  char latest_commit[16];
  char summary[256];
  char artifact_url[512];
  char artifact_sha256[80];
  char artifact_format[24];
  guint poll_sec;
} UpdateCheckResult;

static gboolean on_update_check_done(gpointer data) {
  UpdateCheckResult *res = (UpdateCheckResult *)data;
  g.update_check_in_flight = FALSE;
  if (!res->ok) {
    if (strcmp(g.update_status, "checking") == 0) {
      snprintf(g.update_status, sizeof(g.update_status), "%s", "idle");
      push_update_state_to_web();
    }
    g_free(res);
    return G_SOURCE_REMOVE;
  }

  if (res->poll_sec >= 15u && res->poll_sec <= 3600u && res->poll_sec != g.update_poll_sec) {
    updater_reschedule_timer(res->poll_sec);
  }
  snprintf(g.update_latest_version, sizeof(g.update_latest_version), "%s", res->latest_version);
  g.update_latest_build = res->latest_build;
  snprintf(g.update_latest_commit, sizeof(g.update_latest_commit), "%s", res->latest_commit);
  snprintf(g.update_summary, sizeof(g.update_summary), "%s", res->summary);
  snprintf(g.update_artifact_url, sizeof(g.update_artifact_url), "%s", res->artifact_url);
  snprintf(g.update_artifact_sha256, sizeof(g.update_artifact_sha256), "%s", res->artifact_sha256);
  snprintf(g.update_artifact_format, sizeof(g.update_artifact_format), "%s", res->artifact_format);

  if (res->decision == 1) {
    updater_compute_apply_capability();
    if (!g.update_apply_in_flight) {
      snprintf(g.update_status, sizeof(g.update_status), "%s",
               g.update_deferred_until_turn_end ? "ready" : "available");
      if (!g.update_deferred_until_turn_end) g.update_detail[0] = '\0';
    }
    push_update_state_to_web();
    const char *auto_apply = g_getenv("OA_AUTO_APPLY_UPDATE");
    if (auto_apply && strcmp(auto_apply, "1") == 0 &&
        g.update_can_auto_apply && !g.update_apply_in_flight && !g.update_deferred_until_turn_end) {
      updater_apply();
    }
  } else if (res->decision == 0) {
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

  g_free(res);
  return G_SOURCE_REMOVE;
}

static gpointer update_check_thread(gpointer data) {
  UpdateCheckJob *job = (UpdateCheckJob *)data;
  UpdateCheckResult *res = g_new0(UpdateCheckResult, 1);

  char path[256];
  snprintf(path, sizeof(path),
           "/api/updates/manifest?app=desktop-bare&channel=%s&platform=linux&arch=%s",
           job->channel, job->arch);

  HttpJsonResp resp = http_json_request(job->origin, "GET", path, NULL, NULL);
  if (resp.status >= 200 && resp.status < 300 && resp.json) {
    const char *schema = jobj_str(resp.json, "schema", "");
    coax_string schema_s = {schema ? schema : "", (int64_t)strlen(schema ? schema : "")};
    JsonObject *latest = jobj_obj(resp.json, "latest");
    if (oa_bare_is_update_manifest_schema(schema_s) == 1 && latest) {
      const char *r_ver = jobj_str(latest, "version", job->version);
      gint64 r_build = 0;
      (void)jobj_int(latest, "build", &r_build);
      const char *r_commit_raw = jobj_str(latest, "commit", "");
      char *r_commit = g_ascii_strdown(r_commit_raw ? r_commit_raw : "", -1);
      const char *r_short_raw = jobj_str(latest, "shortCommit", "");
      char *r_short = (r_short_raw && r_short_raw[0] != '\0')
                          ? g_ascii_strdown(r_short_raw, -1)
                          : g_strndup(r_commit, 10);
      const char *r_summary = jobj_str(latest, "summary", "");
      gint64 poll_val = (strcmp(job->channel, "production") == 0) ? 300 : 60;
      (void)jobj_int(resp.json, "pollIntervalSec", &poll_val);

      JsonObject *art = jobj_obj(resp.json, "artifact");
      if (art) {
        const char *a_url = jobj_str(art, "url", "");
        const char *a_sha = jobj_str(art, "sha256", "");
        const char *a_fmt = jobj_str(art, "format", "none");
        char *a_sha_lc = g_ascii_strdown(a_sha ? a_sha : "", -1);
        snprintf(res->artifact_url, sizeof(res->artifact_url), "%s", a_url ? a_url : "");
        snprintf(res->artifact_sha256, sizeof(res->artifact_sha256), "%s", a_sha_lc);
        snprintf(res->artifact_format, sizeof(res->artifact_format), "%s", a_fmt ? a_fmt : "none");
        g_free(a_sha_lc);
      } else {
        snprintf(res->artifact_format, sizeof(res->artifact_format), "%s", "none");
      }

      coax_string ch_s = {job->channel, (int64_t)strlen(job->channel)};
      coax_string cv_s = {job->version, (int64_t)strlen(job->version)};
      coax_string cc_s = {job->commit, (int64_t)strlen(job->commit)};
      coax_string rv_s = {r_ver ? r_ver : "", (int64_t)strlen(r_ver ? r_ver : "")};
      coax_string rc_s = {r_commit, (int64_t)strlen(r_commit)};
      res->decision = oa_bare_check_update(ch_s, cv_s, job->build, cc_s, rv_s, r_build, rc_s);
      res->ok = TRUE;
      snprintf(res->latest_version, sizeof(res->latest_version), "%s", r_ver ? r_ver : job->version);
      res->latest_build = r_build;
      snprintf(res->latest_commit, sizeof(res->latest_commit), "%.10s", r_short);
      snprintf(res->summary, sizeof(res->summary), "%s", r_summary ? r_summary : "");
      res->poll_sec = (poll_val >= 15 && poll_val <= 3600) ? (guint)poll_val : 60u;

      g_free(r_commit);
      g_free(r_short);
    }
  }
  http_json_resp_free(&resp);
  g_free(job);
  g_idle_add(on_update_check_done, res);
  return NULL;
}

static void updater_check_async(gboolean force) {
  if (g.update_check_in_flight || g.update_apply_in_flight) return;
  gint64 now = now_ms();
  if (!force && g.update_last_check_ms > 0 && (now - g.update_last_check_ms) < 15000) return;

  g.update_check_in_flight = TRUE;
  g.update_last_check_ms = now;
  if (strcmp(g.update_status, "idle") == 0) {
    snprintf(g.update_status, sizeof(g.update_status), "%s", "checking");
    push_update_state_to_web();
  }

  UpdateCheckJob *job = g_new0(UpdateCheckJob, 1);
  snprintf(job->origin, sizeof(job->origin), "%s", g.update_origin);
  snprintf(job->channel, sizeof(job->channel), "%s", g.build_channel);
  snprintf(job->version, sizeof(job->version), "%s", g.build_version);
  job->build = g.build_number;
  snprintf(job->commit, sizeof(job->commit), "%s", g.build_commit);
  snprintf(job->arch, sizeof(job->arch), "%s", g.build_arch);
  g_thread_unref(g_thread_new("oa-update-check", update_check_thread, job));
}

static void updater_check_if_stale(void) {
  if (g.update_apply_in_flight) return;
  gint64 now = now_ms();
  if (g.update_last_check_ms > 0 && (now - g.update_last_check_ms) < 30000) return;
  updater_check_async(FALSE);
}

static gboolean on_update_initial_timer(gpointer unused) {
  (void)unused;
  g.update_initial_timer_id = 0;
  updater_check_async(TRUE);
  return G_SOURCE_REMOVE;
}

static void updater_start(void) {
  push_update_state_to_web();
  guint delay_ms = 2000u;
  const char *env_delay = g_getenv("OA_UPDATE_INITIAL_DELAY_MS");
  if (env_delay && env_delay[0] != '\0') {
    int parsed = atoi(env_delay);
    if (parsed >= 0 && parsed <= 60000) delay_ms = (guint)parsed;
  }
  if (g.update_initial_timer_id > 0) g_source_remove(g.update_initial_timer_id);
  g.update_initial_timer_id = g_timeout_add(delay_ms, on_update_initial_timer, NULL);
  updater_reschedule_timer(g.update_poll_sec);
}

typedef struct {
  char mode[24];
  char repo_path[OA_PATH_MAX];
  char exe_dir[OA_PATH_MAX];
  char cur_commit[64];
  char artifact_url[512];
  char artifact_sha256[80];
  char artifact_format[24];
} UpdateApplyJob;

typedef struct {
  gboolean ok;
  char error_msg[256];
} UpdateApplyResult;

static void spawn_detached_relaunch(const char *exe_dir) {
  char bin_path[OA_PATH_MAX + 32];
  snprintf(bin_path, sizeof(bin_path), "%s/OpenAgents", exe_dir);
  char pid_str[32];
  snprintf(pid_str, sizeof(pid_str), "%ld", (long)getpid());
  const char *relaunch_script =
      "pid=\"$1\"; bin=\"$2\"; "
      "for _ in $(seq 1 50); do kill -0 \"$pid\" 2>/dev/null || break; sleep 0.1; done; "
      "nohup \"$bin\" >/tmp/openagents-bare-linux.log 2>&1 </dev/null &";
  char *argv[] = {"/usr/bin/env", "setsid", "bash", "-c", (char *)relaunch_script, "_", pid_str, bin_path, NULL};
  (void)g_spawn_async(NULL, argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL);
}

static gboolean on_update_apply_done(gpointer data) {
  UpdateApplyResult *res = (UpdateApplyResult *)data;
  if (res->ok) {
    snprintf(g.update_status, sizeof(g.update_status), "%s", "ready");
    snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Restarting OpenAgents...");
    push_update_state_to_web();
    spawn_detached_relaunch(g.exe_dir);
    if (g.update_timer_id > 0) {
    g_source_remove(g.update_timer_id);
    g.update_timer_id = 0;
  }
  if (g.update_initial_timer_id > 0) {
    g_source_remove(g.update_initial_timer_id);
    g.update_initial_timer_id = 0;
  }
  worker_shutdown();
    if (g.app) g_application_quit(G_APPLICATION(g.app));
  } else {
    g.update_apply_in_flight = FALSE;
    snprintf(g.update_status, sizeof(g.update_status), "%s", "error");
    snprintf(g.update_detail, sizeof(g.update_detail), "%s",
             res->error_msg[0] ? res->error_msg : "Update failed");
    push_update_state_to_web();
  }
  g_free(res);
  return G_SOURCE_REMOVE;
}

static gpointer update_apply_thread(gpointer data) {
  UpdateApplyJob *job = (UpdateApplyJob *)data;
  UpdateApplyResult *res = g_new0(UpdateApplyResult, 1);

  if (strcmp(job->mode, "rebuild") == 0) {
    const char *script =
        "set -euo pipefail\n"
        "git -C \"$OA_UPDATE_REPO\" fetch origin main\n"
        "wt=\"$(mktemp -d /tmp/oa-updater-XXXXXX)\"\n"
        "cleanup() { git -C \"$OA_UPDATE_REPO\" worktree remove --force \"$wt\" >/dev/null 2>&1 || rm -rf \"$wt\"; }\n"
        "trap cleanup EXIT\n"
        "git -C \"$OA_UPDATE_REPO\" worktree add --detach \"$wt\" origin/main >/dev/null\n"
        "if [ -d \"$OA_UPDATE_REPO/web/node_modules\" ] && cmp -s \"$OA_UPDATE_REPO/web/pnpm-lock.yaml\" \"$wt/web/pnpm-lock.yaml\"; then\n"
        "  ln -s \"$OA_UPDATE_REPO/web/node_modules\" \"$wt/web/node_modules\"\n"
        "  export npm_config_verify_deps_before_run=false\n"
        "else\n"
        "  pnpm --dir \"$wt/web\" install --frozen-lockfile\n"
        "fi\n"
        "if [ -x \"$OA_UPDATE_REPO/coax/bin/coax\" ] && git -C \"$OA_UPDATE_REPO\" diff --quiet \"$OA_UPDATE_CUR_COMMIT\" origin/main -- coax/src coax/lib/compiler 2>/dev/null; then\n"
        "  export COAX=\"$OA_UPDATE_REPO/coax/bin/coax\"\n"
        "fi\n"
        "OA_DESKTOP_BUILD=\"$OA_UPDATE_TARGET_DIR\" OA_BUILD_CHANNEL=dev OA_BUILD_REPO_PATH=\"$OA_UPDATE_REPO\" \"$wt/apps/desktop/linux/build.sh\" --install\n";
    char **envp = g_get_environ();
    envp = g_environ_setenv(envp, "OA_UPDATE_REPO", job->repo_path, TRUE);
    envp = g_environ_setenv(envp, "OA_UPDATE_TARGET_DIR", job->exe_dir, TRUE);
    envp = g_environ_setenv(envp, "OA_UPDATE_CUR_COMMIT", job->cur_commit, TRUE);

    char *argv[] = {"/usr/bin/env", "bash", "-c", (char *)script, NULL};
    char *err_out = NULL;
    gint wait_status = 0;
    GError *err = NULL;
    gboolean spawned = g_spawn_sync(
        NULL, argv, envp, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, &err_out, &wait_status, &err);
    g_strfreev(envp);
    if (spawned && WIFEXITED(wait_status) && WEXITSTATUS(wait_status) == 0) {
      res->ok = TRUE;
    } else {
      res->ok = FALSE;
      if (err_out && err_out[0] != '\0') {
        g_strstrip(err_out);
        size_t elen = strlen(err_out);
        const char *tail = elen > 200 ? err_out + (elen - 200) : err_out;
        snprintf(res->error_msg, sizeof(res->error_msg), "%s", tail);
      } else if (err && err->message) {
        snprintf(res->error_msg, sizeof(res->error_msg), "%s", err->message);
      } else {
        snprintf(res->error_msg, sizeof(res->error_msg), "Rebuild failed");
      }
    }
    if (err) g_error_free(err);
    g_free(err_out);
  } else if (strcmp(job->mode, "download") == 0) {
    SoupSession *session = soup_session_new();
    soup_session_set_timeout(session, 120);
    SoupMessage *msg = soup_message_new("GET", job->artifact_url);
    GError *err = NULL;
    GBytes *bytes = msg ? soup_session_send_and_read(session, msg, NULL, &err) : NULL;
    guint code = msg ? soup_message_get_status(msg) : 0;
    if (!bytes || code < 200 || code >= 300) {
      snprintf(res->error_msg, sizeof(res->error_msg), "%s",
               (err && err->message) ? err->message : "Failed to download update archive");
    } else {
      gsize sz = 0;
      const guchar *ptr = g_bytes_get_data(bytes, &sz);
      char *digest = g_compute_checksum_for_data(G_CHECKSUM_SHA256, ptr, sz);
      if (!digest || strcmp(digest, job->artifact_sha256) != 0) {
        snprintf(res->error_msg, sizeof(res->error_msg), "Update checksum verification failed");
      } else {
        char *tmp_dir = g_dir_make_tmp("oa-update-XXXXXX", NULL);
        if (!tmp_dir) {
          snprintf(res->error_msg, sizeof(res->error_msg), "Failed to create staging directory");
        } else {
          char *archive_path = g_build_filename(tmp_dir, "archive.pkg", NULL);
          if (g_file_set_contents(archive_path, (const char *)ptr, (gssize)sz, NULL)) {
            const char *swap_script =
                "set -euo pipefail\n"
                "mkdir -p \"$OA_STAGE/out\"\n"
                "if [ \"$OA_FMT\" = \"tar.gz\" ]; then tar -xzf \"$OA_ARC\" -C \"$OA_STAGE/out\"; else unzip -q \"$OA_ARC\" -d \"$OA_STAGE/out\"; fi\n"
                "src=\"$OA_STAGE/out\"\n"
                "if [ ! -f \"$src/OpenAgents\" ]; then\n"
                "  sub=\"$(find \"$src\" -maxdepth 2 -name OpenAgents -type f | head -n 1)\"\n"
                "  [ -n \"$sub\" ] && src=\"$(dirname \"$sub\")\"\n"
                "fi\n"
                "[ -f \"$src/OpenAgents\" ]\n"
                "rm -rf \"${OA_TARGET}.old\"\n"
                "mv \"$OA_TARGET\" \"${OA_TARGET}.old\"\n"
                "mv \"$src\" \"$OA_TARGET\"\n"
                "rm -rf \"${OA_TARGET}.old\" \"$OA_STAGE\"\n";
            char **envp = g_get_environ();
            envp = g_environ_setenv(envp, "OA_STAGE", tmp_dir, TRUE);
            envp = g_environ_setenv(envp, "OA_ARC", archive_path, TRUE);
            envp = g_environ_setenv(envp, "OA_FMT", job->artifact_format, TRUE);
            envp = g_environ_setenv(envp, "OA_TARGET", job->exe_dir, TRUE);
            char *argv[] = {"/usr/bin/env", "bash", "-c", (char *)swap_script, NULL};
            gint wait_status = 0;
            gboolean ok_swap = g_spawn_sync(NULL, argv, envp, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL, &wait_status, NULL);
            g_strfreev(envp);
            if (ok_swap && WIFEXITED(wait_status) && WEXITSTATUS(wait_status) == 0) {
              res->ok = TRUE;
            } else {
              snprintf(res->error_msg, sizeof(res->error_msg), "Failed to install downloaded update");
            }
          } else {
            snprintf(res->error_msg, sizeof(res->error_msg), "Failed to write update archive");
          }
          g_free(archive_path);
          g_free(tmp_dir);
        }
      }
      g_free(digest);
    }
    if (err) g_error_free(err);
    if (bytes) g_bytes_unref(bytes);
    if (msg) g_object_unref(msg);
    g_object_unref(session);
  } else {
    snprintf(res->error_msg, sizeof(res->error_msg), "Automatic update is not available");
  }

  g_free(job);
  g_idle_add(on_update_apply_done, res);
  return NULL;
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
    snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Automatic update is not available for this installation");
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

  g.update_deferred_until_turn_end = FALSE;
  g.update_apply_in_flight = TRUE;
  snprintf(g.update_status, sizeof(g.update_status), "%s", "updating");
  snprintf(g.update_detail, sizeof(g.update_detail), "%s",
           strcmp(g.update_apply_mode, "rebuild") == 0 ? "Building latest main..." : "Downloading update...");
  push_update_state_to_web();

  UpdateApplyJob *job = g_new0(UpdateApplyJob, 1);
  snprintf(job->mode, sizeof(job->mode), "%s", g.update_apply_mode);
  snprintf(job->repo_path, sizeof(job->repo_path), "%s", g.build_repo_path);
  snprintf(job->exe_dir, sizeof(job->exe_dir), "%s", g.exe_dir);
  snprintf(job->cur_commit, sizeof(job->cur_commit), "%s", g.build_commit);
  snprintf(job->artifact_url, sizeof(job->artifact_url), "%s", g.update_artifact_url);
  snprintf(job->artifact_sha256, sizeof(job->artifact_sha256), "%s", g.update_artifact_sha256);
  snprintf(job->artifact_format, sizeof(job->artifact_format), "%s", g.update_artifact_format);
  g_thread_unref(g_thread_new("oa-update-apply", update_apply_thread, job));
}

static void updater_on_turn_ended(void) {
  if (g.update_deferred_until_turn_end && !g.turn_active && !g.update_apply_in_flight) {
    updater_apply();
  }
}

// ---------------------------------------------------------------- Coax validation + JS message handler

static char *validate_prompt_with_coax(const char *text) {
  if (!text) return NULL;
  size_t in_len = strlen(text);
  size_t out_cap = in_len + 1 > 64 ? in_len + 1 : 64;
  uint8_t *out_buf = g_malloc0(out_cap + 1);
  coax_string coax_in = {text, (int64_t)in_len};
  coax_v_u8 coax_out = {out_buf, (int64_t)out_cap};
  int64_t count = oa_bare_accept_prompt(coax_in, coax_out);
  if (count <= 0) {
    g_free(out_buf);
    return NULL;
  }
  out_buf[count] = '\0';
  return (char *)out_buf;
}

static void on_script_message(WebKitUserContentManager *ucm, JSCValue *value, gpointer unused) {
  (void)ucm;
  (void)unused;
  char *json = jsc_value_to_json(value, 0);
  if (!json) return;

  JsonParser *p = json_parser_new();
  if (json_parser_load_from_data(p, json, -1, NULL)) {
    JsonNode *root = json_parser_get_root(p);
    if (root && JSON_NODE_HOLDS_OBJECT(root)) {
      JsonObject *body = json_node_get_object(root);
      const char *method = jobj_str(body, "method", NULL);
      const char *id = jobj_str(body, "id", "");
      if (method) {
        if (strcmp(method, "drag") == 0) {
          // Handled natively by Wayland/X11 compositor.
        } else if (strcmp(method, "getAuth") == 0) {
          if (g.auth_verified) {
            push_auth_state_to_web();
          } else {
            verify_auth_state_async();
          }
        } else if (strcmp(method, "authMagicStart") == 0) {
          const char *email = jobj_str(body, "email", "");
          MagicStartJob *job = g_new0(MagicStartJob, 1);
          snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
          snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
          char *clean = g_utf8_strdown(email, -1);
          g_strstrip(clean);
          snprintf(job->email, sizeof(job->email), "%s", clean);
          g_free(clean);
          g_thread_unref(g_thread_new("oa-magic-start", magic_start_thread, job));
        } else if (strcmp(method, "authMagicVerify") == 0) {
          const char *email = jobj_str(body, "email", "");
          const char *code = jobj_str(body, "code", "");
          AuthCompleteJob *job = g_new0(AuthCompleteJob, 1);
          snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
          snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
          char *clean = g_utf8_strdown(email, -1);
          g_strstrip(clean);
          snprintf(job->email, sizeof(job->email), "%s", clean[0] ? clean : g.pending_magic_email);
          g_free(clean);
          snprintf(job->code, sizeof(job->code), "%s", code);
          snprintf(job->pending, sizeof(job->pending), "%s", g.pending_magic_token);
          job->is_oauth_exchange = FALSE;
          g_thread_unref(g_thread_new("oa-magic-verify", auth_complete_thread, job));
        } else if (strcmp(method, "authOAuth") == 0) {
          const char *provider = jobj_str(body, "provider", "GoogleOAuth");
          const char *hint = jobj_str(body, "emailHint", "");
          OAuthStartJob *job = g_new0(OAuthStartJob, 1);
          snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
          snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
          snprintf(job->provider, sizeof(job->provider), "%s", provider);
          snprintf(job->email_hint, sizeof(job->email_hint), "%s", hint);
          g_thread_unref(g_thread_new("oa-oauth-cfg", oauth_config_thread, job));
        } else if (strcmp(method, "authSyncToken") == 0) {
          gboolean force_refresh = jobj_bool(body, "forceRefresh", FALSE);
          if (!g.auth_verified || g.auth.access_token[0] == '\0') {
            JsonObject *ack = json_object_new();
            json_object_set_boolean_member(ack, "ok", FALSE);
            json_object_set_string_member(ack, "message", "Not signed in.");
            push_rpc_reply_to_web(id, ack);
          } else if (!force_refresh && g.sync_grant.token[0] != '\0' &&
                     g.sync_grant.expires_at_ms > now_ms() + 60000) {
            JsonObject *ack = json_object_new();
            json_object_set_boolean_member(ack, "ok", TRUE);
            json_object_set_string_member(ack, "token", g.sync_grant.token);
            json_object_set_int_member(ack, "expiresAtMs", g.sync_grant.expires_at_ms);
            json_object_set_string_member(ack, "accountId", g.sync_grant.account_id);
            json_object_set_string_member(ack, "convexUrl", g.sync_grant.convex_url);
            push_rpc_reply_to_web(id, ack);
          } else {
            SyncTokenJob *job = g_new0(SyncTokenJob, 1);
            snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
            job->session = g.auth;
            g_thread_unref(g_thread_new("oa-sync-token", sync_token_thread, job));
          }
        } else if (strcmp(method, "authLogout") == 0) {
          perform_logout();
          if (id[0] != '\0') {
            JsonObject *ack = json_object_new();
            json_object_set_boolean_member(ack, "ok", TRUE);
            push_rpc_reply_to_web(id, ack);
          }
        } else if (strcmp(method, "interrupt") == 0) {
          if (g.auth_verified) worker_interrupt();
        } else if (strcmp(method, "getCwd") == 0) {
          push_cwd_state_to_web();
        } else if (strcmp(method, "getUpdateState") == 0) {
          push_update_state_to_web();
        } else if (strcmp(method, "checkForUpdate") == 0) {
          updater_check_async(TRUE);
        } else if (strcmp(method, "applyUpdate") == 0) {
          updater_apply();
        } else if (strcmp(method, "pickCwd") == 0) {
          if (g.auth_verified) pick_working_directory();
        } else if (strcmp(method, "setCwd") == 0) {
          if (g.auth_verified) {
            const char *path = jobj_str(body, "path", NULL);
            if (path) apply_working_directory(path);
          }
        } else if (strcmp(method, "setConversation") == 0) {
          if (g.auth_verified) {
            const char *conv_id = jobj_str(body, "conversationId", "");
            worker_set_conversation(conv_id);
          }
        } else if (strcmp(method, "submit") == 0) {
          // Strict auth gate: never process inference for unauthenticated users.
          if (!g.auth_verified || g.auth.access_token[0] == '\0') {
            push_auth_state_to_web();
            push_ack_to_web(id, FALSE);
          } else {
            const char *text = jobj_str(body, "text", "");
            JsonArray *attachments = sanitize_image_attachments(body);
            char *validated = validate_prompt_with_coax(text);
            if (!validated && attachments && json_array_get_length(attachments) > 0) {
              const char *fallback = json_array_get_length(attachments) == 1
                                       ? "Analyze the attached image."
                                       : "Analyze the attached images.";
              validated = validate_prompt_with_coax(fallback);
            }
            gboolean accepted = validated != NULL;
            if (validated) {
              worker_send_prompt(validated, attachments);
              g_free(validated);
            }
            if (attachments) json_array_unref(attachments);
            push_ack_to_web(id, accepted);
          }
        }
      }
    }
  }
  g_object_unref(p);
  g_free(json);
}

// ---------------------------------------------------------------- Custom openagents:// scheme handler

static const char *mime_type_for_path(const char *path) {
  static const char *const MAP[][2] = {
      {".html", "text/html; charset=utf-8"},
      {".htm", "text/html; charset=utf-8"},
      {".js", "application/javascript; charset=utf-8"},
      {".mjs", "application/javascript; charset=utf-8"},
      {".css", "text/css; charset=utf-8"},
      {".json", "application/json; charset=utf-8"},
      {".svg", "image/svg+xml"},
      {".png", "image/png"},
      {".woff2", "font/woff2"},
      {NULL, NULL}
  };
  for (int i = 0; MAP[i][0]; i++) {
    if (g_str_has_suffix(path, MAP[i][0])) return MAP[i][1];
  }
  return "application/octet-stream";
}

static void on_scheme_request(WebKitURISchemeRequest *req, gpointer unused) {
  (void)unused;
  const char *rel = webkit_uri_scheme_request_get_path(req);
  while (rel && *rel == '/') rel++;
  char *root = g_canonicalize_filename(g.web_root, NULL);
  char *want = g_build_filename(root, (rel && rel[0] != '\0') ? rel : "index.html", NULL);
  char *canon = g_canonicalize_filename(want, NULL);
  size_t rn = strlen(root);
  gboolean inside = strncmp(canon, root, rn) == 0 && (canon[rn] == '/' || canon[rn] == '\0');
  char *path = (inside && g_file_test(canon, G_FILE_TEST_IS_REGULAR))
                   ? g_strdup(canon)
                   : g_build_filename(root, "index.html", NULL);

  char *data = NULL;
  gsize len = 0;
  if (!g_file_get_contents(path, &data, &len, NULL)) {
    GError *err = g_error_new(G_IO_ERROR, G_IO_ERROR_NOT_FOUND, "Not found");
    webkit_uri_scheme_request_finish_error(req, err);
    g_error_free(err);
  } else {
    GInputStream *stream = g_memory_input_stream_new_from_data(data, (gssize)len, g_free);
    WebKitURISchemeResponse *resp = webkit_uri_scheme_response_new(stream, (gint64)len);
    webkit_uri_scheme_response_set_content_type(resp, mime_type_for_path(path));
    SoupMessageHeaders *hdrs = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    soup_message_headers_append(hdrs, "Access-Control-Allow-Origin", "*");
    soup_message_headers_append(
        hdrs, "Cache-Control", g_str_has_suffix(path, ".html") ? "no-cache" : "public, max-age=3600");
    webkit_uri_scheme_response_set_http_headers(resp, hdrs);
    webkit_uri_scheme_response_set_status(resp, 200, NULL);
    webkit_uri_scheme_request_finish_with_response(req, resp);
    g_object_unref(resp);
    g_object_unref(stream);
  }

  g_free(path);
  g_free(canon);
  g_free(want);
  g_free(root);
}

static gboolean on_decide_policy(
    WebKitWebView *view,
    WebKitPolicyDecision *decision,
    WebKitPolicyDecisionType type,
    gpointer unused) {
  (void)view;
  (void)unused;
  if (type != WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION &&
      type != WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION) {
    return FALSE;
  }
  WebKitNavigationAction *na =
      webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(decision));
  const char *uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(na));
  if (uri && (g_str_has_prefix(uri, "openagents:") || g_str_has_prefix(uri, "about:"))) {
    webkit_policy_decision_use(decision);
    return TRUE;
  }
  if (uri && (g_str_has_prefix(uri, "http://") || g_str_has_prefix(uri, "https://") ||
              g_str_has_prefix(uri, "mailto:"))) {
    (void)g_app_info_launch_default_for_uri(uri, NULL, NULL);
  }
  webkit_policy_decision_ignore(decision);
  return TRUE;
}

static void on_load_changed(WebKitWebView *view, WebKitLoadEvent ev, gpointer unused) {
  (void)view;
  (void)unused;
  if (ev != WEBKIT_LOAD_FINISHED) return;
  push_cwd_state_to_web();
  push_update_state_to_web();
  if (g.auth_verified) {
    push_auth_state_to_web();
  } else {
    verify_auth_state_async();
  }
  focus_web_input();
}

static void on_window_active_changed(GObject *obj, GParamSpec *pspec, gpointer unused) {
  (void)pspec;
  (void)unused;
  if (gtk_window_is_active(GTK_WINDOW(obj))) {
    focus_web_input();
    updater_check_if_stale();
  }
}

static gboolean on_exit_timer(gpointer unused) {
  (void)unused;
  if (g.app) g_application_quit(G_APPLICATION(g.app));
  return G_SOURCE_REMOVE;
}

// ---------------------------------------------------------------- GTK4 window setup

static void initial_window_size(int *out_w, int *out_h) {
  int w = 1480;
  int h = 960;
  GdkDisplay *display = gdk_display_get_default();
  GListModel *monitors = display ? gdk_display_get_monitors(display) : NULL;
  if (monitors && g_list_model_get_n_items(monitors) > 0) {
    GdkMonitor *mon = GDK_MONITOR(g_list_model_get_item(monitors, 0));
    if (mon) {
      GdkRectangle geo;
      gdk_monitor_get_geometry(mon, &geo);
      g_object_unref(mon);
      if (geo.width > 0 && geo.height > 0) {
        int tw = (int)lround((double)geo.width * 0.88);
        int th = (int)lround((double)geo.height * 0.90);
        if (tw < 1280) tw = 1280;
        if (tw > 1680) tw = 1680;
        if (th < 860) th = 860;
        if (th > 1120) th = 1120;
        w = tw < geo.width ? tw : geo.width;
        h = th < geo.height ? th : geo.height;
      }
    }
  }
  *out_w = w;
  *out_h = h;
}

static void on_activate(GtkApplication *app, gpointer unused) {
  (void)unused;
  if (g.window) {
    gtk_window_present(g.window);
    focus_web_input();
    return;
  }

  g_object_set(gtk_settings_get_default(), "gtk-application-prefer-dark-theme", TRUE, NULL);

  GtkCssProvider *css = gtk_css_provider_new();
  gtk_css_provider_load_from_string(css, "window { background-color: #09090a; }");
  GdkDisplay *display = gdk_display_get_default();
  if (display) {
    gtk_style_context_add_provider_for_display(
        display, GTK_STYLE_PROVIDER(css), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
  }
  g_object_unref(css);

  int win_w = 1480, win_h = 960;
  initial_window_size(&win_w, &win_h);

  g.window = GTK_WINDOW(gtk_application_window_new(app));
  gtk_window_set_title(g.window, "OpenAgents");
  gtk_window_set_decorated(g.window, FALSE);
  gtk_window_set_default_size(g.window, win_w, win_h);
  gtk_widget_set_size_request(GTK_WIDGET(g.window), 520, 360);

  WebKitWebContext *ctx = webkit_web_context_get_default();
  webkit_web_context_register_uri_scheme(ctx, "openagents", on_scheme_request, NULL, NULL);
  WebKitSecurityManager *sec = webkit_web_context_get_security_manager(ctx);
  webkit_security_manager_register_uri_scheme_as_secure(sec, "openagents");
  webkit_security_manager_register_uri_scheme_as_cors_enabled(sec, "openagents");

  WebKitUserContentManager *ucm = webkit_user_content_manager_new();
  char *initial_cwd_json = build_cwd_state_json();
  char *os_init = g_strdup_printf(
      "window.__oaBareInitialCwd = %s;\n"
      "if (document.documentElement) { document.documentElement.setAttribute('data-desktop-os', 'linux'); }\n"
      "document.addEventListener('DOMContentLoaded', function() {\n"
      "  if (document.documentElement) { document.documentElement.setAttribute('data-desktop-os', 'linux'); }\n"
      "});\n",
      initial_cwd_json);
  g_free(initial_cwd_json);
  WebKitUserScript *script = webkit_user_script_new(
      os_init,
      WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
      WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
      NULL,
      NULL);
  g_free(os_init);
  webkit_user_content_manager_add_script(ucm, script);
  webkit_user_script_unref(script);

  g_signal_connect(ucm, "script-message-received::oaDesktop", G_CALLBACK(on_script_message), NULL);
  webkit_user_content_manager_register_script_message_handler(ucm, "oaDesktop", NULL);

  g.view = WEBKIT_WEB_VIEW(g_object_new(WEBKIT_TYPE_WEB_VIEW, "user-content-manager", ucm, NULL));
  g_object_unref(ucm);

  GdkRGBA bg = {0.0353f, 0.0353f, 0.0392f, 1.0f};
  webkit_web_view_set_background_color(g.view, &bg);

  WebKitSettings *settings = webkit_web_view_get_settings(g.view);
  webkit_settings_set_enable_developer_extras(settings, TRUE);
  if (!g_getenv("OA_WEB_GPU")) {
    webkit_settings_set_hardware_acceleration_policy(
        settings, WEBKIT_HARDWARE_ACCELERATION_POLICY_NEVER);
  }

  g_signal_connect(g.view, "decide-policy", G_CALLBACK(on_decide_policy), NULL);
  g_signal_connect(g.view, "load-changed", G_CALLBACK(on_load_changed), NULL);
  g_signal_connect(g.window, "notify::is-active", G_CALLBACK(on_window_active_changed), NULL);

  gtk_window_set_child(g.window, GTK_WIDGET(g.view));
  webkit_web_view_load_uri(g.view, "openagents://app/index.html");
  gtk_window_present(g.window);

  // Do NOT warm-start oa-worker before authentication is verified.
  verify_auth_state_async();
  updater_start();

  if (g.exit_after_ms > 0) {
    g_timeout_add((guint)g.exit_after_ms, on_exit_timer, NULL);
  }
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);

  memset(&g, 0, sizeof(g));
  g.stdin_fd = -1;
  g.oauth_sock_fd = -1;
  g.stdout_buf = g_string_new(NULL);
  g.stderr_tail = g_string_new(NULL);
  g.pending_lines = g_ptr_array_new_with_free_func(g_free);

  resolve_api_origin();
  resolve_exe_dir(argc > 0 ? argv[0] : ".", g.exe_dir, sizeof(g.exe_dir));
  load_build_info();
  snprintf(g.web_root, sizeof(g.web_root), "%s/resources/WebUI", g.exe_dir);
  snprintf(g.worker_path, sizeof(g.worker_path), "%s/resources/oa-worker", g.exe_dir);

  for (int i = 1; i < argc; i++) {
    if ((strcmp(argv[i], "--cwd") == 0 || strcmp(argv[i], "--folder") == 0) && i + 1 < argc) {
      g.cli_cwd = argv[++i];
    } else if (strcmp(argv[i], "--exit-after-ms") == 0 && i + 1 < argc) {
      g.exit_after_ms = atoi(argv[++i]);
    }
  }

  char index_path[OA_PATH_MAX + 96];
  snprintf(index_path, sizeof(index_path), "%s/index.html", g.web_root);
  if (!g_file_test(index_path, G_FILE_TEST_IS_REGULAR)) {
    fprintf(stderr, "OpenAgents: WebUI not found at %s (run apps/desktop/build.sh)\n", g.web_root);
    return 1;
  }

  load_initial_directories();
  generate_session_id();

  // Keep WebKitGTK reliable on CoderOS / Wayland / GPU-constrained hosts unless OA_WEB_GPU=1 is set.
  if (!g_getenv("OA_WEB_GPU")) {
    g_setenv("GSK_RENDERER", "cairo", FALSE);
    g_setenv("WEBKIT_DISABLE_DMABUF_RENDERER", "1", FALSE);
  }

  g.app = gtk_application_new("com.openagents.desktop", G_APPLICATION_NON_UNIQUE);
  g_signal_connect(g.app, "activate", G_CALLBACK(on_activate), NULL);

  char *gtk_argv[] = {argv[0], NULL};
  int status = g_application_run(G_APPLICATION(g.app), 1, gtk_argv);

  if (g.update_timer_id > 0) {
    g_source_remove(g.update_timer_id);
    g.update_timer_id = 0;
  }
  if (g.update_initial_timer_id > 0) {
    g_source_remove(g.update_initial_timer_id);
    g.update_initial_timer_id = 0;
  }
  worker_shutdown();
  g_object_unref(g.app);
  if (g.recent_cwds) g_ptr_array_unref(g.recent_cwds);
  if (g.pending_lines) g_ptr_array_unref(g.pending_lines);
  if (g.stdout_buf) g_string_free(g.stdout_buf, TRUE);
  if (g.stderr_tail) g_string_free(g.stderr_tail, TRUE);
  return status;
}
