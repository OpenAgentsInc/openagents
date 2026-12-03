// The openagents.com API service (api.c): what its route files share.
#pragma once
#include <libpq-fe.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#if defined(__APPLE__)
static inline void explicit_bzero(void *p, size_t n) {
  volatile unsigned char *v = (volatile unsigned char *)p;
  while (n--) *v++ = 0;
}
#endif

typedef struct {
  int fd;
  char method[8];
  char target[2048];   // the path and query as sent
  char path[2048];     // without the query
  const char *query;   // after '?', or ""
  const char *head;    // the request line and headers ("\r\n" separated)
  const char *body;    // Content-Length bytes (not terminated)
  size_t body_len;
} request;

double api_now_ms(void);
void api_log(const char *fmt, ...);
void api_respond(int fd, int status, const char *type, const char *extra_headers, const void *body, size_t n);
void api_respond_immutable(int fd, const char *type, const void *body, size_t n);   // a 200 named by its bytes' hash: cached for good, no cookie
void api_json(int fd, int status, const char *json);
void api_route_at(const char *name);   // a route function called by another names itself (the checks' X-OA-Route header, api.c)
void api_mark_status(int status);      // record HTTP status for routes that hand off the socket (e.g. SSE streaming plane)
// A refusal, {"error":"WORDS"}: the one writer is error-wire.coax (api-wire.coax's ErrorReply; Protocol,
// #13250). No route file spells the body itself. api_error_with adds headers; api_error_text writes
// the body to out (NUL-ended) for a reply sent another way and returns its length. Words that do
// not fit are cut. The num and word forms add one member the route's own message names.
void api_error(int fd, int status, const char *words);
void api_error_with(int fd, int status, const char *extra_headers, const char *words);
size_t api_error_text(char *out, size_t cap, const char *words);
size_t api_error_spaced_text(char *out, size_t cap, const char *words);   // {"error": "WORDS"}, as Postgres writes it
void api_error_num(int fd, int status, const char *words, const char *key, long long num);
void api_error_word(int fd, int status, const char *words, const char *key, const char *word);
size_t api_error_num_text(char *out, size_t cap, const char *words, const char *key, long long num);   // 0: it did not fit
// Two small answers the same unit writes: {"KEY":N} and {"KEY":"WORD","KEY2":"WORD2"}. 0: it did not fit.
size_t api_num_text(char *out, size_t cap, const char *key, long long num);
size_t api_word_text(char *out, size_t cap, const char *key, const char *word);   // {"KEY":"WORD"}; key "" writes {}
size_t api_words2_text(char *out, size_t cap, const char *key, const char *word, const char *key2, const char *word2);
PGconn *api_db(void);
PGconn *api_db_new(void);   // a connection of its own (a child process's)
// auth.c: one hit on a per-minute limit, counted in Postgres so every worker and instance shares it (#13300).
bool api_limit(PGconn *db, const char *name, const char *who, int per_minute, long long *left_ms);
// A header's value (first one), or NULL with out "".
const char *api_header(const request *q, const char *name, char *out, size_t cap);
// A query parameter, percent-decoded, or NULL with out "".
const char *api_query(const request *q, const char *name, char *out, size_t cap);

// Route files: true when they answered.
bool analytics_route(const request *q);   // analytics.c
void analytics_team_init(PGconn *db);     // the team (OA_TEAM, OA_ADMIN_PUBKEYS) into analytics.team, and its backfill
#define TEAM_COOKIE "Set-Cookie: oa_team=1; Path=/; Max-Age=63072000; HttpOnly; Secure; SameSite=Lax\r\n"   // this browser is the team's
void admin_init(void);                    // admin.c
bool admin_route(const request *q);
bool admin_is(const char *pubkey);        // a site admin: a root (OA_ADMIN_PUBKEYS) or a database admin (0100)
bool admin_is_root(const char *pubkey);   // a pubkey in OA_ADMIN_PUBKEYS (admins.conf)
void admin_roots(char *out, size_t cap);  // the roots as a Postgres text array literal
int admin_who(const request *q, PGconn *db, char who[65]);   // 0 an admin (cookie or NIP-98), else 401/403
bool chat_route(const request *q);        // chat.c
bool projects_route(const request *q);
typedef struct {char *instructions,*reference,*snapshot;char snapshot_id[37];long long revision;} project_context;
bool api_object_id(char out[37],const char *prefix);
int projects_context(PGconn *db,const char *account,const char *id,const char *conversation,const char *operation,long long revision,long long now,project_context *out);
void projects_context_free(project_context *context);
bool account_chat_turn_route(const request *q);
bool gamebuilder_agents_route(const request *q);   // gamebuilder-agents.c (in account-chat-turns.c): a GameBuilder build agent as a durable turn
int chat_runner_who(const request *q,PGconn *db,char pubkey[65]);
bool chat_wake(void);
bool account_chat_route(const request *q); // account-owned mobile chat
bool account_thread_id(char out[25]); // platform entropy for the shared saved-chat identity
bool environment_route(const request *q); // account-owned computer connections
bool integrations_route(const request *q); // WorkOS Pipes GitHub integration (integrations.c)
bool cloud_tools_route(const request *q); // Tier 1 Instant Cloud Tools (cloud-tools.c)
bool account_chat_library_route(const request *q);
bool chat_history_route(const request *q); // read-only account history
void chat_key(const request *q, const char *pubkey, bool member);   // KEY for a signed-in admin, or a project member (private.c)
bool player_route(const request *q);      // player.c
bool rooms_route(const request *q, PGconn *db, const char *rest);   // rooms.c: the Everglade instance directory (#12717)
// A realm's role facts for the asker, for realm-role.coax rr_role (worlds.c, scripts.c): five columns, made,
// owns, hand, owner and member, from plain SQL over FROM ... API_REALM_ROLE_FROM(S, K), S the slug and K the
// player's key as SQL. verse.edit_role states the same rule for the database's own functions (COAX.md).
#define API_REALM_ROLE_FACTS(S, K) "verse.edit_made(" S "), verse.builder_owns(" K ", " S "), h.slug IS NOT NULL, " \
  "coalesce(p.account = h.owner_account, false), coalesce(p.account = ANY (h.admins), false)"
#define API_REALM_ROLE_FROM(S, K) "verse.edit_hand(" S ") h CROSS JOIN verse.builder_player(" K ") p"
#define ROOM_SEATS 16   // an Everglade room's seats: the pages' WIRE_SEATS (everglade-wire.coax), the room's EG_SEATS and RELAY_SEATS
void rooms_print_limits(FILE *out);       // api --limits: the rooms' section of /docs/limits (rooms.c)
bool rooms_pick(PGconn *db, const char *realm, const char *asked, const char *pid, const char *via, const char *build, char *code, size_t cap, int *shard, bool *full);
int rooms_invite(PGconn *db, const char *room, const char *pid, long long *until);
int room_write_signed(const request *q, const char *purpose, const char *body, size_t n);   // rooms.c: a room's signed write
bool flags_route(const request *q);       // rooms.c: the flags an admin sets with no deploy (#13299)
size_t flags_lines(PGconn *db, char *out, size_t cap, size_t n, bool whole);   // the live flags as the control answer's lines
bool flags_maintenance(PGconn *db, char *why, size_t cap, long long *until_ms);   // maintenance on: its words and its end
bool rooms_endpoint(PGconn *db, int shard, char *out, size_t cap);   // rooms.c: a live VM shard's wss:// endpoint (#13179)
bool npc_route(const request *q);         // npc.c
void npc_print_limits(FILE *out);         // api --limits: the character chat's section of /docs/limits (npc.c)
bool piece_route(const request *q);       // npc.c: the Sandbox's set pieces
bool voice_edit_route(const request *q);  // npc.c: an admin's spoken edit to a realm (eg-voice-edit)
bool private_route(const request *q);     // private.c
bool room_route(const request *q);        // room.c
bool seats_route(const request *q);       // seats.c: seats in running realms (seat-policy.coax)
void seats_sweep(PGconn *db);             // seats.c: closes the seats seat-policy.coax says are idle
bool drops_route(const request *q);       // drops.c
bool drops_token(char *out, size_t cap);   // the bucket's part, shared with villa.c
bool drops_open_upload(const char *object, const char *type, const char *bytes, const char *from, char *out, size_t cap);
void drops_inspect(const char *object, long long *size, char **head_hex);
void drops_delete_object(const char *object);
unsigned char *drops_fetch(const char *object, size_t cap, size_t *n);   // an object's bytes, malloc'd; NULL: none, or over cap
bool villa_route(const request *q);       // villa.c
bool metaverse_packs_route(const request *q); // verse_packs.c: private human packs, a key a session
bool realms_route(const request *q);      // realms.c: build your own realm
bool makers_route(const request *q);      // makers.c: a realm's maker and their claim
bool upgrades_route(const request *q);    // makers.c: listed fairy upgrades, paid straight to their maker
void makers_init(void);                   // checks makers.c's numbers against coax-libs/pay/makerpay-policy.coax
void makers_print_limits(FILE *out);      // api --limits: the tips and upgrades section of /docs/limits
long mesh_post_json(const char *url, const char *body, size_t n, const char *header, long timeout_ms, char **data, size_t *count);   // mesh.c: one JSON POST; 0: no response
bool router_route(const request *q);       // router.c: which computer and agent take a task (docs/router/README.md)
bool mesh_route(const request *q);         // mesh.c: authenticated native SystemOne mesh
bool anime_route(const request *q);        // anime.c: typed Anime Lab directions
bool worldbuilder_route(const request *q); // worldbuilder.c: /create-world's chat, the day's $50 cap and anti-flood
bool world_files_project_route(const request *q);   // worlds.c: /api/projects/SLUG/files, a project's attachments (#13468)
int world_files_turn(const request *q, PGconn *db, char **out, char *words, size_t cap);   // worlds.c: a world turn's opened attachments joined to its request (#13468)
// worlds.c for scripts.c: the world's refusal ({"error":WORDS}); whether world `id` is one this build serves, and
// (tables not NULL) its three lanes' content tables as text, malloc'd: dev, live, the one before the last pin
// change; NULL for a lane that holds no revision. lock: its row is held to the transaction's end.
void world_refuse(int fd, int status, const char *words);
bool world_scripts_world(PGconn *db, const char *id, bool lock, char *tables[3]);
bool world_scripts_asker(const request *q, PGconn *db, const char *id, bool *shown, char role[16]);   // worlds.c: who asks about its scripts (#13496)
bool world_realm_accept(const request *q, PGconn *db, const char *slug, const char *pid);   // worlds.c: the owner's yes to a proposal, as a world edit (#13515)
// scripts.c: a world's realm scripts (script-policy.coax, #13467)
bool scripts_route(const request *q, PGconn *db, const char *id, const char *tail);   // /api/worlds/<id>/scripts...
bool scripts_admin_route(const request *q);                                           // /api/admin/scripts/...: reports and the switch
bool scripts_edit_ok(PGconn *db, const char *id, const char *was, const char *now, char *why, size_t cap);
bool scripts_publish_ok(const request *q, PGconn *db, const char *id, const char *dev, const char *live);
bool worlds_route(const request *q);       // worlds.c: a world's document by ID, its edits, its dev and live revisions and its imported assets (world-policy.coax)
bool site_identity(const request *q, PGconn *db, char who[65], bool *signed_req, bool *payload, bool *unseen);
bool inference_route(const request *q);   // inference.c: POST /api/v1/inference, our models for the Mac app
bool inference_auth_caller(const request *q, char who[65], bool *free_key);   // inference.c: NIP-98 or account session auth
void inference_rate_refresh(PGconn *db);   // inference.c: refresh BTC/USD rate from Spark wallet when stale
bool exa_route(const request *q);         // exa.c: POST /api/v1/search, /api/v1/fetch, /api/v1/mcp/exa (#14114, #14115)
bool referral_route(const request *q);    // referral.c: /api/v1/referral*, promo credit & kickbacks
void referral_promo_balance(PGconn *db, const char *account_or_key, long long *micros_out, char expires_iso[40]);
bool referral_promo_can_admit(PGconn *db, const char *who, const char *req_body);
void referral_settle_inference(PGconn *db, const char *who, const char *model, int http_status,
                               long long call_id, long long cost_micros, bool free_key);
bool referral_on_topup_settled_tx(PGconn *db, const char *payment_hash, const char *pubkey_or_acct, long long msat);
void referral_on_github_connected(PGconn *db, const char *account_id);
bool referral_on_github_linked(PGconn *db, const char *account_id, const char *gh_id, const char *gh_login,
                               const char *gh_avatar, const char *gh_created_at, int repos, int followers,
                               int orgs, long long *newly_granted_out, bool *already_claimed_out);
void referral_maybe_redeem_cookie(const request *q, PGconn *db, const char *account_id);
void convex_projection_push_balance(PGconn *db, const char *account_or_key);   // convex-projection.c: post-commit <1s balance push to Convex
void convex_projection_push_referral(PGconn *db, const char *account_or_key);  // convex-projection.c: post-commit <1s referral stats push to Convex
void inference_upstream_init(void);        // inference.c: what the model calls remember about Vertex's two endpoints, shared by the workers
bool inference_ask(const request *q, const char *pubkey, bool free_key);   // inference.c: the same ask for a caller another route named (chat.c)
typedef struct {
 bool (*bytes)(void *context,int status,const char *data,size_t size);
 bool (*keep)(void *context);
 void (*end)(void *context,int status,bool clean,double taken_ms);
} inference_observer;
bool inference_ask_observed(const request *q,const char *pubkey,bool free_key,const inference_observer *observer,void *context);
// Our Spark wallet (inference.c, OA_SPARK_URL): POST path with json (GET with none); its status (0 unreached), its body into *out.
long api_spark(const char *path, const char *json, long timeout_s, char **out);
// An identity token for a sibling Cloud Run service whose URL is aud (inference.c), or the token in the
// environment variable given_env when it is set (tests).
bool api_id_token(const char *aud, const char *given_env, char *out, size_t cap);
// The same with url's origin (scheme and host) as the audience.
bool api_id_token_for_url(const char *url, const char *given_env, char *out, size_t cap);
// The model (npc.c): its generateContent answer into *body (malloc'd, or NULL), the HTTP status (0 unreached).
long npc_ask_model(const char *url_env, const char *model, const char *request, char **body);
long npc_ask_model_twice(const char *url_env, const char *model, const char *request, long timeout_ms, char **body);
long npc_ask_model_twice_n(const char *url_env, const char *model, const char *request, long timeout_ms, char **body, size_t *body_n);
// A page, list or file written into the site's bucket (drops.c, OA_SITE_BUCKET), no-cache.
bool drops_site_write(const char *name, const char *type, const char *data);
bool drops_site_delete(const char *name);   // gone already counts as done
char *drops_site_read(const char *name);   // a text object from the site's bucket, malloc'd, or NULL
bool drops_site_write_bytes(const char *name, const char *type, const unsigned char *data, size_t n);
void realms_refresh_pages(void);   // realms.c: on start, made realms' pages written with an older template
bool jobs_route(const request *q);        // jobs.c: POST /api/jobs/<job>, Cloud Scheduler (OIDC) or an admin
char *service_watch(PGconn *db, const char *day);   // service.c: the minute's alerts (service-policy.coax, #13297)
bool service_route(const request *q);     // service.c: GET /api/playtest/service-health
bool crash_keep(PGconn *db, const char *body, size_t n, bool automated, char bucket[33]);   // service.c: one crash report kept by bucket (#13298)
bool email_route(const request *q);       // email.c: POST /api/admin/email, through Resend
// Mail through Resend (email.c): 0 sent, 1 sent before under the same key, else an HTTP status with err.
int email_send(PGconn *db, const char *message, char id[128], char *err, size_t errcap);
// A security notice as a push to one device (push.c, #13233). service: apns, apns_sandbox or fcm;
// platform: ios, mac or android. The service's HTTP status, 0 unreached, -1 not set up here.
int push_send(const char *service, const char *platform, const char *token, const char *title, const char *body, const char *what, long long notice);
// This service's own Google token, from the metadata server (inference.c).
bool inference_google_token(char *out, size_t cap);
bool access_route(const request *q);      // access.c: realm invites, the waitlist, auth v2 (flags off by default)
// realms.c, before a realm is planned or made: true when access.c answered 403 invite only (realm_invites on).
// signer: a NIP-98 caller's pubkey (access_signed), or NULL.
bool access_refused(const request *q, PGconn *db, const char *key, const char *signer);
// A NIP-98 caller (access.c, caller-policy.coax): 0 not signed; 1 good, its pubkey in pk; -1 refused and answered 401.
int access_signed(const request *q, PGconn *db, char pk[65]);
// The player key a signer's account acts with on realm routes (auth.caller_key): false on a database error.
bool access_caller_key(PGconn *db, const char *pk, char key[160]);

// Our own authentication (auth.c, docs/auth/): the gate every request passes, and who is asking.
// The rule and verdict numbers are auth-policy.coax's (AP_*), checked against it at start.
enum { AP_PUBLIC = 0, AP_GUEST = 1, AP_ACCOUNT = 2, AP_HUMAN = 3, AP_L2 = 4, AP_L2_FRESH = 5, AP_SCOPE = 6, AP_ADMIN = 7, AP_RECOVER = 8, AP_ADMIN_FRESH = 9 };
enum { AP_NOBODY = 0, AP_KIND_GUEST = 1, AP_PERSON = 2, AP_AGENT = 3, AP_SERVICE = 4 };
enum { AP_OK = 0, AP_LOG_IN = 1, AP_HUMAN_ONLY = 2, AP_STEP_UP = 3, AP_NOT_ADMIN = 4, AP_NO_SCOPE = 5, AP_BAD_RULE = 6, AP_TWO_CREDENTIALS = 7, AP_LIMITED = 8 };
enum { AP_SESSION_GOOD = 0, AP_SESSION_ROTATE = 1, AP_SESSION_ENDED = 2 };
enum { AP_SITE_NONE = 0, AP_SITE_OURS = 1, AP_SITE_LISTED = 2, AP_SITE_OTHER = 3 };   // the site a write's Origin names (ap_site)
enum { AUTH_NONE = 0, AUTH_NOSTR = 1, AUTH_BEARER = 2, AUTH_COOKIE = 3 };
typedef struct {
  int kind;               // AP_NOBODY .. AP_SERVICE
  int credential;         // AUTH_*
  int level;              // 1 or 2 (0 nobody)
  long long l2_age_ms;    // since the session last proved L2, or -1
  bool admin, team, payload;
  bool limited;           // email alone on an account with a stronger way in: reads and plays only (#13212)
  int strong;             // the account's stronger ways in: keys, passkeys, devices, an unspent recovery code
  int frozen;             // 0, 1 frozen by a freeze, 2 waiting to be deleted (auth-life-policy.coax AL_WHY_*, #13214)
  long long l1_age_ms;    // since this session's email login, or -1 (an email-only account's fresh proof)
  int refused;            // the credential's refusal (400 two, 401 bad), when auth_principal_of gave NULL
  char account[40];       // acct_..., or "" (a key no account holds, a guest, nobody)
  char verse_account[160];   // the game account it plays as (n-<pk>, g-..., e-...)
  char session[32];       // ses_..., or ""
  char pubkey[65];        // the signer, or the session's Nostr key, or ""
  char event_id[65];      // a NIP-98 event's id
  char player[160];       // X-Verse-Player
  char via[16];           // nostr, email, phone, key (an agent's oa_key_), ...
  // An agent's grant (agents.c), filled by agents_admit: what agent-policy.coax decides on.
  char grant[40], owner[40], key_id[16];
  long long scopes, per_day, per_payment;
} auth_principal;
void auth_init(void);                     // checks the AP_* numbers against auth-policy.coax
void auth_reset(void);                    // start of each request
bool auth_gate(const request *q);         // true when it answered a refusal (no rule: 404)
const auth_principal *auth_principal_of(const request *q);   // NULL: the credential was refused
const char *auth_extra_headers(void);     // a rotated or cleared session cookie, for this answer
bool auth_api_route(const request *q);    // /api/auth/{me,limits,email/*,nostr*,phone/*,refresh,logout*,sessions*,freeze}
void auth_print_rules(FILE *out);         // api --rules
void auth_print_routes_json(FILE *out);   // api --routes-json
void auth_print_openapi(FILE *out);       // api --openapi
bool auth_openapi_route(const request *q); // GET /api/openapi.json
void auth_print_limits(FILE *out);        // api --limits
const char *auth_rule_of(const char *method, const char *path);   // api --rule METHOD PATH
bool auth_login_key_redirect(const request *q, PGconn *db, const char *pk, const char *location);
bool auth_freeze_link(PGconn *db, const char *acct, char token[65]);
// For agents.c: auth.c's answers, audit rows, tokens, addresses and limits.
void auth_answer(const request *q, int status, const char *headers, const char *json, const char *lines);
void auth_refuse(const request *q, int status, const char *words);
void auth_audit(PGconn *db, const char *acct, const char *actor, const char *action, const char *result, const char *detail);
bool auth_new_key(char id[9], char *out, size_t cap, char digest[65]);   // a new oa_key_, its id and digest
void auth_visitor(const request *q, char ip[128]);
bool auth_limited(const request *q, PGconn *db);             // true when it refused (agent_ask)
bool auth_same_site(const request *q);
bool auth_first_party(const request *q);   // auth.c: no Origin, ours, or a listed first-party site (OA_API_SITE_ORIGINS)
bool auth_listed_site(const request *q);  // auth.c: the Origin is a listed first-party site (ap_site AP_SITE_LISTED), never ours or none
const char *auth_origin(void);
bool auth_account_has_github(PGconn *db, const char *account, char *login_out, size_t login_cap);
bool auth_mint_sandbox_token(PGconn *db, const char *account, char token_out[160], char sid_out[40]);
void auth_revoke_sandbox_token(PGconn *db, const char *sid);

// Agents, their grants and keys, and `openagents login` (agents.c, agent-policy.coax, #13211).
bool agents_init(void);                                      // its numbers against agent-policy.coax
bool agents_key(PGconn *db, const char *digest, auth_principal *p);   // an oa_key_'s agent, or false
int agents_admit(const request *q, PGconn *db, auth_principal *p, char words[200]);   // 0, or the refusal's status
bool agents_scoped(const auth_principal *p, int scope);     // the grant holds this scope
void agents_used(const request *q, PGconn *db, const auth_principal *p);   // the audit row of an admitted request
int agents_pause_all(PGconn *db, const char *owner);        // logout everywhere with agents: how many paused
char *agents_export_b64(PGconn *db, const char *owner);    // the owner's agents as a base64 AgentList (malloc'd), or NULL
bool agents_route(const request *q);                        // /api/agents*, /api/agent/*, /api/agent-keys/*, /api/auth/device/*

void auth_notice(PGconn *db, const char *acct, const char *what, const char *subject, const char *words);   // auth-recover.c: every email and key of acct
bool lnaddr_route(const request *q);       // /.well-known/lnurlp/*, /lnurlp/*, /api/lightning/address* (lnaddr.c)
bool wallet_route(const request *q);       // /api/wallet* (wallet.c): the encrypted seed backup and the daily limit
// Before a model call paid from service credit (inference.c): true when the daily limit refused it (answered).
bool wallet_credit_refused(const request *q, PGconn *db, const char *pubkey);
void lnaddr_print_limits(FILE *out);      // api --limits: the Lightning Address section of /docs/limits
void lnaddr_init(void);                   // checks lnaddr.c's numbers against the Coax
// Paying a maker's own Lightning Address (makers.c, #13210): the address's invoice for msat, asked by
// our server and checked (lnurl.coax's code, 0 for an invoice we may show), and LUD-21's answer.
typedef struct { char pr[2100]; char payment_hash[65]; char verify[1100]; long long expires; } lnaddr_quote;
int64_t lnaddr_invoice_of(PGconn *db, const char *to, long long msat, lnaddr_quote *q);
bool lnaddr_settled(const char *verify_url, const char *payment_hash, char preimage[65]);

// Shared projection for account/project saved-history reads.
bool chat_history_rows(const request *q, PGresult *rows);

bool project_subject(const request *q,PGconn *db,char out[65]);

// Buffered calls share inference admission/metering and persist before reply.
bool inference_ask_saved(const request *q,const char *pubkey,bool free_key,bool (*save)(void *,int,const char *,size_t),void *context);
