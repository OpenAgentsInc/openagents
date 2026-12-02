// Fairy Forest's C face for the browser (coax/web/host.js): fairy.coax is
// the page, metaverse/engine/move/player.coax walks you (its own library), metaverse/worlds/grid.coax
// reads a phone's thumbs and metaverse/worlds/fairy-forest/stream.coax is the stream
// and the pond (Stream.h). Once a frame it passes values between them in
// order: the page's controls, the player's step among the forest's walls
// with a fairy's flight (every Space press, or a tap on a phone's right
// half, is one wing beat up, with no limit; held (Space, or a still thumb on
// the right half), she beats on and climbs steadily; let go, she glides down; Shift in the air dives), the stream's say on what water you are in,
// then the page's frame with where you ended up, and the stream's uniform
// block after it. The stream is built once from the page's carved ground; its
// baked nodes are store 2. It decides nothing. Every pointer is an offset into
// the host's WebAssembly.Memory; the page's state is the host's.
//
// What you restored (the bloomed patches and the woken roots) is saved
// whenever it grows: fairy_progress's bytes in an AESV container (save.coax),
// kept in this browser as the current save and the last good one (the host's
// action 4, message 4 on the next visit), and for a player with an account
// on the server too (/api/playtest/progress/fairy-forest/main, the player's
// key); on the next visit the newer of the two is added back. Where you are
// is kept the same way by place-face.h.
//
// Talking to a creature (ff-talk, metaverse/worlds/fairy-forest/talk.coax): a question
// the page writes goes to the character chat (/api/playtest/npc/ask) with
// the browser's player key, so the creature remembers that player; a
// browser with no key yet is given one first (POST /api/playtest/player),
// which the host keeps (action 5). The answer goes back to the page. While
// you talk you stand still, and what you type is never tracked.
//
// The others, the chat room and the inbox (fairyroom.coax, ff-chat-room and
// ff-inbox): about every second where you are goes to
// /api/playtest/presence/fairy-forest and the answer (who else is here, the
// lines said since) to room_take; what the page asks to send (a line, a
// message, a read, a block, an admin's removal) goes one at a time, and the
// inbox is asked every INBOX_EVERY seconds. A browser with no player key is
// given one as the page loads. Never in golden mode. Analytics get counts
// only: a line said, a message sent, how many are here; never the words.
//
// Courses (fairycourse.coax, ff-courses): the location's hash course=<id>
// opens that course (/api/playtest/course/<id>); what the page asks (the
// course, your course kept, a run's time) goes one at a time, and SHARE's
// link reaches the clipboard (the host's action 2) inside the press, then the
// address (action 3).
#include "fairy.h"
#include "Player.h"
#include "Grid.h"
#include "Stream.h"
#include "Qr-memory.h"
#include "analytics-face.h"
#include <stdbool.h>
#include <stddef.h>
#include <string.h>

#define EXPORT(name) __attribute__((export_name(name)))
#define IMPORT(name) __attribute__((import_module("env"), import_name(name)))
IMPORT("coaxial_http") int32_t coaxial_http(uint32_t url, uint32_t url_len, uint32_t body, uint32_t body_len, int32_t flags);
#define EDIT_FACE_WORLD   /* the editor shell edits this realm's board (#13478) */
#include "edit-face.h"

static coax_t_Player player;
static coax_t_WalkControlV2 controls;
static coax_v_t_WalkControlV2 control(void) { return (coax_v_t_WalkControlV2){&controls,1}; }
static coax_t_Sticks sticks;
static bool placed;
static double now;
static float width, height, dpr;
static uint8_t inbox[16384];
static coax_t_Track track_state;
static coax_t_Stream stream;
static bool stream_built;
static float course[48];
static float pads[7 * 8];
static coax_t_Swim swim;
static float flap_phase;
static bool golden;
EXPORT("coaxial_golden") void coaxial_golden(uint32_t on) { golden = on != 0; }
static coax_v_t_Track tr(void) { return (coax_v_t_Track){&track_state, 1}; }
static coax_v_t_Stream sv(void) { return (coax_v_t_Stream){&stream, 1}; }

/* The flight itself (beats, the climb, the glide, the ceiling and the dive) is the walker's
   per-step hook, metaverse/engine/move/flight.coax, which Fairy Forest's profile turns on; this face hands it
   the presses and holds and draws the wings. */

#define NPC_URL "/api/playtest/npc/ask"
#define PLAYER_URL "/api/playtest/player"
static int32_t ask_id = -1, mint_id = -1;
static bool facts_seen, has_player, mint_tried;
static char player_out[1024];
static void ask_out(uint32_t state);
static void track_acts(uint32_t state, float x, float z, bool beat, bool in_water);
static void social_frame(uint32_t state, float dt);
static uint32_t player_n;          // the minted player's record while the host is to keep it (action 5)

static coax_t_Fairy *fairy(uint32_t state) { return (coax_t_Fairy *)(uintptr_t)state; }
static coax_v_t_Fairy at(uint32_t state) { return (coax_v_t_Fairy){fairy(state), 1}; }
static coax_v_t_RealmEdit ed(uint32_t state) { return (coax_v_t_RealmEdit){fairy(state)->ed.e, 1}; }
EDIT_FACE_SHELL(ed(state))   /* what the editor shell is told of this realm's world (#13478) */
static int32_t edit_kind;   /* the edit layer's push to talk, waiting for the host */
#include "place-face.h"
static void start(uint32_t state) {
  if (!track_state.page_n) track_init(tr(), track_cstr("fairy-forest"));
  if (placed) return;
  coax_t_Point spawn = fairy_spawn(at(state));
  player = metaverse_player_place(spawn.x, spawn.y, spawn.z, fairy_spawn_face());
  controls = metaverse_player_v2_reset();
  sticks = metaverse_sticks_reset();
  placed = true;
  metaverse_place_golden(place_k(), golden);
  place_seen(state);
  if (!stream_built) {
    int64_t n = fairy_course((coax_v_f32){course, 48});
    coax_t_Fairy *f = fairy(state);
    fairy_stream_start(sv(), (coax_v_f32){f->heights.e, fairy_heights(at(state))}, (coax_v_f32){course, n}, fairy_level(),
                       fairy_pond_x(), fairy_pond_z(), fairy_ground_cells(), fairy_ground_rows(), fairy_ground_cell(), fairy_ground_west(), fairy_ground_south());
    stream_built = true;
    swim.pace = 1;
  }
}

// ---- what you restored, kept (save.coax)
#define SAVE_SCHEMA 1
#define PROGRESS_URL "/api/playtest/progress/fairy-forest/main"
#define KEEP_EVERY 1.0             /* seconds between saves while it grows */
static const coax_string save_world = {"fairy-forest", 12};
static uint8_t slot_bytes[16384], server_bytes[16384], container[2048], payload[1536];   /* the forest, then what you made (life.coax's tail) */
static char kept[24576], post[8192];
static uint32_t keep_n;            // the record's length while the host is to keep it (action 4)
static coax_t_SaveSlots slots, server_slots;
static double loaded_at;           // when the save that was added back was made (ms), 0 none
static int64_t kept_count = -1;    // fairy_progress_count when last kept (or added back)
static double kept_t = -10;
static bool keep_soon;             // the server's save was added back: keep it here too
static int32_t progress_ask = -1;  // the server's save, asked for
static int32_t progress_post = -1; // the save in flight, whose answer save.coax reads (#12719)
static int64_t post_cn;            // the container (container[]) the next save sends, and its time
static double post_at;
static coax_t_SaveSync forest_sync; // the server's revision (save.coax SaveSync)
static coax_v_t_SaveSync forest_rev(void) { return (coax_v_t_SaveSync){&forest_sync, 1}; }
static void post_now(void);
static double wall_ms(void) { return track_state.epoch > 0 ? track_state.epoch + track_state.t * 1000.0 : 0; }

// Adds back the current save of these slots, else the last good one; true when one opened.
static bool open_slots(uint32_t state, uint8_t *bytes, size_t cap, coax_t_SaveSlots s, double newer_than) {
  for (int from = 1; from <= 2; from++) {
    coax_t_SavePick k = save_pick((coax_v_u8){bytes, (int64_t)cap}, s, save_world, SAVE_SCHEMA, from);
    if (k.which == 0) return false;
    if (k.time <= newer_than) return false;
    if (!fairy_progress_open(at(state), (coax_v_u8){bytes + k.at, k.count})) continue;
    loaded_at = k.time;
    kept_count = fairy_progress_count(at(state));
    return true;
  }
  return false;
}
// Saves what you restored when it grew (at most every KEEP_EVERY s, unless now).
static void keep_progress(uint32_t state, bool now_) {
  if (golden || keep_n || !fairy(state)->started) return;
  int64_t c = fairy_progress_count(at(state));
  if (kept_count < 0) { kept_count = c; return; }   // the first frame: nothing new yet
  if ((c == kept_count && !keep_soon) || (!now_ && now - kept_t < KEEP_EVERY)) return;
  int64_t n = fairy_progress(at(state), (coax_v_u8){payload, sizeof payload});
  if (n <= 0) return;
  int64_t cn = save_pack(save_world, SAVE_SCHEMA, (coax_v_u8){payload, n}, n, (coax_v_u8){container, sizeof container});
  if (cn <= 0) return;
  double when = wall_ms();
  int64_t rn = save_record((coax_v_u8){container, cn}, cn, when, (coax_v_u8){slot_bytes, sizeof slot_bytes}, slots,
                           save_world, SAVE_SCHEMA, (coax_v_u8){(uint8_t *)kept, sizeof kept});
  if (rn <= 0) return;
  slots = save_read((coax_string){kept, rn}, (coax_v_u8){slot_bytes, sizeof slot_bytes});
  keep_n = (uint32_t)rn;
  kept_count = c; kept_t = now; loaded_at = when; keep_soon = false;
  if (place_keeper.account) {
    post_cn = cn; post_at = when;
    post_now();
  }
}
// Sends the last progress kept (container[]) from the server's revision; after the answer in
// flight when there is one (save.coax SaveSync).
static void post_now(void) {
  if (post_cn <= 0) return;
  int64_t base = save_sync_send(forest_rev(), false);
  if (base == -2) return;   // SAVE_WAIT
  int64_t pn = save_post_rev((coax_v_u8){container, post_cn}, post_cn, post_at, base, (coax_v_u8){(uint8_t *)post, sizeof post});
  progress_post = pn > 0 ? coaxial_http((uint32_t)(uintptr_t)PROGRESS_URL, sizeof PROGRESS_URL - 1, (uint32_t)(uintptr_t)post, (uint32_t)pn, 1 | 4 | 8) : -1;
  if (progress_post < 0) save_sync_unsent(forest_rev());
}
// The kept record (message 4), the facts (600: an account asks the server
// for its save), the server's answer, and leaving (601, 603: kept at once).
// True when the message was the progress's alone.
static bool progress_message(uint32_t state, int32_t kind, uint32_t length) {
  if (golden) return false;
  if (kind == 4) {
    slots = save_read((coax_string){(const char *)inbox, length}, (coax_v_u8){slot_bytes, sizeof slot_bytes});
    open_slots(state, slot_bytes, sizeof slot_bytes, slots, 0);
    return true;
  }
  if (kind == 600 && place_keeper.account && progress_ask < 0) {
    save_sync_ask(forest_rev());   // saves wait for the server's copy and its revision
    progress_ask = coaxial_http((uint32_t)(uintptr_t)PROGRESS_URL, sizeof PROGRESS_URL - 1, 0, 0, 4 | 8);
    if (progress_ask < 0) save_sync_read(forest_rev(), (coax_string){"0\n", 2});
  }
  if (progress_ask >= 0 && kind == 512 + progress_ask) {
    progress_ask = -2;
    coax_string answer = {(const char *)inbox, length};
    server_slots = save_from_server(answer, (coax_v_u8){server_bytes, sizeof server_bytes});
    int64_t then = save_sync_read(forest_rev(), answer);
    // from a server with revisions (#12719) its copy is the account's: it opens unless it is the
    // one this browser added back, whatever the clocks say; from one before, when it is newer
    bool revised = save_sync_revised(forest_rev());
    bool same = revised && save_same((coax_v_u8){server_bytes, sizeof server_bytes}, server_slots, (coax_v_u8){slot_bytes, sizeof slot_bytes}, slots);
    if (!same && open_slots(state, server_bytes, sizeof server_bytes, server_slots, revised ? -1 : loaded_at)) keep_soon = true;
    else if (then == 2) post_now();   // SAVE_MINE: a save waited for the copy, and still stands
    return true;
  }
  // The answer to the save in flight. A 409: another device saved since, and the forest on the
  // server is newer by revision, so it is added back here. A save made meanwhile goes now.
  if (progress_post >= 0 && kind == 512 + progress_post) {
    progress_post = -1;
    coax_string answer = {(const char *)inbox, length};
    int64_t then = save_sync_heard(forest_rev(), answer, 1);   // SAVE_THEIRS
    if (then == 2) post_now();                            // SAVE_MINE
    if (then == 1) {
      server_slots = save_from_conflict(answer, (coax_v_u8){server_bytes, sizeof server_bytes});
      if (open_slots(state, server_bytes, sizeof server_bytes, server_slots, -1)) keep_soon = true;
    }
    return true;
  }
  if (kind == 601 || kind == 603) keep_progress(state, true);
  return false;
}

// Where you are, kept so a reload puts you back (place-face.h).
static coax_t_Place place_here(uint32_t state) {
  if (!placed) return (coax_t_Place){0};
  return fairy_place_of(at(state), player.body.pos.x, player.body.pos.y, player.body.pos.z, metaverse_player_face(player));
}
static void place_put(uint32_t state, coax_t_Place p) {
  coax_t_Place q = fairy_place_fix(at(state), p);
  player = metaverse_player_place(q.x, 0, q.z, q.face);
  controls = metaverse_player_v2_reset();
  fairy_place_camera(at(state), q);
}

EXPORT("coaxial_layout") uint32_t coaxial_layout(void) {
  return (uint32_t)(sizeof(coax_t_Fairy) * 1000003u + offsetof(coax_t_Fairy, objects) * 7u + offsetof(coax_t_Fairy, draws) * 13u + 0x46414952u);
}
EXPORT("coaxial_state_size") uint32_t coaxial_state_size(void) { return (uint32_t)sizeof(coax_t_Fairy); }
// A new state's declared defaults (coax_default_T, from the compiler). The host calls this first.
EXPORT("coaxial_state_init") void coaxial_state_init(uint32_t state) { coax_default_t_Fairy((coax_t_Fairy *)(uintptr_t)state); }
EXPORT("coaxial_max_vertices") uint32_t coaxial_max_vertices(void) { return (uint32_t)coaxial_fairy_max_vertices(); }
EXPORT("coaxial_vertex_floats") uint32_t coaxial_vertex_floats(void) { return (uint32_t)coaxial_fairy_vertex_floats(); }
EXPORT("coaxial_uniform_floats") uint32_t coaxial_uniform_floats(void) { return (uint32_t)coaxial_fairy_uniform_floats(); }

// How high you fly, for a headless touch check (globalThis.coaxial.probe()): your feet in millimetres.
EXPORT("coaxial_probe") int32_t coaxial_probe(uint32_t state) { (void)state; return (int32_t)(player.body.pos.y * 1000.0f); }

EXPORT("coaxial_frame")
uint32_t coaxial_frame(uint32_t state, uint32_t vertices, uint32_t uniforms, float w, float h, float scale, float dt, uint32_t still) {
  start(state);
  coax_t_Fairy *g = fairy(state);
  width = w; height = h; dpr = scale;
  float frame = dt;   /* the player's clock (metaverse/engine/core/loop.coax) steps it; the rest moves by what it counts */
  dt = metaverse_player_counts(player, frame);
  now += dt;
  fairy_golden(at(state), golden);
  fairy_controls(at(state), dt, sticks.dyaw, sticks.dpitch);
  if (!golden) fairy_clock(at(state), wall_ms());   /* the garden grows by real days */
  // the save has had its chance to come (an account's from the server): a first visit makes its fairy
  if (!golden && now > 2.0 && (progress_ask == -2 || (now > 6.0 && progress_ask != -1) || !place_keeper.account)) fairy_life_ready(at(state));
  // while you talk you stand still: no walking, no wing beats
  bool talking = fairy_still(at(state));
  if (talking) { sticks.pad_x = 0; sticks.pad_y = 0; sticks.jump = false; sticks.run = false; g->key_x = 0; g->key_y = 0; g->jump = false; g->run = false; }
  // a thumb held still on the right half, past a tap's time, is Space held
  bool thumb_held = !talking && sticks.look_on && !sticks.travelled && now - sticks.since > 0.3;
  bool jump = g->jump || sticks.jump || thumb_held;
  int64_t taps = fairy_taps(at(state)) + (sticks.jump ? 1 : 0);
  bool afloat = swim.medium >= 2;
  // flight (metaverse/engine/move/flight.coax, a step at a time): every press in the air is one wing beat
  // up, as many as you like (on the ground the player's jump lifts you); between beats you
  // glide down; held, she keeps beating and climbs; Shift in the air dives. In the water, or
  // with flight off for visitors (SETTINGS), there are no wings.
  int64_t beats_were = player.body.beats, jumps_were = (int64_t)player.body.jumps.pressed;
  bool grounded = player.body.on_ground;
  player = metaverse_player_v2_flying(control(), player, g->key_x, g->key_y, sticks.pad_x, sticks.pad_y, metaverse_runs(g->run, sticks.run, sticks.pad_x, sticks.pad_y),
                                     jump && !afloat, afloat ? 0 : taps, fairy_may_fly(at(state)) && !afloat, g->run && !afloat);
  player.body.pace = swim.pace;
  metaverse_player_v2_heading(control(), player, fairy_player_theta(at(state)));

  if (sticks.zoom != 0) fairy_wheel(at(state), sticks.zoom);   /* a pinch zooms as the wheel does (metaverse/worlds/grid.coax) */
  sticks = metaverse_sticks_used(sticks);
  int64_t walls = fairy_walls(at(state));
  player = metaverse_player_v2_advance(control(), player, frame, (coax_v_f32){0, 0}, (coax_v_f32){g->walls.e, walls * 6},
                                         (coax_v_f32){0, 0}, (coax_string){"fairy-forest", sizeof "fairy-forest" - 1}).player;
  coax_t_Vec3 feet = metaverse_player_feet(player);
  bool pressed = (int64_t)player.body.jumps.pressed != jumps_were;
  /* a flap, for the wings and the count: a beat the steps took, or a press from the ground or with wings */
  bool beat = player.body.beats != beats_were || (pressed && (grounded || fairy_may_fly(at(state))));
  bool diving = player.body.diving;
  if (beat) flap_phase = 1.5708f + 6.2832f * (float)(int)(flap_phase / 6.2832f + 1.0f);   /* wings to the top, then the downstroke */
  coax_v_f32 heights = {g->heights.e, fairy_heights(at(state))};
  fairy_stream_drop(sv(), heights, fairy_pond_drop(at(state)));   /* the pond: low until filled (fairypond.coax) */
  /* on a bridge's deck you stand over the water by the deck's height (fairypark.coax walk_at) */
  swim = fairy_stream_swim(sv(), heights, player.body.pos.x, player.body.pos.z, feet.y + fairy_deck_lift(at(state), feet.x, feet.z), false, dt, now);
  // the wings: a slow beat standing, a full stroke after each press, fast strokes while you climb, a flutter as you glide
  flap_phase += dt * (player.body.on_ground ? 3.0f : jump ? 22.0f : 11.0f);
  if (diving) flap_phase = 4.7124f;   /* sin = -1: the wings held down */
  if (flap_phase > 6283.0f) flap_phase -= 6283.1853f;
  int64_t floats = fairy_stream_floats(sv(), dt, (coax_v_f32){pads, 7 * 8});
  bool small = fairy_phone(at(state));
  fairy_water(at(state), swim.medium, fairy_stream_vertices(small), fairy_stream_patches(sv()), (coax_v_f32){pads, 7 * 8}, floats);
  // in the water you are drawn at its float line; else at the ground plus how high you fly
  float air = player.body.on_ground ? 0.0f : feet.y;   /* standing (on the ground or a crown) is not flying */
  float lift = feet.y;
  if (swim.medium >= 2) lift = swim.feet - fairy_ground(at(state), feet.x, feet.z);
  coax_v_f32 out = {(float *)(uintptr_t)vertices, coaxial_fairy_max_vertices() * coaxial_fairy_vertex_floats()};
  coax_v_f32 u = {(float *)(uintptr_t)uniforms, coaxial_fairy_uniform_floats()};
  int64_t n = fairy_frame(at(state), out, u, w, h, scale, dt, still != 0, feet.x, lift, feet.z, metaverse_player_face(player),
                          metaverse_player_act(player), player.body.vel.x, player.body.vel.z, air, flap_phase,
                          sticks.move_on, sticks.ox, sticks.oy, sticks.pad_x, sticks.pad_y);
  if (n > 0) {
    int64_t at_water = fairy_water_at();
    float *eye = u.data + fairy_eye_at();
    float aspect = w / (h > 1 ? h : 1);
    float fy = aspect * 1.25f; fy = fy < 0.95f ? 0.95f : fy > 1.9f ? 1.9f : fy;
    fairy_stream_frame(sv(), (coax_v_f32){u.data + at_water, u.count - at_water}, golden ? 2.0 : now, small, eye[0], eye[1], eye[2], 2.0f / (fy * (h > 1 ? h : 1)));
  }
  track_acts(state, feet.x, feet.z, beat, swim.medium >= 2);
  ask_out(state);
  social_frame(state, dt);
  place_frame(state);
  edit_face_drain(ed(state));
  if (!edit_kind) edit_kind = (int32_t)fairy_edit_action(at(state));
  keep_progress(state, false);
  track_frame(tr(), dt, w, h, scale);
  // world-enter and load-engine once it draws, like every realm (the analytics contract, analytics-contract.json)
  static bool entered;
  if (n > 0 && !entered) { entered = true; track_world(tr(), track_cstr("fairy-forest")); track_loaded(tr(), track_cstr("load-engine")); }
  track_drain(&track_state);
  return n < 0 ? 0u : (uint32_t)n;
}

// A player key for this browser, minted once if it has none (true: there is one).
static bool need_player(void) {
  if (has_player) return true;
  if (!facts_seen || mint_tried || golden) return false;
  mint_tried = true;
  mint_id = coaxial_http((uint32_t)(uintptr_t)PLAYER_URL, sizeof PLAYER_URL - 1, (uint32_t)(uintptr_t)"{}", 2, 1 | 4);
  if (mint_id < 0) mint_id = -1;
  return false;
}

// The page's question, once the browser has a player key (or minting one failed).
// What people do here (analytics.coax): metres walked, each 40 m square of the park visited once,
// wing beats and swims counted, a creature talked to, the map and the maker opened, a quest's
// steps and its end, a skill learned or a find.
static void track_acts(uint32_t state, float x, float z, bool beat, bool in_water) {
  static float last_x, last_z; static bool placed, water_was, map_was, maker_was;
  static int64_t talk_was, finished_was; static double news_at_was; static bool ticks_was[4];
  coax_t_Fairy *g = fairy(state);
  if (placed) { float dx = x - last_x, dz = z - last_z; track_walk(tr(), __builtin_sqrt((double)(dx * dx + dz * dz))); }
  placed = true; last_x = x; last_z = z;
  char sq[16]; int n = 0, cx = (int)((x + 4000.0f) / 40.0f), cz = (int)((z + 4000.0f) / 40.0f);   /* 100 is 0 m */
  sq[n++] = 'x'; sq[n++] = (char)('0' + cx / 100 % 10); sq[n++] = (char)('0' + cx / 10 % 10); sq[n++] = (char)('0' + cx % 10);
  sq[n++] = 'z'; sq[n++] = (char)('0' + cz / 100 % 10); sq[n++] = (char)('0' + cz / 10 % 10); sq[n++] = (char)('0' + cz % 10);
  track_area(tr(), (coax_string){sq, n});
  if (beat) track_tally(tr(), track_cstr("flap"), track_cstr(""));
  if (in_water && !water_was) track_tally(tr(), track_cstr("swim"), track_cstr(""));
  water_was = in_water;
  if (g->talk > 0 && talk_was == 0) track_act_n(tr(), track_cstr("talk"), track_cstr("creature"), g->talk - 1);
  talk_was = g->talk;
  if (g->map.e[0].on && !map_was) track_act(tr(), track_cstr("map"), track_cstr("open"));
  map_was = g->map.e[0].on;
  if (g->maker.e[0].open && !maker_was) track_act(tr(), track_cstr("maker"), track_cstr("open"));
  maker_was = g->maker.e[0].open;
  coax_t_FfQuest *q = &g->quest.e[0];
  for (int i = 0; i < 4; i++) {
    if (q->ticks.e[i] && !ticks_was[i] && q->giver_n > 0) track_act_n(tr(), track_cstr("quest-step"), (coax_string){(const char *)q->giver.e, q->giver_n}, i + 1);
    ticks_was[i] = q->ticks.e[i];
  }
  if (q->finished_count > finished_was && q->finished_count > 0) {
    int64_t keys = (int64_t)(sizeof q->finished_n.e / sizeof q->finished_n.e[0]), key_n = (int64_t)sizeof q->finished.e / keys, last = q->finished_count - 1;
    track_act(tr(), track_cstr("quest-done"), (coax_string){(const char *)q->finished.e + last * key_n, q->finished_n.e[last]});
  }
  finished_was = q->finished_count;
  if (g->k_news_at != news_at_was && g->k_news > 0) track_act_n(tr(), track_cstr("skill"), track_cstr(g->k_news >= 100 ? "find" : "learn"), g->k_news);
  news_at_was = g->k_news_at;
}
static void ask_out(uint32_t state) {
  int64_t n = fairy_ask(at(state));
  if (n <= 0 || ask_id >= 0 || !facts_seen) return;
  if (!has_player && !mint_tried) { need_player(); return; }
  if (mint_id >= 0) return;
  ask_id = coaxial_http((uint32_t)(uintptr_t)NPC_URL, sizeof NPC_URL - 1, (uint32_t)(uintptr_t)fairy(state)->ask.e, (uint32_t)n, 1 | 4 | 8);
  fairy_ask_sent(at(state));
  if (ask_id < 0) { ask_id = -1; fairy_answer(at(state), (coax_string){"0\n", 2}); }
}
// ---- the others, the chat room and the inbox (fairyroom.coax)
#define ROOM_WAIT 10.0
#define INBOX_EVERY 15.0
static int32_t room_ask = -1, social_ask = -1;
static int64_t social_kind;
static double room_at = -10, room_asked_at, inbox_at = -100, social_asked_at;
static char room_url_buf[120], social_url_buf[160];
static uint8_t room_body[256], social_body[2400];
static int64_t here_was = -1;
static coax_v_t_RoomState rooms(uint32_t state) { return (coax_v_t_RoomState){&fairy(state)->room.e[0], 1}; }

// ---- courses (fairycourse.coax)
static int32_t course_ask = -1;
static int64_t course_kind;
static double course_asked_at;
static char course_url_buf[96];
static uint8_t course_body[1024];
static void course_frame(uint32_t state) {
  if (golden || !facts_seen) return;
  if (course_ask >= 0 && now - course_asked_at < ROOM_WAIT) return;
  int64_t kind = ffc_next(at(state));
  if (!kind) return;
  // writes need the browser's player key (a GET goes without)
  if (kind != 1 && (!need_player() || mint_id >= 0)) { ffc_later(at(state), kind); return; }
  int64_t un = ffc_url(at(state), kind, (coax_v_u8){(uint8_t *)course_url_buf, sizeof course_url_buf});
  int64_t bn = kind == 1 ? 0 : ffc_body(at(state), kind, (coax_v_u8){course_body, sizeof course_body});
  if (un <= 0 || (kind != 1 && bn <= 0)) return;
  int32_t id = coaxial_http((uint32_t)(uintptr_t)course_url_buf, (uint32_t)un, (uint32_t)(uintptr_t)course_body, (uint32_t)bn,
                            (kind == 1 ? 0 : 1) | 4 | 8);
  if (id >= 0) { course_ask = id; course_kind = kind; course_asked_at = now; }
}
static bool course_message(uint32_t state, int32_t kind, uint32_t length) {
  if (course_ask < 0 || kind != 512 + course_ask) return false;
  course_ask = -1;
  ffc_answer(at(state), course_kind, (coax_string){(const char *)inbox, length});
  return true;
}
// ---- upgrades (fairyupgrade.coax, ev-asset-upgrades): the list, a purchase, its polls, what you
// wear and an admin's approval, one at a time with the player key; an invoice's QR made here.
static int32_t upgrade_ask = -1;
static int64_t upgrade_kind;
static double upgrade_asked_at;
static char upgrade_url_buf[200];
static uint8_t upgrade_body[64];
static void upgrade_frame(uint32_t state) {
  if (golden || !facts_seen) return;
  coax_t_Upgrade *g = &fairy(state)->upgrade.e[0];
  if (g->qr_want) {
    /* alphanumeric: a Spark invoice (~480 characters) is past byte mode's 412 */
    coax_t_QrResult r = qr_encode_alnum((coax_v_u8){g->qr_text.e, g->qr_text_n}, (coax_v_u8){g->qr.e, (int64_t)sizeof g->qr.e});
    ffu_qr_done(at(state), r.status, r.size);
  }
  if (upgrade_ask >= 0 && now - upgrade_asked_at < ROOM_WAIT) return;
  if (!need_player() || mint_id >= 0) return;
  int64_t kind = ffu_next(at(state));
  if (!kind) return;
  bool post = ffu_post(kind);
  int64_t un = ffu_url(at(state), kind, (coax_v_u8){(uint8_t *)upgrade_url_buf, sizeof upgrade_url_buf});
  int64_t bn = post ? ffu_body(at(state), kind, (coax_v_u8){upgrade_body, sizeof upgrade_body}) : 0;
  if (un <= 0 || (post && bn <= 0)) return;
  int32_t id = coaxial_http((uint32_t)(uintptr_t)upgrade_url_buf, (uint32_t)un, (uint32_t)(uintptr_t)upgrade_body, (uint32_t)bn, (post ? 1 : 0) | 4 | 8);
  if (id >= 0) { upgrade_ask = id; upgrade_kind = kind; upgrade_asked_at = now; }
  else if (post) ffu_answer(at(state), kind, (coax_string){"0\n", 2});
  else ffu_later(at(state), kind);
}
static bool upgrade_message(uint32_t state, int32_t kind, uint32_t length) {
  if (upgrade_ask < 0 || kind != 512 + upgrade_ask) return false;
  upgrade_ask = -1;
  ffu_answer(at(state), upgrade_kind, (coax_string){(const char *)inbox, length});
  return true;
}
EXPORT("coaxial_hash") void coaxial_hash(uint32_t state, uint32_t length) {
  if (length > sizeof inbox) return;
  start(state);
  fairy_hash(at(state), (coax_string){(const char *)inbox, length});
}

static void social_frame(uint32_t state, float dt) {
  room_ease(rooms(state), dt);
  course_frame(state);
  upgrade_frame(state);
  if (golden || !facts_seen || !need_player() || mint_id >= 0) return;
  coax_t_Fairy *f = fairy(state);
  // what the page asks to send, one at a time
  if (social_ask < 0 || now - social_asked_at > ROOM_WAIT) {
    if (now - inbox_at > INBOX_EVERY) { inbox_at = now; ffs_ask_inbox(at(state)); }
    int64_t kind = ffs_next(at(state));
    if (kind) {
      int64_t un = ffs_url(kind, (coax_v_u8){(uint8_t *)social_url_buf, sizeof social_url_buf});
      int64_t bn = 0;
      if (kind == 1) {   // ASK_CHAT
        coax_string sid = {(const char *)track_state.sid.e, track_state.sid_n};
        bn = room_chat_body(ffs_chat_line(at(state)), sid, (coax_v_u8){social_body, sizeof social_body});
      } else if (kind != 2) {
        bn = ffs_body(at(state), kind, (coax_v_u8){social_body, sizeof social_body});
      }
      if (kind == 2) inbox_at = now;
      if (un > 0 && (kind == 2 || bn > 0)) {
        int32_t id = coaxial_http((uint32_t)(uintptr_t)social_url_buf, (uint32_t)un, (uint32_t)(uintptr_t)social_body, (uint32_t)bn,
                                  (kind == 2 ? 0 : 1) | 4 | 8);
        if (id >= 0) { social_ask = id; social_kind = kind; social_asked_at = now; }
        else ffs_answer(at(state), kind, (coax_string){"0\n", 2});
      }
    }
  }
  if (room_ask >= 0 && now - room_asked_at < ROOM_WAIT) return;
  if (now - room_at < ffs_room_every()) return;
  room_at = now;
  int64_t un = room_url(ffs_room(), false, (coax_v_u8){(uint8_t *)room_url_buf, sizeof room_url_buf});
  coax_t_Vec3 feet = metaverse_player_feet(player);
  float air = player.body.on_ground ? 0.0f : feet.y;
  int64_t bn = room_presence_body(feet.x, air, feet.z, metaverse_player_face(player), f->room.e[0].last, (coax_v_u8){room_body, sizeof room_body});
  if (un <= 0 || bn <= 0) return;
  room_ask = coaxial_http((uint32_t)(uintptr_t)room_url_buf, (uint32_t)un, (uint32_t)(uintptr_t)room_body, (uint32_t)bn, 1 | 4 | 8);
  room_asked_at = now;
}

// The room's and the inbox's answers. True when the message was theirs.
static bool social_message(uint32_t state, int32_t kind, uint32_t length) {
  coax_string answer = {(const char *)inbox, length};
  if (room_ask >= 0 && kind == 512 + room_ask) {
    room_ask = -1;
    int64_t st = room_take(rooms(state), answer);
    if (st == 403 && has_player) { has_player = false; mint_tried = false; }
    coax_t_RoomState *r = &fairy(state)->room.e[0];
    int64_t here = r->full ? 0 : r->others + 1;
    if (r->joined && here != here_was) { here_was = here; ffs_track_here(tr(), here, r->full); track_drain(&track_state); }
    return true;
  }
  if (social_ask >= 0 && kind == 512 + social_ask) {
    social_ask = -1;
    int64_t said = fairy(state)->social.e[0].said, written = fairy(state)->social.e[0].written;
    ffs_answer(at(state), social_kind, answer);
    if (social_kind == 1) room_at = -10;   // a line said: the room asked now, so it shows
    if (fairy(state)->social.e[0].said != said || fairy(state)->social.e[0].written != written) {
      ffs_track_sent(tr(), social_kind); track_drain(&track_state);
    }
    return true;
  }
  return false;
}

static bool has_line(uint32_t length, const char *prefix) {
  size_t k = strlen(prefix);
  const char *p = (const char *)inbox, *end = p + length;
  for (const char *line = p; line < end;) {
    const char *nl = memchr(line, '\n', (size_t)(end - line));
    if (!nl) nl = end;
    if ((size_t)(nl - line) > k && !memcmp(line, prefix, k)) return true;
    line = nl + 1;
  }
  return false;
}
// The talk's messages: the facts (the visit's stamp, a player key or not), a minted key, an answer.
static bool talk_message(uint32_t state, int32_t kind, uint32_t length) {
  if (kind == 600) {
    facts_seen = true;
    if (has_line(length, "player=")) has_player = true;
    fairy_facts(at(state), (coax_string){(const char *)inbox, length});
    return false;
  }
  if (mint_id >= 0 && kind == 512 + mint_id) {
    mint_id = -1;
    if (length > 4 && !memcmp(inbox, "200\n", 4) && length - 4 <= sizeof player_out) {
      memcpy(player_out, inbox + 4, length - 4);
      player_n = length - 4;
      has_player = true;
    }
    return true;
  }
  if (ask_id >= 0 && kind == 512 + ask_id) {
    ask_id = -1;
    fairy_answer(at(state), (coax_string){(const char *)inbox, length});
    return true;
  }
  return false;
}

EXPORT("coaxial_draws") uint32_t coaxial_draws(uint32_t state) { return (uint32_t)(uintptr_t)fairy(state)->draws.e; }
EXPORT("coaxial_draw_count") uint32_t coaxial_draw_count(uint32_t state) { return fairy(state)->started ? (uint32_t)fairy_draws(at(state)) : 0u; }
EXPORT("coaxial_stores") uint32_t coaxial_stores(void) { return 3; }
EXPORT("coaxial_store_cap") uint32_t coaxial_store_cap(int32_t k) { return (uint32_t)(k == 2 ? fairy_stream_node_bytes() : fairy_store_cap(k)); }
EXPORT("coaxial_store") uint32_t coaxial_store(uint32_t state, int32_t k) {
  if (k == 2) return (uint32_t)(uintptr_t)stream.nodes.e;
  return (uint32_t)(uintptr_t)(k == 0 ? (void *)fairy(state)->heights.e : (void *)fairy(state)->objects.e);
}
EXPORT("coaxial_store_bytes") uint32_t coaxial_store_bytes(uint32_t state, int32_t k) { (void)state; return coaxial_store_cap(k); }
// The last draw is the stream's: the host draws it after the rest, in two halves.
EXPORT("coaxial_water_draws") uint32_t coaxial_water_draws(uint32_t state) { (void)state; return 1; }

EXPORT("coaxial_key") uint32_t coaxial_key(uint32_t state, int32_t key, int32_t mods) {
  start(state);
  track_key(tr(), key, fairy_still(at(state)) || fairy_wants_text(at(state)));
  bool used = fairy_key(at(state), key, mods);
  edit_face_drain(ed(state));
  track_drain(&track_state);
  return used ? 1u : 0u;
}
EXPORT("coaxial_key_up") uint32_t coaxial_key_up(uint32_t state, int32_t key, int32_t mods) {
  track_key_up(tr(), key);
  return fairy_key_up(at(state), key, mods) ? 1u : 0u;
}
EXPORT("coaxial_blur") void coaxial_blur(uint32_t state) { fairy_blur(at(state)); sticks = metaverse_sticks_reset(); track_blur(tr()); }
EXPORT("coaxial_pointer") uint32_t coaxial_pointer(uint32_t state, float x, float y, int32_t phase, int32_t kind, int32_t id) {
  start(state);
  track_pointer(tr(), x, y, phase, kind, (coax_string){"", 0});
  track_drain(&track_state);
  if (fairy_pointer(at(state), x, y, phase, kind, id)) { edit_face_drain(ed(state)); return 1u; }
  if (kind != 0) sticks = metaverse_sticks_world_touch(sticks, id, phase, x, y, width, height, dpr, now);
  return kind != 0 ? 1u : 0u;
}
EXPORT("coaxial_wheel") void coaxial_wheel(uint32_t state, float dy) { fairy_wheel(at(state), dy); }

EXPORT("coaxial_inbox") uint32_t coaxial_inbox(uint32_t state) { (void)state; return (uint32_t)(uintptr_t)inbox; }
EXPORT("coaxial_inbox_cap") uint32_t coaxial_inbox_cap(void) { return sizeof inbox; }
EXPORT("coaxial_message") void coaxial_message(uint32_t state, int32_t kind, uint32_t length) {
  if (length > sizeof inbox) return;
  start(state);
  if (kind != 600 && edit_face_message(ed(state), kind, (coax_string){(const char *)inbox, length})) { edit_face_drain(ed(state)); return; }   /* the board's typing and answers first */
  if (kind == 1) { fairy_typed(at(state), (coax_string){(const char *)inbox, length}); return; }
  if (kind == 615) { ffu_preimage(at(state), (coax_string){(const char *)inbox, length}); return; }   /* a wallet here paid UPGRADE's invoice: its preimage */
  if (talk_message(state, kind, length)) return;
  if (social_message(state, kind, length)) return;
  if (course_message(state, kind, length)) return;
  if (upgrade_message(state, kind, length)) return;
  if (progress_message(state, kind, length)) return;
  if (place_message(state, kind, inbox, length)) return;
  if (track_message(tr(), kind, (coax_string){(const char *)inbox, length})) track_drain(&track_state);
}
// The host takes one action at a time: the save's (4) first, then a minted player (5), then the edit
// layer's push to talk, else the place's.
static int32_t action_now;
static bool action_edit, action_course, action_upgrade;
EXPORT("coaxial_action") int32_t coaxial_action(uint32_t state) {
  place_out_now = false; action_edit = false; action_course = false; action_upgrade = false;
  int32_t course = golden ? 0 : (int32_t)ffc_action(at(state));
  int32_t wallet = golden ? 0 : (int32_t)ffu_action(at(state));
  if (course) { action_course = true; action_now = course; }   /* SHARE's copy first: it must happen inside the press */
  else if (wallet) { action_upgrade = true; action_now = wallet; }   /* OPEN WALLET's link, inside the tap too */
  else if (keep_n) action_now = 4;
  else if (player_n) action_now = 5;
  else if (edit_kind) { action_edit = true; action_now = edit_kind; }
  else action_now = place_action();
  return action_now;
}
EXPORT("coaxial_outbox") uint32_t coaxial_outbox(uint32_t state) {
  if (action_course) return (uint32_t)(uintptr_t)fairy(state)->race.e[0].out.e;
  if (action_upgrade) return (uint32_t)(uintptr_t)fairy(state)->upgrade.e[0].code.e;
  if (action_edit) return (uint32_t)(uintptr_t)fairy(state)->ed_out.e;
  if (action_now == 5) return (uint32_t)(uintptr_t)player_out;
  return place_out_now ? place_outbox() : (uint32_t)(uintptr_t)kept;
}
EXPORT("coaxial_outbox_len") uint32_t coaxial_outbox_len(uint32_t state) {
  if (action_course) return (uint32_t)ffc_outbox(at(state), action_now);
  if (action_upgrade) return (uint32_t)fairy(state)->upgrade.e[0].code_n;
  if (action_edit) return (uint32_t)fairy(state)->ed_out_n;
  if (action_now == 5) return player_n;
  return place_out_now ? place_outbox_len() : keep_n;
}
EXPORT("coaxial_action_done") void coaxial_action_done(uint32_t state) {
  if (action_course) ffc_action_done(at(state), action_now);
  else if (action_upgrade) ffu_action_done(at(state));
  else if (action_edit) edit_kind = 0;
  else if (action_now == 5) { player_n = 0; }
  else if (place_out_now) place_done();
  else keep_n = 0;
  action_now = 0; action_edit = false; action_course = false; action_upgrade = false;
}
// While you talk, type a line or a message, or type to the board, the phone's keyboard comes up over the typed line (the host's field, put where the page draws it).
EXPORT("coaxial_wants_text") int32_t coaxial_wants_text(uint32_t state) { return fairy_wants_text(at(state)) ? 1 : 0; }
EXPORT("coaxial_field") uint32_t coaxial_field(uint32_t state) { return (uint32_t)(uintptr_t)fairy(state)->field.e; }

// The globals' declared defaults (coax_default_T, from the compiler), before any call:
// _initialize runs this in the browser, the loader natively.
__attribute__((constructor)) static void coaxial_face_defaults(void) {
  coax_default_t_Player(&player);
  coax_default_t_Sticks(&sticks);
  coax_default_t_Stream(&stream);
}
