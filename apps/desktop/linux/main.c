// Firm reason: 6 (Linux GTK 4 + WebKitGTK 6.0 + oa-worker process host for the bare Coax + @effect/ui desktop app).
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <libsoup/soup.h>
#include <webkit/webkit.h>

#include "Bridge.h"

#define OA_PATH_MAX 4096
#define OA_MAX_RECENT_CWDS 8
#define OA_STDERR_TAIL_MAX 4096

typedef struct {
  GtkApplication *app;
  GtkWindow *window;
  WebKitWebView *view;

  char exe_dir[OA_PATH_MAX];
  char web_root[OA_PATH_MAX + 64];
  char worker_path[OA_PATH_MAX + 64];
  char cwd[OA_PATH_MAX];
  char session_id[64];
  GPtrArray *recent_cwds;  // char*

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

  const char *cli_cwd;
  int exit_after_ms;
} BareLinuxHost;

static BareLinuxHost g;

// ---------------------------------------------------------------- Path & JSON helpers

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

static char *desktop_state_file_path(void) {
  const char *xdg = g_getenv("XDG_CONFIG_HOME");
  if (xdg && xdg[0] != '\0') {
    return g_build_filename(xdg, "openagents", "desktop-state.json", NULL);
  }
  const char *home = g_get_home_dir();
  return g_build_filename(home ? home : "/tmp", ".config", "openagents", "desktop-state.json", NULL);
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

static gboolean ptr_array_contains_str(GPtrArray *arr, const char *needle) {
  if (!arr || !needle) return FALSE;
  for (guint i = 0; i < arr->len; i++) {
    if (strcmp((const char *)arr->pdata[i], needle) == 0) return TRUE;
  }
  return FALSE;
}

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
  if (len == 0) return;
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

  if (was_active && !was_stopping) {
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
}

static gboolean worker_ensure_started(void) {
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
  if (g.pending_lines) g_ptr_array_set_size(g.pending_lines, 0);
}

static void worker_send_prompt(const char *prompt) {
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
  (void)worker_ensure_started();
  return TRUE;
}

static void worker_shutdown(void) {
  g.shutting_down = TRUE;
  g.worker_gen += 1;
  worker_stop_process();
  g.turn_active = FALSE;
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
      if (method) {
        if (strcmp(method, "drag") == 0) {
          // Window management / dragging is handled natively by the Wayland/X11 compositor.
        } else if (strcmp(method, "interrupt") == 0) {
          worker_interrupt();
        } else if (strcmp(method, "getCwd") == 0) {
          push_cwd_state_to_web();
        } else if (strcmp(method, "pickCwd") == 0) {
          pick_working_directory();
        } else if (strcmp(method, "setCwd") == 0) {
          const char *path = jobj_str(body, "path", NULL);
          if (path) apply_working_directory(path);
        } else if (strcmp(method, "submit") == 0) {
          const char *id = jobj_str(body, "id", "");
          const char *text = jobj_str(body, "text", "");
          char *validated = validate_prompt_with_coax(text);
          gboolean accepted = validated != NULL;
          if (validated) {
            worker_send_prompt(validated);
            g_free(validated);
          }
          push_ack_to_web(id, accepted);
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
  focus_web_input();
}

static void on_window_active_changed(GObject *obj, GParamSpec *pspec, gpointer unused) {
  (void)pspec;
  (void)unused;
  if (gtk_window_is_active(GTK_WINDOW(obj))) {
    focus_web_input();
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

  (void)worker_ensure_started();

  if (g.exit_after_ms > 0) {
    g_timeout_add((guint)g.exit_after_ms, on_exit_timer, NULL);
  }
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  memset(&g, 0, sizeof(g));
  g.stdin_fd = -1;
  g.stdout_buf = g_string_new(NULL);
  g.stderr_tail = g_string_new(NULL);
  g.pending_lines = g_ptr_array_new_with_free_func(g_free);

  resolve_exe_dir(argc > 0 ? argv[0] : ".", g.exe_dir, sizeof(g.exe_dir));
  snprintf(g.web_root, sizeof(g.web_root), "%s/resources/WebUI", g.exe_dir);
  snprintf(g.worker_path, sizeof(g.worker_path), "%s/resources/oa-worker", g.exe_dir);

  for (int i = 1; i < argc; i++) {
    if ((strcmp(argv[i], "--cwd") == 0 || strcmp(argv[i], "--folder") == 0) && i + 1 < argc) {
      g.cli_cwd = argv[++i];
    } else if (strcmp(argv[i], "--exit-after-ms") == 0 && i + 1 < argc) {
      g.exit_after_ms = atoi(argv[++i]);
    }
  }

  char index_path[OA_PATH_MAX + 32];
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

  worker_shutdown();
  g_object_unref(g.app);
  if (g.recent_cwds) g_ptr_array_unref(g.recent_cwds);
  if (g.pending_lines) g_ptr_array_unref(g.pending_lines);
  if (g.stdout_buf) g_string_free(g.stdout_buf, TRUE);
  if (g.stderr_tail) g_string_free(g.stderr_tail, TRUE);
  return status;
}
