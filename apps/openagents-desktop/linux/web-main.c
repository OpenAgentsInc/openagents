// Firm reason: 6 (GTK 4 window + WebKitGTK 6 web view + openagents:// file serving for the shared @effect/ui Desktop frontend on Linux; GitHub #14167).
// OpenAgents Desktop for Linux, web UI host: the Linux side of DesktopWebWindow.swift and
// DesktopBridgeHost.swift. It serves the pinned static web UI (resources/WebUI, from
// ../web-ui.tar.gz) over openagents://app/..., and answers the page's `oa.desktop.bridge.v1`
// calls (window.webkit.messageHandlers.oaDesktop) with the same desktop core the native Linux
// app uses: the chat store, oa-worker / claudeworker runs and the local Inkling server, through
// host-core.coax and the helpers of main.c / host-main.c, which this file includes whole.
//
// Built as its own program (OpenAgentsWeb) by build.sh --web, so the native app never links GTK.
//
// What this host does not do yet, and says so to the page instead of pretending:
//   - sign-in, sign-out and organization switching (account.action)
//   - downloading, importing, removing or switching local model variants (psionic.action)
//   - a worktree per chat (workspace.setWorktreeMode), archiving a chat
//   - the resident host service: workers are started by this program and end with it
#include <gtk/gtk.h>
#include <webkit/webkit.h>
#include <json-glib/json-glib.h>

#define main oa_native_main
#include "main.c"
#undef main

#define WEB_READ_MAX (256 * 1024)
#define WEB_TREE_MAX 250

typedef struct WebRun {
  char sid[128];
  coax_t_OaCore *core;       // its own worker handle; the chat store is read through g.app.core
  char worker_session[96];
  char folder[OA_PATH];
  char model[160];
  char program[32];
  int running, starting, gen, stop_gen;
  char *phase, *phase_detail;
  char *ask;
  GString *reply, *thought;
  JsonArray *cmds;
  GPtrArray *live;           // the worker's lines of the turn that is running
} WebRun;

typedef struct {
  DesktopApp app;
  GtkApplication *gtk;
  GtkWindow *window;
  WebKitWebView *view;
  char web_root[OA_PATH];
  char folder[OA_PATH];
  GHashTable *runs;          // sid -> WebRun*
  JsonArray *pending;        // events not sent yet
  guint flush_id;
  gint64 event_seq;
  int fullscreen;
  int picking;
  int warming;               // a thread is starting the local server
  int exit_after_ms;         // --exit-after-ms: quit after this long
  // --turn-test TEXT [--turn-test-model ID]: once the page is up, one real message is sent through
  // the page's own bridge call; the program ends 0 when the turn ends with a reply, 1 otherwise.
  const char *test_task, *test_model;
  char test_sid[96];
  int test_started, test_status;
} WebHost;

static WebHost g;

// ---------------------------------------------------------------- JSON to the page

static char *node_text(JsonNode *n) {
  JsonGenerator *gen = json_generator_new();
  json_generator_set_root(gen, n);
  char *s = json_generator_to_data(gen, NULL);
  g_object_unref(gen);
  return s;
}

static void post_node(JsonNode *n) {
  if (!g.view) { json_node_unref(n); return; }
  char *json = node_text(n);
  char *js = g_strconcat("window.__oaDesktopRecv && window.__oaDesktopRecv(", json, ");", NULL);
  webkit_web_view_evaluate_javascript(g.view, js, -1, NULL, NULL, NULL, NULL, NULL);
  g_free(js);
  g_free(json);
  json_node_unref(n);
}

static JsonNode *obj_node(JsonObject *o) {
  JsonNode *n = json_node_new(JSON_NODE_OBJECT);
  json_node_take_object(n, o);
  return n;
}

static void reply_ok(const char *id, JsonNode *result) {
  JsonObject *o = json_object_new();
  json_object_set_int_member(o, "v", 1);
  json_object_set_string_member(o, "id", id);
  json_object_set_boolean_member(o, "ok", TRUE);
  json_object_set_member(o, "result", result);
  post_node(obj_node(o));
}

static void reply_done(const char *id) {
  JsonObject *r = json_object_new();
  json_object_set_boolean_member(r, "ok", TRUE);
  reply_ok(id, obj_node(r));
}

static void reply_err(const char *id, const char *message) {
  JsonObject *e = json_object_new();
  json_object_set_string_member(e, "code", "BRIDGE_ERROR");
  json_object_set_string_member(e, "message", message);
  json_object_set_boolean_member(e, "retryable", FALSE);
  JsonObject *o = json_object_new();
  json_object_set_int_member(o, "v", 1);
  json_object_set_string_member(o, "id", id);
  json_object_set_boolean_member(o, "ok", FALSE);
  json_object_set_object_member(o, "error", e);
  post_node(obj_node(o));
}

static gboolean flush_events(gpointer unused) {
  (void)unused;
  g.flush_id = 0;
  if (!g.pending || json_array_get_length(g.pending) == 0) return G_SOURCE_REMOVE;
  JsonObject *o = json_object_new();
  json_object_set_int_member(o, "v", 1);
  json_object_set_array_member(o, "events", g.pending);
  g.pending = NULL;
  post_node(obj_node(o));
  return G_SOURCE_REMOVE;
}

// An event for the page; sent with the others of the same 16 ms.
static void push_event(const char *topic, JsonObject *payload) {
  if (!g.pending) g.pending = json_array_new();
  JsonObject *e = json_object_new();
  json_object_set_string_member(e, "topic", topic);
  json_object_set_int_member(e, "seq", ++g.event_seq);
  json_object_set_object_member(e, "payload", payload ? payload : json_object_new());
  json_array_add_object_element(g.pending, e);
  if (!g.flush_id) g.flush_id = g_timeout_add(16, flush_events, NULL);
}

static void push_session_updated(const char *sid) {
  JsonObject *p = json_object_new();
  json_object_set_string_member(p, "sessionId", sid);
  push_event("sessions.updated", p);
}

static const char *jstr(JsonObject *o, const char *key, const char *fallback) {
  if (!o || !json_object_has_member(o, key)) return fallback;
  JsonNode *n = json_object_get_member(o, key);
  if (!JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_STRING) return fallback;
  return json_node_get_string(n);
}
static gint64 jint(JsonObject *o, const char *key, gint64 fallback) {
  if (!o || !json_object_has_member(o, key)) return fallback;
  JsonNode *n = json_object_get_member(o, key);
  if (!JSON_NODE_HOLDS_VALUE(n)) return fallback;
  GType t = json_node_get_value_type(n);
  if (t == G_TYPE_INT64) return json_node_get_int(n);
  if (t == G_TYPE_DOUBLE) return (gint64)json_node_get_double(n);
  return fallback;
}
static int jbool(JsonObject *o, const char *key, int fallback) {
  if (!o || !json_object_has_member(o, key)) return fallback;
  JsonNode *n = json_object_get_member(o, key);
  if (!JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_BOOLEAN) return fallback;
  return json_node_get_boolean(n) ? 1 : 0;
}

// ---------------------------------------------------------------- small helpers

static coax_v_t_OaCore main_core(void) { return (coax_v_t_OaCore){g.app.core, 1}; }

static char *run_out(const char *cwd, const char *const *argv, int *status_out) {
  char *out = NULL;
  int status = 1;
  GError *err = NULL;
  if (!g_spawn_sync(cwd, (char **)argv, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, &out, NULL, &status, &err)) {
    if (err) g_error_free(err);
    if (status_out) *status_out = 1;
    return g_strdup("");
  }
  if (status_out) *status_out = status;
  return out ? out : g_strdup("");
}

// The branch a folder is on, "" when it is not a git repository.
static char *git_branch(const char *folder) {
  const char *argv[] = {"git", "-C", folder, "rev-parse", "--abbrev-ref", "HEAD", NULL};
  int st = 1;
  char *out = run_out(NULL, argv, &st);
  if (st != 0) { g_free(out); return g_strdup(""); }
  g_strstrip(out);
  return out;
}

static void clean_title(const char *text, char *out, size_t cap) {
  size_t n = 0;
  while (*text == ' ' || *text == '\n' || *text == '\t') text++;
  for (const char *p = text; *p && *p != '\n' && n + 1 < cap && n < 60; p++) out[n++] = *p;
  // never end inside a UTF-8 sequence
  while (n > 0 && ((unsigned char)out[n - 1] & 0xC0) == 0x80) n--;
  if (n > 0 && ((unsigned char)out[n - 1] & 0x80) && *text) n--;
  out[n] = '\0';
  g_strchomp(out);
}

static double stamp_ms(const char *raw) {
  double v = raw && raw[0] ? g_ascii_strtod(raw, NULL) : 0;
  if (v > 1e14) return v / 1000.0;   // microseconds
  if (v > 1e11) return v;            // milliseconds
  return v * 1000.0;                 // seconds
}

typedef struct { char *id, *title, *folder; int pinned; double created_ms, updated_ms; } ChatRow;

// The chat list, in the store's order. Free with rows_free.
static GPtrArray *chat_rows(void) {
  GPtrArray *rows = g_ptr_array_new();
  int n = (int)oa_core_store_rows(main_core(), vu(g.app.save_buf, OA_SAVE_CAP));
  if (n <= 0) return rows;
  char **lines = g_strsplit(g.app.save_buf, "\n", -1);
  for (int i = 0; lines[i]; i++) {
    char **f = g_strsplit(lines[i], "\t", 6);
    if (g_strv_length(f) == 6 && f[0][0]) {
      ChatRow *r = g_new0(ChatRow, 1);
      r->id = g_strdup(f[0]); r->title = g_strdup(f[1]); r->folder = g_strdup(f[2]);
      r->pinned = f[3][0] == '1';
      r->created_ms = stamp_ms(f[4]); r->updated_ms = stamp_ms(f[5]);
      if (r->created_ms <= 0) r->created_ms = r->updated_ms;
      g_ptr_array_add(rows, r);
    }
    g_strfreev(f);
  }
  g_strfreev(lines);
  return rows;
}
static void rows_free(GPtrArray *rows) {
  for (guint i = 0; i < rows->len; i++) {
    ChatRow *r = rows->pdata[i];
    g_free(r->id); g_free(r->title); g_free(r->folder); g_free(r);
  }
  g_ptr_array_free(rows, TRUE);
}
// A chat's title and folder from the list; 0 when the store has no such chat.
static int chat_meta(const char *sid, char *title, size_t tcap, char *folder, size_t fcap, int *pinned) {
  GPtrArray *rows = chat_rows();
  int found = 0;
  for (guint i = 0; i < rows->len; i++) {
    ChatRow *r = rows->pdata[i];
    if (strcmp(r->id, sid) == 0) {
      if (title) snprintf(title, tcap, "%s", r->title);
      if (folder) snprintf(folder, fcap, "%s", r->folder);
      if (pinned) *pinned = r->pinned;
      found = 1;
      break;
    }
  }
  rows_free(rows);
  return found;
}

static char *chat_text(const char *sid) {
  if (!sid || !sid[0]) return NULL;
  int n = (int)oa_core_store_text(main_core(), cs(sid), vu(g.app.save_buf, OA_SAVE_CAP));
  return n > 0 ? g_strndup(g.app.save_buf, (gsize)n) : NULL;
}

static void chat_keep(const char *sid, const char *title, const char *folder, const char *text) {
  oa_core_store_keep(main_core(), cs(sid), cs(title && title[0] ? title : "New chat"), cs(folder), cs(text), cs(""), cs(""), cs(""));
}

static int running_count(void) {
  int n = 0;
  GHashTableIter it; gpointer k, v;
  g_hash_table_iter_init(&it, g.runs);
  while (g_hash_table_iter_next(&it, &k, &v)) { WebRun *r = v; if (r->running || r->starting) n++; }
  return n;
}

static int local_ready(void) {
  local_refresh_disk(&g.app);
  return g.app.local.hw_verdict == OA_LM_HW_OK && g.app.local.manifest_valid && g.app.local.base_ready;
}

// Settings > Agent as the native Linux app keeps them ("agent-prefs": numbers in the page's order).
static int prefs_read(int *v, int cap) {
  char buf[400] = {0};
  int n = 0;
  if (oa_core_key_read(cs("agent-prefs"), vu(buf, (int)sizeof buf - 1)) <= 0) return 0;
  for (char *p = buf; *p && n < cap; ) {
    char *end = NULL;
    long x = strtol(p, &end, 10);
    if (end == p) break;
    v[n++] = (int)x;
    p = end;
  }
  return n;
}
static void prefs_write(const int *v, int n) {
  char buf[400];
  size_t pos = 0;
  for (int i = 0; i < n && pos + 16 < sizeof buf; i++) pos += (size_t)snprintf(buf + pos, sizeof buf - pos, "%s%d", i ? " " : "", v[i]);
  if (n > 0) (void)oa_core_key_save(cs("agent-prefs"), cs(buf));
}

// ---------------------------------------------------------------- state for the page

static JsonObject *model_obj(const char *id, const char *label, const char *provider, const char *badge, int local) {
  JsonObject *m = json_object_new();
  json_object_set_string_member(m, "id", id);
  json_object_set_string_member(m, "label", label);
  json_object_set_string_member(m, "provider", provider);
  json_object_set_string_member(m, "badge", badge);
  if (local) json_object_set_boolean_member(m, "local", TRUE);
  return m;
}

static int claude_usable(void) {
  char dir[OA_PATH];
  return g.app.claude_worker_bin[0] != '\0' && claude_cli_dir(dir, sizeof dir);
}

static JsonNode *host_state(void) {
  int ready = local_ready();
  const OaLocalVariant *v = &OA_LM_VARIANTS[g.app.local.variant];
  char label[160];
  snprintf(label, sizeof label, "Inkling 2 Mini (%s)", v->label);
  char *base = g_path_get_basename(g.folder);
  char *branch = git_branch(g.folder);
  JsonArray *models = json_array_new();
  json_array_add_object_element(models, model_obj("google/gemini-4-neon", "Gemini 4 Neon", "OpenAgents", "Default", 0));
  json_array_add_object_element(models, model_obj("google/gemini-4-carbon", "Gemini 4 Carbon", "OpenAgents", "Reasoning", 0));
  json_array_add_object_element(models, model_obj("local", label, "Psionic", ready ? "Local" : "Download", 1));
  if (claude_usable()) json_array_add_object_element(models, model_obj("claude-sonnet-4-6", "Claude Code (Sonnet)", "Anthropic Local", "CLI", 0));
  JsonObject *caps = json_object_new();
  json_object_set_boolean_member(caps, "psionicLocalModels", TRUE);
  json_object_set_boolean_member(caps, "localCodingAgents", TRUE);
  json_object_set_boolean_member(caps, "localFilesystem", TRUE);
  json_object_set_boolean_member(caps, "gitWorktreesAndDiff", TRUE);
  json_object_set_boolean_member(caps, "nativeWindowChrome", FALSE);
  json_object_set_boolean_member(caps, "nativeUpdater", FALSE);
  json_object_set_boolean_member(caps, "cloudSync", FALSE);
  JsonObject *o = json_object_new();
  json_object_set_string_member(o, "os", "linux");
  json_object_set_string_member(o, "appVersion", OA_APP_VERSION);
  json_object_set_boolean_member(o, "fullscreen", g.fullscreen);
  json_object_set_string_member(o, "folder", g.folder);
  json_object_set_string_member(o, "folderLabel", base && base[0] ? base : g.folder);
  json_object_set_string_member(o, "gitBranch", branch);
  json_object_set_boolean_member(o, "gitDirty", FALSE);
  json_object_set_boolean_member(o, "worktreeEnabled", FALSE);
  // No sign-in here yet, so a ready local model is the default.
  json_object_set_string_member(o, "defaultModel", ready ? "local" : "google/gemini-4-neon");
  json_object_set_string_member(o, "activeLocalModelId", v->id);
  json_object_set_string_member(o, "activeLocalModelLabel", v->label);
  json_object_set_boolean_member(o, "localModelReady", ready);
  json_object_set_string_member(o, "psionicServerState", g.warming ? "starting" : oa_http_probe_health(g.app.local.port) == 1 ? "ready" : "idle");
  json_object_set_int_member(o, "runningCount", running_count());
  json_object_set_array_member(o, "models", models);
  json_object_set_object_member(o, "capabilities", caps);
  g_free(base); g_free(branch);
  return obj_node(o);
}

static JsonNode *account_status(void) {
  JsonObject *o = json_object_new();
  json_object_set_boolean_member(o, "signedIn", FALSE);
  json_object_set_null_member(o, "email");
  json_object_set_string_member(o, "label", "Local Workspace");
  json_object_set_string_member(o, "orgName", "");
  json_object_set_int_member(o, "paidMsat", 0);
  json_object_set_int_member(o, "promoMicros", 0);
  json_object_set_boolean_member(o, "githubConnected", FALSE);
  json_object_set_null_member(o, "githubLogin");
  return obj_node(o);
}

static JsonNode *conversation_list(void) {
  JsonArray *list = json_array_new();
  GPtrArray *rows = chat_rows();
  for (guint i = 0; i < rows->len; i++) {
    ChatRow *r = rows->pdata[i];
    JsonObject *c = json_object_new();
    json_object_set_string_member(c, "id", r->id);
    json_object_set_string_member(c, "account", "local");
    json_object_set_int_member(c, "revision", 1);
    json_object_set_string_member(c, "title", r->title);
    json_object_set_string_member(c, "sourceDevice", "linux-desktop");
    json_object_set_string_member(c, "workspace", r->folder);
    json_object_set_boolean_member(c, "pinned", r->pinned);
    json_object_set_boolean_member(c, "archived", FALSE);
    json_object_set_int_member(c, "lastEventId", 1);
    json_object_set_int_member(c, "createdAtMs", (gint64)r->created_ms);
    json_object_set_int_member(c, "updatedAtMs", (gint64)r->updated_ms);
    json_array_add_object_element(list, c);
  }
  rows_free(rows);
  JsonObject *o = json_object_new();
  json_object_set_array_member(o, "conversations", list);
  return obj_node(o);
}

static JsonNode *session_payload(const char *sid) {
  char title[512] = {0}, folder[OA_PATH] = {0};
  chat_meta(sid, title, sizeof title, folder, sizeof folder, NULL);
  WebRun *run = g_hash_table_lookup(g.runs, sid);
  char *raw = chat_text(sid);
  JsonObject *o = json_object_new();
  json_object_set_string_member(o, "sessionId", sid);
  json_object_set_string_member(o, "title", title);
  json_object_set_string_member(o, "cwd", run ? run->folder : folder[0] ? folder : g.folder);
  json_object_set_string_member(o, "model", run ? run->model : "google/gemini-4-neon");
  json_object_set_boolean_member(o, "running", run ? run->running : FALSE);
  if (run && run->phase) json_object_set_string_member(o, "phase", run->phase); else json_object_set_null_member(o, "phase");
  if (run && run->phase_detail) json_object_set_string_member(o, "phaseDetail", run->phase_detail); else json_object_set_null_member(o, "phaseDetail");
  if (raw) json_object_set_string_member(o, "rawChatJson", raw); else json_object_set_null_member(o, "rawChatJson");
  JsonArray *live = json_array_new();
  if (run) for (guint i = 0; i < run->live->len; i++) json_array_add_string_element(live, run->live->pdata[i]);
  json_object_set_array_member(o, "liveLines", live);
  g_free(raw);
  return obj_node(o);
}

static JsonNode *psionic_catalog(void) {
  LocalModelCtx *l = &g.app.local;
  int ready = local_ready();
  int health = oa_http_probe_health(l->port);
  JsonArray *variants = json_array_new();
  for (int i = 0; i < OA_LM_NVARIANTS; i++) {
    const OaLocalVariant *v = &OA_LM_VARIANTS[i];
    int active = i == l->variant;
    JsonObject *o = json_object_new();
    json_object_set_string_member(o, "id", v->id);
    json_object_set_string_member(o, "name", "Inkling 2 Mini");
    json_object_set_string_member(o, "shortLabel", v->label);
    json_object_set_string_member(o, "architecture", "Inkling 2 Mini");
    json_object_set_string_member(o, "quantization", v->quant);
    json_object_set_string_member(o, "sourceLabel", v->repo);
    json_object_set_int_member(o, "expectedBytes", v->bytes);
    json_object_set_int_member(o, "minRamGB", 0);
    json_object_set_boolean_member(o, "requiresHFToken", v->gated);
    json_object_set_boolean_member(o, "isCustom", FALSE);
    json_object_set_boolean_member(o, "isLoraOverlay", v->lora);
    json_object_set_boolean_member(o, "isDefault", i == 0);
    json_object_set_boolean_member(o, "hardwareSupported", l->hw_verdict == OA_LM_HW_OK);
    // Only the chosen variant's files are checked here; the others are not reported as installed.
    json_object_set_boolean_member(o, "installed", active && ready);
    json_object_set_boolean_member(o, "selectable", active && ready);
    json_object_set_boolean_member(o, "hasPartial", active && l->partial_bytes > 0);
    json_object_set_int_member(o, "partialBytes", active ? l->partial_bytes : 0);
    json_object_set_int_member(o, "weightsBytes", active ? l->weights_bytes : 0);
    json_array_add_object_element(variants, o);
  }
  char sum[256] = {0};
  local_status_summary(&g.app, sum, sizeof sum);
  JsonObject *o = json_object_new();
  json_object_set_boolean_member(o, "isAppleSilicon", FALSE);
  json_object_set_int_member(o, "physicalMemoryGB", l->hw.system_ram_gb);
  json_object_set_int_member(o, "recommendedContextTokens", OA_LM_CTX);
  json_object_set_int_member(o, "availableDiskBytes", 0);
  json_object_set_int_member(o, "totalCacheDiskUsageBytes", l->weights_bytes + l->partial_bytes);
  json_object_set_string_member(o, "activeVariantId", OA_LM_VARIANTS[l->variant].id);
  json_object_set_string_member(o, "state", l->hw_verdict != OA_LM_HW_OK ? "unsupportedHardware" : ready ? "installed" : "notInstalled");
  json_object_set_int_member(o, "downloadPct", 0);
  json_object_set_int_member(o, "verifyPct", 0);
  json_object_set_int_member(o, "bytesPerSec", 0);
  json_object_set_int_member(o, "etaSeconds", 0);
  json_object_set_string_member(o, "statusSummary", sum);
  json_object_set_string_member(o, "serverState", g.warming ? "starting" : health == 1 ? "ready" : "idle");
  json_object_set_int_member(o, "serverPort", l->port);
  json_object_set_null_member(o, "serverError");
  json_object_set_null_member(o, "lastError");
  json_object_set_array_member(o, "variants", variants);
  return obj_node(o);
}

static JsonNode *agents_state(void) {
  static const char *const SPEC[][3] = {
    {"oa-worker", "OpenAgents Worker", "Compiled Coax agent engine"},
    {"claudeworker", "Claude Code Worker", ""},
    {"gitguard", "GitGuard", "Destructive git command guard"},
    {"psionic-inkling-serve", "Psionic Server", "Local Inkling 2 Mini server"},
  };
  JsonArray *workers = json_array_new();
  for (size_t i = 0; i < sizeof SPEC / sizeof SPEC[0]; i++) {
    char path[OA_PATH + 64];
    snprintf(path, sizeof path, "%s/%s", g.app.exe_dir, SPEC[i][0]);
    int avail = g_file_test(path, G_FILE_TEST_IS_EXECUTABLE);
    const char *detail = SPEC[i][2];
    if (i == 1) { char d[OA_PATH]; detail = claude_cli_dir(d, sizeof d) ? "CLI detected" : "Install claude CLI"; }
    JsonObject *w = json_object_new();
    json_object_set_string_member(w, "name", SPEC[i][0]);
    json_object_set_string_member(w, "label", SPEC[i][1]);
    json_object_set_boolean_member(w, "available", avail);
    json_object_set_string_member(w, "detail", avail ? detail : "Not bundled");
    json_array_add_object_element(workers, w);
  }
  JsonArray *runs = json_array_new();
  GHashTableIter it; gpointer k, vv;
  g_hash_table_iter_init(&it, g.runs);
  while (g_hash_table_iter_next(&it, &k, &vv)) {
    WebRun *r = vv;
    char title[512] = {0}, rid[160];
    chat_meta(r->sid, title, sizeof title, NULL, 0, NULL);
    snprintf(rid, sizeof rid, "local-%s", r->sid);
    JsonObject *o = json_object_new();
    json_object_set_string_member(o, "runId", rid);
    json_object_set_string_member(o, "chatId", r->sid);
    json_object_set_string_member(o, "title", title[0] ? title : "Local Session");
    json_object_set_string_member(o, "program", r->program);
    json_object_set_string_member(o, "folder", r->folder);
    json_object_set_string_member(o, "state", r->running ? "running" : "idle");
    json_object_set_boolean_member(o, "live", r->running || r->starting);
    json_array_add_object_element(runs, o);
  }
  int v[32] = {0};
  int have = prefs_read(v, 32);
  char *branch = git_branch(g.folder);
  JsonObject *o = json_object_new();
  json_object_set_boolean_member(o, "daemonConnected", FALSE);   // workers are started by this program
  json_object_set_string_member(o, "daemonSocketPath", "");
  json_object_set_int_member(o, "runLimit", 8);
  json_object_set_string_member(o, "folder", g.folder);
  json_object_set_string_member(o, "gitBranch", branch);
  json_object_set_boolean_member(o, "worktreeEnabled", FALSE);
  json_object_set_int_member(o, "permissionMode", have > 6 ? v[6] : 0);
  json_object_set_boolean_member(o, "gitGuardEnabled", have > 9 ? v[9] != 0 : TRUE);
  json_object_set_boolean_member(o, "allowLocalHarnesses", have > 20 ? v[20] != 0 : FALSE);
  json_object_set_int_member(o, "effort", have > 4 ? v[4] : 0);
  json_object_set_array_member(o, "workers", workers);
  json_object_set_array_member(o, "runs", runs);
  g_free(branch);
  return obj_node(o);
}

// ---------------------------------------------------------------- runs

static WebRun *run_for(const char *sid, const char *folder) {
  WebRun *r = g_hash_table_lookup(g.runs, sid);
  if (r) return r;
  r = g_new0(WebRun, 1);
  snprintf(r->sid, sizeof r->sid, "%s", sid);
  snprintf(r->folder, sizeof r->folder, "%s", folder);
  char id[96] = {0};
  new_id(id, sizeof id);
  snprintf(r->worker_session, sizeof r->worker_session, "oa-desktop-%.80s", id);
  snprintf(r->model, sizeof r->model, "google/gemini-4-neon");
  r->core = calloc(1, sizeof(coax_t_OaCore));
  if (r->core) oa_core_init((coax_v_t_OaCore){r->core, 1}, cs(""), cs(""));
  r->reply = g_string_new("");
  r->thought = g_string_new("");
  r->cmds = json_array_new();
  r->live = g_ptr_array_new_with_free_func(g_free);
  g_hash_table_insert(g.runs, g_strdup(sid), r);
  return r;
}
static coax_v_t_OaCore run_core(WebRun *r) { return (coax_v_t_OaCore){r->core, 1}; }
static int run_alive(WebRun *r) { return r->core && oa_core_worker_alive(run_core(r)); }

static void run_write(WebRun *r, JsonObject *line) {
  JsonNode *n = obj_node(line);
  char *text = node_text(n);
  char *with_nl = g_strconcat(text, "\n", NULL);
  if (run_alive(r)) oa_core_worker_write(run_core(r), cs(with_nl));
  g_free(with_nl); g_free(text);
  json_node_unref(n);
}

static void run_lines_event(WebRun *r, const char *line) {
  JsonArray *lines = json_array_new();
  json_array_add_string_element(lines, line);
  JsonObject *p = json_object_new();
  json_object_set_string_member(p, "sessionId", r->sid);
  json_object_set_array_member(p, "lines", lines);
  push_event("runs.workerLines", p);
}

static void run_set_phase(WebRun *r, const char *phase, const char *detail) {
  g_free(r->phase); g_free(r->phase_detail);
  r->phase = phase ? g_strdup(phase) : NULL;
  r->phase_detail = detail ? g_strdup(detail) : NULL;
  JsonObject *p = json_object_new();
  json_object_set_string_member(p, "sessionId", r->sid);
  if (phase) json_object_set_string_member(p, "phase", phase); else json_object_set_null_member(p, "phase");
  if (detail) json_object_set_string_member(p, "detail", detail); else json_object_set_null_member(p, "detail");
  push_event("runs.phase", p);
}

static gboolean test_quit(gpointer unused) {
  (void)unused;
  g_application_quit(G_APPLICATION(g.gtk));
  return G_SOURCE_REMOVE;
}
static void test_end(WebRun *r, int ok, const char *what) {
  if (!g.test_task || strcmp(r->sid, g.test_sid) != 0) return;
  fprintf(stderr, "web-turn-test: %s: %.400s\n", ok ? "ok" : "FAIL", what);
  g.test_status = ok ? 0 : 1;
  oa_core_store_remove(main_core(), cs(r->sid));   // the test's chat does not stay in the person's list
  g_timeout_add(300, test_quit, NULL);
}

static void run_fail(WebRun *r, const char *message) {
  test_end(r, 0, message);
  r->running = 0; r->starting = 0;
  g_free(r->phase); g_free(r->phase_detail); r->phase = NULL; r->phase_detail = NULL;
  g_ptr_array_set_size(r->live, 0);
  JsonObject *p = json_object_new();
  json_object_set_string_member(p, "sessionId", r->sid);
  json_object_set_string_member(p, "message", message);
  push_event("runs.failed", p);
  push_event("runs.listChanged", NULL);
}

static int turn_count(const char *sid) {
  char *raw = chat_text(sid);
  int n = 0;
  if (raw) {
    JsonParser *p = json_parser_new();
    if (json_parser_load_from_data(p, raw, -1, NULL)) {
      JsonNode *root = json_parser_get_root(p);
      if (root && JSON_NODE_HOLDS_OBJECT(root)) {
        JsonObject *o = json_node_get_object(root);
        if (json_object_has_member(o, "turns") && JSON_NODE_HOLDS_ARRAY(json_object_get_member(o, "turns")))
          n = (int)json_array_get_length(json_object_get_array_member(o, "turns"));
      }
    }
    g_object_unref(p);
    g_free(raw);
  }
  return n;
}

// The finished turn appended to the chat's kept text, in the shape DesktopBridgeHost.swift writes.
static void run_persist(WebRun *r, const char *reply, const char *ending) {
  JsonObject *doc = NULL;
  char *raw = chat_text(r->sid);
  JsonParser *parser = json_parser_new();
  if (raw && json_parser_load_from_data(parser, raw, -1, NULL)) {
    JsonNode *root = json_parser_get_root(parser);
    if (root && JSON_NODE_HOLDS_OBJECT(root)) doc = json_object_ref(json_node_get_object(root));
  }
  if (!doc) { doc = json_object_new(); json_object_set_int_member(doc, "v", 1); }
  JsonArray *turns = NULL;
  if (json_object_has_member(doc, "turns") && JSON_NODE_HOLDS_ARRAY(json_object_get_member(doc, "turns"))) {
    turns = json_object_get_array_member(doc, "turns");
  } else {
    turns = json_array_new();
    json_object_set_array_member(doc, "turns", turns);
  }
  JsonArray *cmds = json_array_new();
  if (r->thought->len > 0) {
    JsonObject *t = json_object_new();
    json_object_set_string_member(t, "kind", "thought");
    json_object_set_string_member(t, "text", r->thought->str);
    json_array_add_object_element(cmds, t);
  }
  for (guint i = 0; i < json_array_get_length(r->cmds); i++) json_array_add_element(cmds, json_node_copy(json_array_get_element(r->cmds, i)));
  JsonObject *turn = json_object_new();
  json_object_set_string_member(turn, "ask", r->ask ? r->ask : "");
  json_object_set_string_member(turn, "thought", r->thought->str);
  json_object_set_string_member(turn, "reply", reply);
  json_object_set_string_member(turn, "ending", ending);
  json_object_set_string_member(turn, "model", r->model);
  json_object_set_array_member(turn, "cmds", cmds);
  json_array_add_object_element(turns, turn);
  json_object_set_string_member(doc, "model", r->model);
  JsonNode *dn = json_node_new(JSON_NODE_OBJECT);
  json_node_set_object(dn, doc);
  char *text = node_text(dn);
  char title[512] = {0};
  if (!chat_meta(r->sid, title, sizeof title, NULL, 0, NULL) || !title[0]) clean_title(r->ask ? r->ask : "", title, sizeof title);
  chat_keep(r->sid, title, r->folder, text);
  g_free(text);
  json_node_unref(dn);
  json_object_unref(doc);
  g_object_unref(parser);
  g_free(raw);
}

// What a worker line means for the kept chat: text gathered, the title, the turn's end.
static void run_observe(WebRun *r, const char *line) {
  JsonParser *p = json_parser_new();
  if (!json_parser_load_from_data(p, line, -1, NULL)) { g_object_unref(p); return; }
  JsonNode *root = json_parser_get_root(p);
  if (!root || !JSON_NODE_HOLDS_OBJECT(root)) { g_object_unref(p); return; }
  JsonObject *o = json_node_get_object(root);
  const char *kind = jstr(o, "kind", "");
  if (strcmp(kind, "thought") == 0) {
    g_string_append(r->thought, jstr(o, "text", ""));
  } else if (strcmp(kind, "reply") == 0) {
    g_string_append(r->reply, jstr(o, "text", ""));
  } else if (strcmp(kind, "command") == 0) {
    JsonObject *c = json_object_new();
    json_object_set_string_member(c, "kind", "command");
    json_object_set_string_member(c, "command", jstr(o, "command", ""));
    json_object_set_int_member(c, "exit", jint(o, "exit", 0));
    json_object_set_string_member(c, "output", jstr(o, "output", ""));
    json_array_add_object_element(r->cmds, c);
  } else if (strcmp(kind, "view") == 0) {
    JsonObject *c = json_object_new();
    json_object_set_string_member(c, "kind", "view");
    json_object_set_string_member(c, "path", jstr(o, "path", ""));
    json_array_add_object_element(r->cmds, c);
  } else if (strcmp(kind, "meta") == 0) {
    const char *title = jstr(o, "title", "");
    if (title[0]) { oa_core_store_rename(main_core(), cs(r->sid), cs(title)); push_session_updated(r->sid); }
  } else if (strcmp(kind, "ended") == 0) {
    const char *text = jstr(o, "text", "");
    run_persist(r, text[0] ? text : r->reply->str, jstr(o, "ending", "finished"));
    {
      const char *final = text[0] ? text : r->reply->str;
      char *kept = chat_text(r->sid);
      int ok = final[0] != '\0' && strcmp(jstr(o, "ending", "finished"), "finished") == 0 && kept && strstr(kept, "\"reply\"");
      test_end(r, ok, final[0] ? final : "the turn ended with no reply");
      g_free(kept);
    }
    r->running = 0; r->starting = 0;
    g_free(r->phase); g_free(r->phase_detail); r->phase = NULL; r->phase_detail = NULL;
    g_ptr_array_set_size(r->live, 0);
    push_event("runs.listChanged", NULL);
    push_session_updated(r->sid);
  }
  g_object_unref(p);
}

typedef struct {
  char sid[128];
  int gen, gated, local;
  char *task, *model, *effort, *mode, *program;
  JsonArray *attachments;
  char err[512];
  int server_ok;
} Launch;

static void launch_free(Launch *l) {
  g_free(l->task); g_free(l->model); g_free(l->effort); g_free(l->mode); g_free(l->program);
  if (l->attachments) json_array_unref(l->attachments);
  g_free(l);
}

// Starts the run's worker when it has none (or another kind), then sends it the task.
static void launch_worker(Launch *l) {
  WebRun *r = g_hash_table_lookup(g.runs, l->sid);
  if (!r || r->gen != l->gen || !r->running) return;
  if (!r->core) { run_fail(r, "Out of memory."); return; }
  if (run_alive(r) && strcmp(r->program, l->program) != 0) oa_core_worker_stop(run_core(r), 0);
  snprintf(r->program, sizeof r->program, "%s", l->program);
  if (!run_alive(r)) {
    const char *bin = strcmp(l->program, "claudeworker") == 0 ? g.app.claude_worker_bin : g.app.flawed_worker_bin;
    if (!bin[0] || !file_exists(bin)) {
      char msg[OA_PATH + 96];
      snprintf(msg, sizeof msg, "%s is not beside OpenAgentsWeb.", l->program);
      run_fail(r, msg);
      return;
    }
    char extra[8192];
    size_t pos = 0;
    int v[32] = {0};
    int have = prefs_read(v, 32);
    pos += (size_t)snprintf(extra + pos, sizeof extra - pos, "SSH_CONNECTION=1\nOA_AGENT_PERMISSION_MODE=%s\n", l->gated ? "default" : "bypassPermissions");
    pos += (size_t)snprintf(extra + pos, sizeof extra - pos, "OA_AGENT_GIT_GUARD=%d\nOA_ALLOW_LOCAL_HARNESSES=%d\n", have > 9 ? (v[9] ? 1 : 0) : 1, have > 20 && v[20] ? 1 : 0);
    pos += (size_t)snprintf(extra + pos, sizeof extra - pos, "OA_SUBAGENT_GIT_MAX=%s\n", have > 21 && v[21] == 2 ? "none" : have > 21 && v[21] == 1 ? "commit" : "push");
    if (l->local || oa_http_probe_health(g.app.local.port) == 1) {
      pos += (size_t)snprintf(extra + pos, sizeof extra - pos, "PSIONIC_BASE_URL=http://127.0.0.1:%d\nPSIONIC_MODEL=inkling-2-mini\nPSIONIC_CTX=%d\n", g.app.local.port, OA_LM_CTX);
    }
    char key[1024] = {0};
    if (oa_core_key_read(cs("openrouter-key"), vu(key, (int)sizeof key)) > 0 && pos < sizeof extra)
      pos += (size_t)snprintf(extra + pos, sizeof extra - pos, "OPENROUTER_API_KEY=%s\n", key);
    memset(key, 0, sizeof key);
    char claude_dir[OA_PATH] = {0};
    if (strcmp(l->program, "claudeworker") == 0 && claude_cli_dir(claude_dir, sizeof claude_dir) && pos < sizeof extra) {
      const char *path = getenv("PATH");
      pos += (size_t)snprintf(extra + pos, sizeof extra - pos, "PATH=%s:%s\n", claude_dir, path ? path : "");
    }
    char err[512] = {0};
    int started = (int)oa_core_worker_start(run_core(r), cs(bin), cs(r->folder), cs(extra), vu(err, (int)sizeof err));
    memset(extra, 0, sizeof extra);
    if (!started) {
      char msg[640];
      snprintf(msg, sizeof msg, "%s", err[0] ? err : "Could not start the worker.");
      run_fail(r, msg);
      return;
    }
  }
  r->starting = 0;
  JsonObject *t = json_object_new();
  json_object_set_string_member(t, "task", l->task);
  json_object_set_string_member(t, "session", r->worker_session);
  json_object_set_string_member(t, "cwd", r->folder);
  if (l->gated) json_object_set_boolean_member(t, "gated", TRUE);
  if (l->local) json_object_set_boolean_member(t, "local", TRUE);
  else if (l->model[0]) json_object_set_string_member(t, "model", l->model);
  if (l->effort[0]) json_object_set_string_member(t, "effort", l->effort);
  if (l->mode[0]) json_object_set_string_member(t, "mode", l->mode);
  if (l->attachments && json_array_get_length(l->attachments) > 0) json_object_set_array_member(t, "attachments", json_array_ref(l->attachments));
  run_write(r, t);
}

static gboolean local_server_done(gpointer data) {
  Launch *l = data;
  g.warming = 0;
  push_event("psionic.updated", NULL);
  WebRun *r = g_hash_table_lookup(g.runs, l->sid);
  if (r && r->gen == l->gen && r->running) {
    run_set_phase(r, NULL, NULL);
    if (!l->server_ok) run_fail(r, l->err[0] ? l->err : "Could not start the local model server.");
    else launch_worker(l);
  }
  launch_free(l);
  return G_SOURCE_REMOVE;
}
// The local server can take minutes to load its weights: started off the window's thread.
static gpointer local_server_thread(gpointer data) {
  Launch *l = data;
  l->server_ok = local_ensure_server(&g.app, l->err, sizeof l->err);
  g_idle_add(local_server_done, l);
  return NULL;
}

static void start_turn(const char *sid, const char *task, JsonArray *raw_attachments, const char *model, const char *effort, int gated, const char *mode) {
  char *trimmed = g_strstrip(g_strdup(task));
  guint natt = raw_attachments ? json_array_get_length(raw_attachments) : 0;
  JsonArray *wire_att = json_array_new();
  for (guint i = 0; i < natt; i++) {
    JsonNode *n = json_array_get_element(raw_attachments, i);
    if (!JSON_NODE_HOLDS_OBJECT(n)) continue;
    JsonObject *it = json_node_get_object(n);
    char *mime = g_ascii_strdown(jstr(it, "mimeType", jstr(it, "mime_type", "")), -1);
    g_strstrip(mime);
    const char *norm = strcmp(mime, "image/jpg") == 0 ? "image/jpeg" : mime;
    const char *data = jstr(it, "data", "");
    if (data[0] && (strcmp(norm, "image/png") == 0 || strcmp(norm, "image/jpeg") == 0 || strcmp(norm, "image/webp") == 0 || strcmp(norm, "image/gif") == 0)) {
      JsonObject *a = json_object_new();
      json_object_set_string_member(a, "name", jstr(it, "name", "image"));
      json_object_set_string_member(a, "mime_type", norm);
      json_object_set_string_member(a, "data", data);
      json_array_add_object_element(wire_att, a);
    }
    g_free(mime);
  }
  const char *wire_task = trimmed[0] ? task : natt > 1 ? "Analyze the attached images." : "Analyze the attached image.";

  char title[512] = {0}, folder[OA_PATH] = {0};
  int known = chat_meta(sid, title, sizeof title, folder, sizeof folder, NULL);
  if (!folder[0] || !g_file_test(folder, G_FILE_TEST_IS_DIR)) snprintf(folder, sizeof folder, "%s", g.folder);
  WebRun *r = run_for(sid, folder);

  char *lower = g_ascii_strdown(model, -1);
  int local = model[0] == '\0' || strcmp(model, "local") == 0 || g_str_has_prefix(lower, "inkling");
  int use_claude = !local && g_str_has_prefix(lower, "claude");
  g_free(lower);
  snprintf(r->model, sizeof r->model, "%s", local ? OA_LM_VARIANTS[g.app.local.variant].id : model);
  r->running = 1; r->starting = 1; r->gen++;
  g_free(r->ask); r->ask = g_strdup(task);
  g_string_set_size(r->reply, 0); g_string_set_size(r->thought, 0);
  json_array_unref(r->cmds); r->cmds = json_array_new();

  char clean[128] = {0};
  clean_title(task, clean, sizeof clean);
  if (!known) {
    char *init = g_strdup_printf("{\"v\":1,\"model\":\"%s\",\"turns\":[]}", r->model);
    chat_keep(sid, clean, r->folder, init);
    g_free(init);
    push_session_updated(sid);
  } else if ((!title[0] || strcmp(title, "New chat") == 0) && clean[0]) {
    oa_core_store_rename(main_core(), cs(sid), cs(clean));
    push_session_updated(sid);
  }

  // the person's message at once, so the page shows it with no wait
  char tid[96] = {0};
  new_id(tid, sizeof tid);
  JsonObject *tl = json_object_new();
  json_object_set_string_member(tl, "kind", "turn");
  json_object_set_int_member(tl, "turn", turn_count(sid) + 1);
  json_object_set_string_member(tl, "source", "user");
  json_object_set_string_member(tl, "id", tid);
  json_object_set_string_member(tl, "text", trimmed);
  if (natt > 0) json_object_set_array_member(tl, "attachments", json_array_ref(raw_attachments));
  JsonNode *tn = obj_node(tl);
  char *line = node_text(tn);
  json_node_unref(tn);
  g_ptr_array_add(r->live, g_strdup(line));
  run_lines_event(r, line);
  g_free(line);
  push_event("runs.listChanged", NULL);

  Launch *l = g_new0(Launch, 1);
  snprintf(l->sid, sizeof l->sid, "%s", sid);
  l->gen = r->gen; l->gated = gated; l->local = local;
  l->task = g_strdup(wire_task); l->model = g_strdup(model); l->effort = g_strdup(effort); l->mode = g_strdup(mode);
  l->program = g_strdup(use_claude ? "claudeworker" : "oa-worker");
  l->attachments = wire_att;
  g_free(trimmed);

  if (local) {
    if (!local_ready()) {
      run_fail(r, "Inkling 2 Mini is not installed yet. Download it in the OpenAgents app's Settings > Local Models.");
      launch_free(l);
      return;
    }
    if (oa_http_probe_health(g.app.local.port) != 1) {
      run_set_phase(r, "Loading Inkling 2 Mini on Psionic…", "Psionic");
      if (g.warming) {
        // one server start at a time: this turn waits for it the same way
      }
      g.warming = 1;
      push_event("psionic.updated", NULL);
      g_thread_unref(g_thread_new("oa-local-server", local_server_thread, l));
      return;
    }
  }
  launch_worker(l);
  launch_free(l);
}

static gboolean stop_deadline(gpointer data) {
  char *sid_gen = data;   // "gen\tsid"
  int gen = atoi(sid_gen);
  const char *sid = strchr(sid_gen, '\t');
  WebRun *r = sid ? g_hash_table_lookup(g.runs, sid + 1) : NULL;
  if (r && r->stop_gen == gen && r->running) {
    oa_core_worker_stop(run_core(r), 0);
    const char *ended = "{\"kind\":\"ended\",\"ending\":\"stopped\",\"text\":\"\"}";
    run_observe(r, ended);
    run_lines_event(r, ended);
  }
  g_free(sid_gen);
  return G_SOURCE_REMOVE;
}

static void stop_run(const char *sid) {
  WebRun *r = g_hash_table_lookup(g.runs, sid);
  if (!r) return;
  r->stop_gen++;
  r->gen++;   // a server start still under way no longer starts this turn
  if (run_alive(r)) {
    JsonObject *s = json_object_new();
    json_object_set_boolean_member(s, "stop", TRUE);
    run_write(r, s);
    g_timeout_add(2500, stop_deadline, g_strdup_printf("%d\t%s", r->stop_gen, sid));
  } else {
    int was = r->running;
    r->running = 0; r->starting = 0;
    g_free(r->phase); g_free(r->phase_detail); r->phase = NULL; r->phase_detail = NULL;
    if (was) run_lines_event(r, "{\"kind\":\"ended\",\"ending\":\"stopped\",\"text\":\"\"}");
    g_ptr_array_set_size(r->live, 0);
    push_event("runs.listChanged", NULL);
  }
}

// Every run's worker read: its lines to the page, and a worker that went away reported.
static gboolean pump_runs(gpointer unused) {
  (void)unused;
  GHashTableIter it; gpointer k, v;
  g_hash_table_iter_init(&it, g.runs);
  while (g_hash_table_iter_next(&it, &k, &v)) {
    WebRun *r = v;
    if (!r->core || r->starting) continue;
    for (int guard = 0; guard < 64; guard++) {
      int n = (int)oa_core_worker_read(run_core(r), 0, vu(g.app.line_buf, OA_LINE_CAP));
      if (n > 0) {
        g.app.line_buf[n] = '\0';
        while (n > 0 && (g.app.line_buf[n - 1] == '\n' || g.app.line_buf[n - 1] == '\r')) g.app.line_buf[--n] = '\0';
        if (n == 0) continue;
        if (g.test_task) fprintf(stderr, "web-turn-test: line: %.1500s\n", g.app.line_buf);
        g_ptr_array_add(r->live, g_strdup(g.app.line_buf));
        char *copy = g_strdup(g.app.line_buf);
        run_lines_event(r, copy);
        run_observe(r, copy);
        g_free(copy);
      } else {
        if (n < 0 && r->running) run_fail(r, "The worker exited unexpectedly.");
        break;
      }
    }
    if (r->running && !run_alive(r)) run_fail(r, "The worker exited unexpectedly.");
  }
  return G_SOURCE_CONTINUE;
}

// ---------------------------------------------------------------- workspace: tree, file, diff

// rel inside the working folder as a real path, or NULL when it leads outside.
static char *safe_path(const char *rel) {
  while (*rel == '/') rel++;
  char *joined = rel[0] ? g_build_filename(g.folder, rel, NULL) : g_strdup(g.folder);
  char *canon = g_canonicalize_filename(joined, NULL);
  char *root = g_canonicalize_filename(g.folder, NULL);
  size_t rn = strlen(root);
  int inside = strcmp(canon, root) == 0 || (strncmp(canon, root, rn) == 0 && canon[rn] == '/');
  g_free(joined); g_free(root);
  if (!inside) { g_free(canon); return NULL; }
  return canon;
}

typedef struct { char *name; int dir; gint64 size; } TreeEnt;
static gint tree_cmp(gconstpointer a, gconstpointer b) {
  const TreeEnt *x = *(TreeEnt *const *)a, *y = *(TreeEnt *const *)b;
  if (x->dir != y->dir) return y->dir - x->dir;
  return g_ascii_strcasecmp(x->name, y->name);
}

static JsonNode *workspace_tree(const char *rel) {
  static const char *const SKIP[] = {".git", "node_modules", ".DS_Store", ".next", "dist", "build"};
  JsonArray *entries = json_array_new();
  char *dir = safe_path(rel);
  GDir *d = dir ? g_dir_open(dir, 0, NULL) : NULL;
  if (d) {
    GPtrArray *ents = g_ptr_array_new();
    const char *name;
    while ((name = g_dir_read_name(d))) {
      int skip = 0;
      for (size_t i = 0; i < sizeof SKIP / sizeof SKIP[0]; i++) if (strcmp(name, SKIP[i]) == 0) skip = 1;
      if (skip) continue;
      char *full = g_build_filename(dir, name, NULL);
      struct stat st;
      if (stat(full, &st) == 0) {
        TreeEnt *e = g_new0(TreeEnt, 1);
        e->name = g_strdup(name); e->dir = S_ISDIR(st.st_mode); e->size = e->dir ? 0 : (gint64)st.st_size;
        g_ptr_array_add(ents, e);
      }
      g_free(full);
    }
    g_dir_close(d);
    g_ptr_array_sort(ents, tree_cmp);
    for (guint i = 0; i < ents->len; i++) {
      TreeEnt *e = ents->pdata[i];
      if (i < WEB_TREE_MAX) {
        char *path = rel[0] ? g_strconcat(rel, "/", e->name, NULL) : g_strdup(e->name);
        JsonObject *o = json_object_new();
        json_object_set_string_member(o, "name", e->name);
        json_object_set_string_member(o, "path", path);
        json_object_set_string_member(o, "kind", e->dir ? "dir" : "file");
        json_object_set_int_member(o, "size", e->size);
        json_array_add_object_element(entries, o);
        g_free(path);
      }
      g_free(e->name); g_free(e);
    }
    g_ptr_array_free(ents, TRUE);
  }
  g_free(dir);
  JsonObject *o = json_object_new();
  json_object_set_string_member(o, "cwd", g.folder);
  json_object_set_string_member(o, "dir", rel);
  json_object_set_array_member(o, "entries", entries);
  return obj_node(o);
}

static void workspace_file(const char *id, const char *rel) {
  char *path = safe_path(rel);
  if (!path) { reply_err(id, "Path outside workspace"); return; }
  struct stat st;
  FILE *f = stat(path, &st) == 0 && S_ISREG(st.st_mode) ? fopen(path, "rb") : NULL;
  if (!f) { char m[OA_PATH + 32]; snprintf(m, sizeof m, "Could not read %s", rel); reply_err(id, m); g_free(path); return; }
  char *buf = g_malloc(WEB_READ_MAX + 1);
  size_t got = fread(buf, 1, WEB_READ_MAX, f);
  fclose(f);
  buf[got] = '\0';
  char *valid = g_utf8_make_valid(buf, (gssize)got);
  const char *dot = strrchr(rel, '.');
  const char *slash = strrchr(rel, '/');
  char *lang = dot && (!slash || dot > slash) && dot[1] ? g_ascii_strdown(dot + 1, -1) : g_strdup("text");
  JsonObject *o = json_object_new();
  json_object_set_string_member(o, "path", rel);
  json_object_set_string_member(o, "content", valid);
  json_object_set_boolean_member(o, "truncated", (gint64)st.st_size > WEB_READ_MAX);
  json_object_set_int_member(o, "bytes", (gint64)st.st_size);
  json_object_set_string_member(o, "language", lang);
  reply_ok(id, obj_node(o));
  g_free(lang); g_free(valid); g_free(buf); g_free(path);
}

static JsonNode *workspace_diff(void) {
  char *branch = git_branch(g.folder);
  JsonArray *files = json_array_new();
  JsonObject *o = json_object_new();
  json_object_set_string_member(o, "cwd", g.folder);
  if (!branch[0]) {
    json_object_set_boolean_member(o, "isGitRepo", FALSE);
    json_object_set_string_member(o, "branch", "");
    json_object_set_boolean_member(o, "clean", TRUE);
    json_object_set_array_member(o, "files", files);
    json_object_set_string_member(o, "rawDiff", "");
    g_free(branch);
    return obj_node(o);
  }
  const char *st_argv[] = {"git", "status", "--porcelain=v1", NULL};
  const char *df_argv[] = {"git", "diff", "--no-color", NULL};
  char *status = run_out(g.folder, st_argv, NULL);
  char *diff_all = run_out(g.folder, df_argv, NULL);
  if (strlen(diff_all) > WEB_READ_MAX) diff_all[WEB_READ_MAX] = '\0';
  char *diff = g_utf8_make_valid(diff_all, -1);
  // each file's part of the diff, keyed by its path after " b/"
  GHashTable *patches = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
  char **dl = g_strsplit(diff, "\n", -1);
  GString *cur = NULL; char *cur_path = NULL;
  for (int i = 0; dl[i]; i++) {
    if (g_str_has_prefix(dl[i], "diff --git ")) {
      if (cur_path) g_hash_table_insert(patches, cur_path, g_string_free(cur, FALSE));
      else if (cur) g_string_free(cur, TRUE);
      const char *b = strstr(dl[i], " b/");
      cur_path = b ? g_strdup(b + 3) : NULL;
      cur = g_string_new(dl[i]);
    } else if (cur_path) {
      g_string_append_c(cur, '\n');
      g_string_append(cur, dl[i]);
    }
  }
  if (cur_path) g_hash_table_insert(patches, cur_path, g_string_free(cur, FALSE));
  else if (cur) g_string_free(cur, TRUE);
  g_strfreev(dl);
  char **sl = g_strsplit(status, "\n", -1);
  for (int i = 0; sl[i]; i++) {
    if (strlen(sl[i]) < 4) continue;
    char code[3] = {sl[i][0], sl[i][1], 0};
    char *path = g_strstrip(g_strdup(sl[i] + 3));
    const char *patch = g_hash_table_lookup(patches, path);
    int adds = 0, dels = 0;
    if (patch) {
      char **pl = g_strsplit(patch, "\n", -1);
      for (int j = 0; pl[j]; j++) {
        if (pl[j][0] == '+' && !g_str_has_prefix(pl[j], "+++")) adds++;
        else if (pl[j][0] == '-' && !g_str_has_prefix(pl[j], "---")) dels++;
      }
      g_strfreev(pl);
    }
    JsonObject *f = json_object_new();
    json_object_set_string_member(f, "path", path);
    json_object_set_string_member(f, "status", strchr(code, '?') ? "added" : strchr(code, 'D') ? "deleted" : "modified");
    json_object_set_int_member(f, "additions", adds);
    json_object_set_int_member(f, "deletions", dels);
    json_object_set_string_member(f, "patch", patch ? patch : "");
    json_array_add_object_element(files, f);
    g_free(path);
  }
  g_strfreev(sl);
  json_object_set_boolean_member(o, "isGitRepo", TRUE);
  json_object_set_string_member(o, "branch", branch);
  json_object_set_boolean_member(o, "clean", json_array_get_length(files) == 0);
  json_object_set_array_member(o, "files", files);
  json_object_set_string_member(o, "rawDiff", diff);
  g_hash_table_destroy(patches);
  g_free(diff); g_free(diff_all); g_free(status); g_free(branch);
  return obj_node(o);
}

static void web_set_folder(const char *path) {
  char *canon = g_canonicalize_filename(path, NULL);
  snprintf(g.folder, sizeof g.folder, "%s", canon);
  g_free(canon);
  (void)oa_core_key_save(cs("web-folder"), cs(g.folder));
  char *branch = git_branch(g.folder);
  JsonObject *p = json_object_new();
  json_object_set_string_member(p, "folder", g.folder);
  json_object_set_string_member(p, "branch", branch);
  push_event("workspace.folderChanged", p);
  g_free(branch);
}

static void folder_chosen(GObject *src, GAsyncResult *res, gpointer data) {
  char *id = data;
  g.picking = 0;
  GFile *file = gtk_file_dialog_select_folder_finish(GTK_FILE_DIALOG(src), res, NULL);
  JsonObject *o = json_object_new();
  char *path = file ? g_file_get_path(file) : NULL;
  if (path) {
    web_set_folder(path);
    char *branch = git_branch(g.folder);
    json_object_set_boolean_member(o, "cancelled", FALSE);
    json_object_set_string_member(o, "folder", g.folder);
    json_object_set_string_member(o, "branch", branch);
    g_free(branch);
  } else {
    json_object_set_boolean_member(o, "cancelled", TRUE);
  }
  reply_ok(id, obj_node(o));
  g_free(path);
  if (file) g_object_unref(file);
  g_free(id);
}

// ---------------------------------------------------------------- the bridge's calls

static void handle_rpc(const char *id, const char *method, JsonObject *params) {
  if (strcmp(method, "app.logError") == 0) {
    fprintf(stderr, "OpenAgentsWeb: page error: %s (%s:%d)\n", jstr(params, "message", "unknown"), jstr(params, "filename", ""), (int)jint(params, "lineno", 0));
    reply_done(id);
  } else if (strcmp(method, "app.getState") == 0) {
    static int said;
    if (!said) { said = 1; fprintf(stderr, "OpenAgentsWeb: page hydrated (app.getState ok, folder=%s)\n", g.folder); }
    reply_ok(id, host_state());
  } else if (strcmp(method, "window.action") == 0) {
    const char *action = jstr(params, "action", "");
    GdkSurface *surface = gtk_native_get_surface(GTK_NATIVE(g.window));
    if (strcmp(action, "double-click-titlebar") == 0) {
      if (gtk_window_is_maximized(g.window)) gtk_window_unmaximize(g.window); else gtk_window_maximize(g.window);
    } else if (strcmp(action, "check-updates") == 0) {
      oa_open_external("https://openagents.com");
    }
    (void)surface;   // start-drag: the window has its own title bar here
    reply_done(id);
  } else if (strcmp(method, "account.getStatus") == 0) {
    reply_ok(id, account_status());
  } else if (strcmp(method, "account.action") == 0) {
    reply_err(id, "Signing in is not available in the Linux web UI yet. Local models and Claude Code work without it.");
  } else if (strcmp(method, "sessions.list") == 0) {
    reply_ok(id, conversation_list());
  } else if (strcmp(method, "sessions.get") == 0) {
    reply_ok(id, session_payload(jstr(params, "sessionId", "")));
  } else if (strcmp(method, "sessions.create") == 0) {
    char sid[96] = {0};
    new_id(sid, sizeof sid);
    const char *title = jstr(params, "title", "");
    chat_keep(sid, title, g.folder, "{\"v\":1,\"model\":\"google/gemini-4-neon\",\"turns\":[]}");
    push_session_updated(sid);
    JsonObject *o = json_object_new();
    json_object_set_string_member(o, "id", sid);
    json_object_set_string_member(o, "title", title);
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "sessions.updateMeta") == 0) {
    const char *sid = jstr(params, "id", "");
    const char *title = jstr(params, "title", "");
    if (title[0]) oa_core_store_rename(main_core(), cs(sid), cs(title));
    if (json_object_has_member(params, "pinned")) {
      int pinned = 0;
      if (chat_meta(sid, NULL, 0, NULL, 0, &pinned) && pinned != jbool(params, "pinned", pinned)) oa_core_store_toggle_pin(main_core(), cs(sid));
    }
    push_session_updated(sid);
    if (jbool(params, "archived", 0)) reply_err(id, "Archiving a chat is not available in the Linux web UI yet.");
    else reply_done(id);
  } else if (strcmp(method, "runs.startTurn") == 0) {
    const char *sid = jstr(params, "sessionId", "");
    const char *task = jstr(params, "task", "");
    JsonArray *att = json_object_has_member(params, "attachments") && JSON_NODE_HOLDS_ARRAY(json_object_get_member(params, "attachments"))
        ? json_object_get_array_member(params, "attachments") : NULL;
    int gated = jbool(params, "gated", 0);
    char *t = g_strstrip(g_strdup(task));
    int empty = t[0] == '\0' && (!att || json_array_get_length(att) == 0);
    g_free(t);
    if (!sid[0] || empty) { reply_err(id, "Missing sessionId or task"); return; }
    start_turn(sid, task, att, jstr(params, "model", "google/gemini-4-neon"), jstr(params, "effort", "low"), gated, jstr(params, "mode", gated ? "ask" : "auto"));
    reply_done(id);
  } else if (strcmp(method, "runs.steer") == 0) {
    WebRun *r = g_hash_table_lookup(g.runs, jstr(params, "sessionId", ""));
    if (r && run_alive(r)) {
      char sid2[96] = {0};
      new_id(sid2, sizeof sid2);
      gint64 turn = jint(params, "turn", 1);
      JsonObject *s = json_object_new();
      json_object_set_string_member(s, "steer", jstr(params, "steer", ""));
      json_object_set_string_member(s, "id", sid2);
      json_object_set_int_member(s, "turn", turn < 1 ? 1 : turn);
      run_write(r, s);
    }
    reply_done(id);
  } else if (strcmp(method, "runs.stop") == 0) {
    stop_run(jstr(params, "sessionId", ""));
    reply_done(id);
  } else if (strcmp(method, "runs.answerPermit") == 0) {
    WebRun *r = g_hash_table_lookup(g.runs, jstr(params, "sessionId", ""));
    if (r && run_alive(r)) {
      JsonObject *a = json_object_new();
      json_object_set_boolean_member(a, "answer", jbool(params, "answer", 0));
      json_object_set_int_member(a, "ticket", jint(params, "ticket", 0));
      const char *option = jstr(params, "option", ""), *why = jstr(params, "why", "");
      if (option[0]) json_object_set_string_member(a, "option", option);
      if (why[0]) json_object_set_string_member(a, "why", why);
      run_write(r, a);
    }
    reply_done(id);
  } else if (strcmp(method, "runs.stopDaemonRun") == 0) {
    reply_done(id);   // no resident host service runs to stop from here
  } else if (strcmp(method, "psionic.getCatalog") == 0) {
    reply_ok(id, psionic_catalog());
  } else if (strcmp(method, "psionic.selectVariant") == 0) {
    if (strcmp(jstr(params, "variantId", ""), OA_LM_VARIANTS[g.app.local.variant].id) == 0) reply_done(id);
    else reply_err(id, "Changing the local model variant is not available in the Linux web UI yet. Change it in the OpenAgents app's Settings > Local Models.");
  } else if (strcmp(method, "psionic.action") == 0) {
    const char *action = jstr(params, "action", "");
    if (strcmp(action, "stop") == 0) {
      local_server_stop(&g.app);
      push_event("psionic.updated", NULL);
      reply_done(id);
    } else if (strcmp(action, "warmup") == 0) {
      if (!local_ready()) { reply_err(id, "Inkling 2 Mini is not installed yet."); return; }
      if (oa_http_probe_health(g.app.local.port) != 1 && !g.warming) {
        Launch *l = g_new0(Launch, 1);   // no chat: only the server is started
        l->gen = -1;
        g.warming = 1;
        push_event("psionic.updated", NULL);
        g_thread_unref(g_thread_new("oa-local-server", local_server_thread, l));
      }
      reply_done(id);
    } else {
      reply_err(id, "Downloading, importing and removing local models is not available in the Linux web UI yet. Use the OpenAgents app's Settings > Local Models.");
    }
  } else if (strcmp(method, "providers.getAgentsState") == 0) {
    reply_ok(id, agents_state());
  } else if (strcmp(method, "providers.saveSettings") == 0) {
    int v[32] = {0};
    int have = prefs_read(v, 32);
    if (have < 22) have = 22;
    if (json_object_has_member(params, "permissionMode")) v[6] = (int)jint(params, "permissionMode", v[6]);
    if (json_object_has_member(params, "gitGuardEnabled")) v[9] = jbool(params, "gitGuardEnabled", v[9]);
    if (json_object_has_member(params, "allowLocalHarnesses")) v[20] = jbool(params, "allowLocalHarnesses", v[20]);
    if (json_object_has_member(params, "effort")) v[4] = (int)jint(params, "effort", v[4]);
    prefs_write(v, have);
    push_event("runs.listChanged", NULL);
    reply_done(id);
  } else if (strcmp(method, "workspace.pickFolder") == 0) {
    if (g.picking) {
      JsonObject *o = json_object_new();
      json_object_set_boolean_member(o, "cancelled", TRUE);
      reply_ok(id, obj_node(o));
      return;
    }
    g.picking = 1;
    GtkFileDialog *dlg = gtk_file_dialog_new();
    gtk_file_dialog_set_title(dlg, "Choose the working folder for local coding agents");
    GFile *start = g_file_new_for_path(g.folder);
    gtk_file_dialog_set_initial_folder(dlg, start);
    g_object_unref(start);
    gtk_file_dialog_select_folder(dlg, g.window, NULL, folder_chosen, g_strdup(id));
    g_object_unref(dlg);
  } else if (strcmp(method, "workspace.setWorktreeMode") == 0) {
    if (jbool(params, "enabled", 0)) reply_err(id, "A worktree for each chat is not available in the Linux web UI yet.");
    else reply_done(id);
  } else if (strcmp(method, "workspace.tree") == 0) {
    reply_ok(id, workspace_tree(jstr(params, "dir", "")));
  } else if (strcmp(method, "workspace.file") == 0) {
    workspace_file(id, jstr(params, "path", ""));
  } else if (strcmp(method, "workspace.diff") == 0) {
    reply_ok(id, workspace_diff());
  } else if (strcmp(method, "voice.getState") == 0 ||
             strcmp(method, "voice.saveSettings") == 0 ||
             strcmp(method, "voice.stopDictation") == 0 ||
             strcmp(method, "voice.stopDuplex") == 0 ||
             strcmp(method, "voice.stopSpeaking") == 0 ||
             strcmp(method, "voice.feedAssistantStream") == 0) {
    JsonObject *o = json_object_new();
    json_object_set_string_member(o, "state", "off");
    json_object_set_boolean_member(o, "duplexActive", FALSE);
    json_object_set_boolean_member(o, "supported", FALSE);
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "voice.speakText") == 0) {
    const char *text = jstr(params, "text", "");
    if (text && text[0]) {
      const char *argv_spd[] = { "spd-say", text, NULL };
      const char *argv_esp[] = { "espeak-ng", text, NULL };
      if (!g_spawn_async(NULL, (char **)argv_spd, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL)) {
        (void)g_spawn_async(NULL, (char **)argv_esp, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL);
      }
    }
    reply_done(id);
  } else if (strcmp(method, "voice.startDictation") == 0 || strcmp(method, "voice.startDuplex") == 0) {
    reply_err(id, "Native microphone capture on Linux Desktop requires whisper-cli or browser microphone.");
  } else if (strcmp(method, "usage.getSummary") == 0 || strcmp(method, "usage.refresh") == 0) {
    JsonObject *o = json_object_new();
    json_object_set_int_member(o, "updatedAtMs", (gint64)(g_get_real_time() / 1000));
    json_object_set_string_member(o, "source", "desktop");
    json_object_set_int_member(o, "todayTokens", 0);
    json_object_set_int_member(o, "todayInputTokens", 0);
    json_object_set_int_member(o, "todayOutputTokens", 0);
    json_object_set_int_member(o, "todayCachedTokens", 0);
    json_object_set_int_member(o, "todayUsdMicros", 0);
    json_object_set_int_member(o, "monthUsdMicros", 0);
    json_object_set_int_member(o, "usdCreditsMicros", 0);
    json_object_set_int_member(o, "activeRuns", 0);
    json_object_set_int_member(o, "activeSessionContextPct", 0);
    json_object_set_array_member(o, "providers", json_array_new());
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "sessions.introspectList") == 0) {
    JsonObject *o = json_object_new();
    json_object_set_string_member(o, "busMode", "unbounded");
    json_object_set_int_member(o, "updatedAtMs", (gint64)(g_get_real_time() / 1000));
    json_object_set_array_member(o, "sessions", json_array_new());
    json_object_set_array_member(o, "machines", json_array_new());
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "sessions.introspectRead") == 0) {
    const char *sid = jstr(params, "sessionId", "");
    JsonObject *o = json_object_new();
    json_object_set_boolean_member(o, "ok", TRUE);
    json_object_set_string_member(o, "sessionId", sid);
    json_object_set_string_member(o, "output", "");
    json_object_set_string_member(o, "statusLabel", "Linux session");
    json_object_set_boolean_member(o, "running", FALSE);
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "sessions.introspectSend") == 0 ||
             strcmp(method, "sessions.introspectStop") == 0 ||
             strcmp(method, "sessions.introspectSpawn") == 0) {
    const char *sid = jstr(params, "sessionId", "");
    JsonObject *o = json_object_new();
    json_object_set_boolean_member(o, "ok", TRUE);
    json_object_set_string_member(o, "sessionId", sid);
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "vault.getSummary") == 0 ||
             strcmp(method, "vault.upsertEntry") == 0 ||
             strcmp(method, "vault.deleteEntry") == 0) {
    JsonObject *o = json_object_new();
    json_object_set_boolean_member(o, "ok", TRUE);
    json_object_set_boolean_member(o, "fullAutoEnabled", TRUE);
    json_object_set_string_member(o, "vaultPath", "~/.openagents/vault/operator-profile.json");
    json_object_set_int_member(o, "updatedAtMs", (gint64)(g_get_real_time() / 1000));
    json_object_set_array_member(o, "entries", json_array_new());
    reply_ok(id, obj_node(o));
  } else if (strcmp(method, "settings.setFullAuto") == 0) {
    gboolean enabled = params && json_object_has_member(params, "enabled")
                           ? json_object_get_boolean_member(params, "enabled")
                           : TRUE;
    JsonObject *o = json_object_new();
    json_object_set_boolean_member(o, "ok", TRUE);
    json_object_set_boolean_member(o, "fullAutoEnabled", enabled);
    reply_ok(id, obj_node(o));
  } else {
    char m[256];
    snprintf(m, sizeof m, "Unknown DesktopBridge method: %.200s", method);
    reply_err(id, m);
  }
}

static void on_script_message(WebKitUserContentManager *ucm, JSCValue *value, gpointer unused) {
  (void)ucm; (void)unused;
  char *json = jsc_value_to_json(value, 0);
  if (!json) return;
  JsonParser *p = json_parser_new();
  if (json_parser_load_from_data(p, json, -1, NULL)) {
    JsonNode *root = json_parser_get_root(p);
    if (root && JSON_NODE_HOLDS_OBJECT(root)) {
      JsonObject *body = json_node_get_object(root);
      const char *id = jstr(body, "id", NULL), *method = jstr(body, "method", NULL);
      JsonObject *params = json_object_has_member(body, "params") && JSON_NODE_HOLDS_OBJECT(json_object_get_member(body, "params"))
          ? json_object_ref(json_object_get_object_member(body, "params")) : json_object_new();
      if (id && method) handle_rpc(id, method, params);
      json_object_unref(params);
    }
  }
  g_object_unref(p);
  g_free(json);
}

// ---------------------------------------------------------------- the page's files

static const char *mime_for(const char *path) {
  const char *dot = strrchr(path, '.');
  static const char *const MAP[][2] = {
    {".html", "text/html"}, {".htm", "text/html"}, {".js", "application/javascript"}, {".mjs", "application/javascript"},
    {".cjs", "application/javascript"}, {".css", "text/css"}, {".json", "application/json"}, {".svg", "image/svg+xml"},
    {".png", "image/png"}, {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"}, {".webp", "image/webp"},
    {".woff2", "font/woff2"}, {".woff", "font/woff"}, {".wasm", "application/wasm"}, {".txt", "text/plain"}, {".md", "text/plain"},
  };
  if (dot) for (size_t i = 0; i < sizeof MAP / sizeof MAP[0]; i++) if (g_ascii_strcasecmp(dot, MAP[i][0]) == 0) return MAP[i][1];
  return "application/octet-stream";
}

// openagents://app/<path>: a file under resources/WebUI and nothing outside it; index.html for the rest.
static void on_scheme_request(WebKitURISchemeRequest *req, gpointer unused) {
  (void)unused;
  const char *rel = webkit_uri_scheme_request_get_path(req);
  while (rel && *rel == '/') rel++;
  char *root = g_canonicalize_filename(g.web_root, NULL);
  char *want = g_build_filename(root, rel && rel[0] ? rel : "index.html", NULL);
  char *canon = g_canonicalize_filename(want, NULL);
  size_t rn = strlen(root);
  int inside = strncmp(canon, root, rn) == 0 && canon[rn] == '/';
  char *path = inside && g_file_test(canon, G_FILE_TEST_IS_REGULAR) ? g_strdup(canon) : g_build_filename(root, "index.html", NULL);
  char *data = NULL; gsize len = 0;
  if (!g_file_get_contents(path, &data, &len, NULL)) {
    GError *err = g_error_new(G_IO_ERROR, G_IO_ERROR_NOT_FOUND, "Not found");
    webkit_uri_scheme_request_finish_error(req, err);
    g_error_free(err);
  } else {
    GInputStream *stream = g_memory_input_stream_new_from_data(data, (gssize)len, g_free);
    WebKitURISchemeResponse *resp = webkit_uri_scheme_response_new(stream, (gint64)len);
    webkit_uri_scheme_response_set_content_type(resp, mime_for(path));
    SoupMessageHeaders *h = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    soup_message_headers_append(h, "Access-Control-Allow-Origin", "*");
    soup_message_headers_append(h, "Cache-Control", g_str_has_suffix(path, ".html") ? "no-cache" : "public, max-age=3600");
    webkit_uri_scheme_response_set_http_headers(resp, h);
    webkit_uri_scheme_response_set_status(resp, 200, NULL);
    webkit_uri_scheme_request_finish_with_response(req, resp);
    g_object_unref(resp);
    g_object_unref(stream);
  }
  g_free(path); g_free(canon); g_free(want); g_free(root);
}

static gboolean on_decide_policy(WebKitWebView *view, WebKitPolicyDecision *decision, WebKitPolicyDecisionType type, gpointer unused) {
  (void)view; (void)unused;
  if (type != WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION && type != WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION) return FALSE;
  WebKitNavigationAction *na = webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(decision));
  const char *uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(na));
  const char *dev = getenv("OA_WEB_UI_DEV_URL");
  if (uri && (g_str_has_prefix(uri, "openagents:") || g_str_has_prefix(uri, "about:") || (dev && dev[0] && g_str_has_prefix(uri, dev)))) {
    webkit_policy_decision_use(decision);
    return TRUE;
  }
  if (uri && (g_str_has_prefix(uri, "http://") || g_str_has_prefix(uri, "https://") || g_str_has_prefix(uri, "mailto:"))) oa_open_external(uri);
  webkit_policy_decision_ignore(decision);
  return TRUE;
}

static gboolean test_send(gpointer unused) {
  (void)unused;
  new_id(g.test_sid, sizeof g.test_sid);
  JsonObject *params = json_object_new();
  json_object_set_string_member(params, "sessionId", g.test_sid);
  json_object_set_string_member(params, "task", g.test_task);
  json_object_set_string_member(params, "model", g.test_model ? g.test_model : "local");
  json_object_set_string_member(params, "effort", "low");
  json_object_set_boolean_member(params, "gated", FALSE);
  json_object_set_string_member(params, "mode", "auto");
  JsonObject *msg = json_object_new();
  json_object_set_int_member(msg, "v", 1);
  json_object_set_string_member(msg, "id", "turn_test");
  json_object_set_string_member(msg, "method", "runs.startTurn");
  json_object_set_object_member(msg, "params", params);
  JsonNode *n = obj_node(msg);
  char *json = node_text(n);
  char *js = g_strconcat("window.webkit.messageHandlers.oaDesktop.postMessage(", json, ");", NULL);
  webkit_web_view_evaluate_javascript(g.view, js, -1, NULL, NULL, NULL, NULL, NULL);
  fprintf(stderr, "web-turn-test: sent through the page's bridge (session %s)\n", g.test_sid);
  g_free(js); g_free(json); json_node_unref(n);
  return G_SOURCE_REMOVE;
}
static gboolean test_timeout(gpointer unused) {
  (void)unused;
  fprintf(stderr, "web-turn-test: FAIL: the turn did not end in 5 minutes\n");
  g.test_status = 1;
  g_application_quit(G_APPLICATION(g.gtk));
  return G_SOURCE_REMOVE;
}
static void on_load_changed(WebKitWebView *view, WebKitLoadEvent ev, gpointer unused) {
  (void)unused;
  if (ev != WEBKIT_LOAD_FINISHED) return;
  fprintf(stderr, "OpenAgentsWeb: loaded %s\n", webkit_web_view_get_uri(view));
  if (g.test_task && !g.test_started) {
    g.test_started = 1;
    g_timeout_add(2000, test_send, NULL);
    g_timeout_add(300000, test_timeout, NULL);
  }
}
static gboolean on_load_failed(WebKitWebView *view, WebKitLoadEvent ev, const char *uri, GError *err, gpointer unused) {
  (void)view; (void)ev; (void)unused;
  fprintf(stderr, "OpenAgentsWeb: load failed for %s: %s\n", uri ? uri : "", err ? err->message : "");
  return FALSE;
}

static void load_app(void) {
  const char *dev = getenv("OA_WEB_UI_DEV_URL");
  webkit_web_view_load_uri(g.view, dev && dev[0] ? dev : "openagents://app/index.html#/chat");
}
static void on_web_process_gone(WebKitWebView *view, WebKitWebProcessTerminationReason why, gpointer unused) {
  (void)view; (void)unused;
  static gint64 first_ms; static int count;
  gint64 now = g_get_monotonic_time() / 1000;
  if (now - first_ms > 30000) { first_ms = now; count = 0; }
  if (++count > 3) {
    fprintf(stderr, "OpenAgentsWeb: the page's process ended %d times in 30 seconds (reason %d); not loading it again.\n", count, (int)why);
    if (g.test_task) { g.test_status = 1; g_application_quit(G_APPLICATION(g.gtk)); }
    return;
  }
  fprintf(stderr, "OpenAgentsWeb: the page's process ended (reason %d); loading it again. Runs continue.\n", (int)why);
  load_app();
}

static void on_fullscreen(GObject *obj, GParamSpec *spec, gpointer unused) {
  (void)spec; (void)unused;
  g.fullscreen = gtk_window_is_fullscreen(GTK_WINDOW(obj));
  JsonObject *p = json_object_new();
  json_object_set_boolean_member(p, "fullscreen", g.fullscreen);
  push_event("window.fullscreenChanged", p);
}

static gboolean selftest_quit(gpointer unused) {
  (void)unused;
  g_application_quit(G_APPLICATION(g.gtk));
  return G_SOURCE_REMOVE;
}

static void stop_everything(void) {
  GHashTableIter it; gpointer k, v;
  g_hash_table_iter_init(&it, g.runs);
  while (g_hash_table_iter_next(&it, &k, &v)) {
    WebRun *r = v;
    if (r->core && oa_core_worker_alive(run_core(r))) oa_core_worker_stop(run_core(r), 1);
  }
}

static void on_activate(GtkApplication *app, gpointer unused) {
  (void)unused;
  if (g.window) { gtk_window_present(g.window); return; }
  g.window = GTK_WINDOW(gtk_application_window_new(app));
  gtk_window_set_title(g.window, "OpenAgents");
  gtk_window_set_default_size(g.window, 1340, 860);
  g_object_set(gtk_settings_get_default(), "gtk-application-prefer-dark-theme", TRUE, NULL);

  WebKitWebContext *ctx = webkit_web_context_get_default();
  webkit_web_context_register_uri_scheme(ctx, "openagents", on_scheme_request, NULL, NULL);
  WebKitSecurityManager *sec = webkit_web_context_get_security_manager(ctx);
  webkit_security_manager_register_uri_scheme_as_secure(sec, "openagents");
  webkit_security_manager_register_uri_scheme_as_cors_enabled(sec, "openagents");

  WebKitUserContentManager *ucm = webkit_user_content_manager_new();
  char *init = g_strdup_printf(
      "window.__OA_DESKTOP_INIT__ = { os: \"linux\", appVersion: \"%s\", fullscreen: false };\n"
      "if (document.documentElement) { document.documentElement.setAttribute(\"data-desktop-os\", \"linux\"); }\n"
      "window.addEventListener(\"error\", function(ev) { try {\n"
      "  window.webkit.messageHandlers.oaDesktop.postMessage({ v: 1, id: \"log_err\", method: \"app.logError\",\n"
      "    params: { message: String(ev.message || ev.error || \"unknown error\"), filename: String(ev.filename || \"\"), lineno: Number(ev.lineno || 0) } });\n"
      "} catch (_) {} });\n"
      "window.addEventListener(\"unhandledrejection\", function(ev) { try {\n"
      "  window.webkit.messageHandlers.oaDesktop.postMessage({ v: 1, id: \"log_rej\", method: \"app.logError\",\n"
      "    params: { message: \"unhandledrejection: \" + String(ev.reason || \"unknown\") } });\n"
      "} catch (_) {} });\n", OA_APP_VERSION);
  WebKitUserScript *script = webkit_user_script_new(init, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, NULL, NULL);
  webkit_user_content_manager_add_script(ucm, script);
  webkit_user_script_unref(script);
  g_free(init);
  g_signal_connect(ucm, "script-message-received::oaDesktop", G_CALLBACK(on_script_message), NULL);
  webkit_user_content_manager_register_script_message_handler(ucm, "oaDesktop", NULL);

  g.view = WEBKIT_WEB_VIEW(g_object_new(WEBKIT_TYPE_WEB_VIEW, "user-content-manager", ucm, NULL));
  GdkRGBA bg = {0.035f, 0.035f, 0.043f, 1.0f};
  webkit_web_view_set_background_color(g.view, &bg);
  WebKitSettings *settings = webkit_web_view_get_settings(g.view);
  webkit_settings_set_enable_developer_extras(settings, TRUE);
  // The local model fills the graphics card's memory; a page drawn on the processor does not end
  // when the card has none left. OA_WEB_GPU=1 asks for the card.
  if (!getenv("OA_WEB_GPU")) webkit_settings_set_hardware_acceleration_policy(settings, WEBKIT_HARDWARE_ACCELERATION_POLICY_NEVER);
  g_signal_connect(g.view, "decide-policy", G_CALLBACK(on_decide_policy), NULL);
  g_signal_connect(g.view, "load-changed", G_CALLBACK(on_load_changed), NULL);
  g_signal_connect(g.view, "load-failed", G_CALLBACK(on_load_failed), NULL);
  g_signal_connect(g.view, "web-process-terminated", G_CALLBACK(on_web_process_gone), NULL);
  g_signal_connect(g.window, "notify::fullscreened", G_CALLBACK(on_fullscreen), NULL);
  gtk_window_set_child(g.window, GTK_WIDGET(g.view));

  g_timeout_add(15, pump_runs, NULL);
  load_app();
  gtk_window_present(g.window);
  if (g.exit_after_ms > 0) g_timeout_add((guint)g.exit_after_ms, selftest_quit, NULL);
}

int main(int argc, char **argv) {
  memset(&g, 0, sizeof g);
  g.test_status = 1;
  DesktopApp *a = &g.app;
  a->core = calloc(1, sizeof(coax_t_OaCore));
  a->line_buf = malloc(OA_LINE_CAP + 1);
  a->save_buf = malloc(OA_SAVE_CAP);
  if (!a->core || !a->line_buf || !a->save_buf) { fprintf(stderr, "OpenAgentsWeb: out of memory\n"); return 1; }
  oa_exe_dir(argv[0], a->exe_dir, sizeof a->exe_dir);
  snprintf(a->resources, sizeof a->resources, "%s/resources", a->exe_dir);
  if (!file_exists(a->resources)) snprintf(a->resources, sizeof a->resources, "%s", a->exe_dir);
  snprintf(a->flawed_worker_bin, sizeof a->flawed_worker_bin, "%s/%s", a->exe_dir, OA_FLAWED_WORKER);
  snprintf(a->claude_worker_bin, sizeof a->claude_worker_bin, "%s/%s", a->exe_dir, OA_CLAUDE_WORKER);
  if (!file_exists(a->claude_worker_bin)) a->claude_worker_bin[0] = '\0';
  oa_working_dir(g.folder, sizeof g.folder);
  int folder_given = 0;
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--resources") == 0 && i + 1 < argc) snprintf(a->resources, sizeof a->resources, "%s", argv[++i]);
    else if ((strcmp(argv[i], "--cwd") == 0 || strcmp(argv[i], "--folder") == 0) && i + 1 < argc) { snprintf(g.folder, sizeof g.folder, "%s", argv[++i]); folder_given = 1; }
    else if (strcmp(argv[i], "--exit-after-ms") == 0 && i + 1 < argc) g.exit_after_ms = atoi(argv[++i]);
    else if (strcmp(argv[i], "--turn-test") == 0 && i + 1 < argc) g.test_task = argv[++i];
    else if (strcmp(argv[i], "--turn-test-model") == 0 && i + 1 < argc) g.test_model = argv[++i];
  }
  snprintf(g.web_root, sizeof g.web_root, "%s/WebUI", a->resources);
  const char *dev = getenv("OA_WEB_UI_DEV_URL");
  char index[OA_PATH + 32];
  snprintf(index, sizeof index, "%s/index.html", g.web_root);
  if (!(dev && dev[0]) && !file_exists(index)) {
    fprintf(stderr, "OpenAgentsWeb: the web UI is not at %s (build with linux/build.sh --web)\n", g.web_root);
    return 1;
  }
  if (!oa_core_init(main_core(), cs(""), cs(""))) { fprintf(stderr, "OpenAgentsWeb: the chat store did not open\n"); return 1; }
  if (!folder_given) {
    char saved[OA_PATH] = {0};
    if (oa_core_key_read(cs("web-folder"), vu(saved, (int)sizeof saved - 1)) > 0 && g_file_test(saved, G_FILE_TEST_IS_DIR)) snprintf(g.folder, sizeof g.folder, "%s", saved);
  }
  char *canon = g_canonicalize_filename(g.folder, NULL);
  snprintf(g.folder, sizeof g.folder, "%s", canon);
  g_free(canon);
  // --remove-chat ID: takes one chat out of the store and ends (for a chat a stopped test left behind).
  for (int i = 1; i + 1 < argc; i++) {
    if (strcmp(argv[i], "--remove-chat") == 0) {
      int gone = (int)oa_core_store_remove(main_core(), cs(argv[i + 1]));
      printf("%s: %s\n", argv[i + 1], gone ? "removed" : "not in the store");
      if (i + 2 >= argc || strcmp(argv[i + 2], "--remove-chat") != 0) return 0;
      i++;
    }
  }
  local_init(a);
  g.runs = g_hash_table_new(g_str_hash, g_str_equal);

  // Drawn on the processor unless asked otherwise: see the web view's acceleration policy.
  if (!getenv("OA_WEB_GPU")) { g_setenv("GSK_RENDERER", "cairo", FALSE); g_setenv("WEBKIT_DISABLE_DMABUF_RENDERER", "1", FALSE); }
  g.gtk = gtk_application_new("com.openagents.desktop.web", G_APPLICATION_NON_UNIQUE);
  g_signal_connect(g.gtk, "activate", G_CALLBACK(on_activate), NULL);
  char *gargv[] = {argv[0], NULL};
  int status = g_application_run(G_APPLICATION(g.gtk), 1, gargv);
  stop_everything();
  g_object_unref(g.gtk);
  return g.test_task ? g.test_status : status;
}
