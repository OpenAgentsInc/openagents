// The Garden's C face for the browser (coax/web/host.js): garden.coax is
// the page, metaverse/engine/move/player.coax walks you (its own library, as the realm
// links it) and metaverse/worlds/grid.coax reads a phone's thumbs. Once a frame it
// passes values between them in order: the page's controls, the player's
// step among the garden's walls, then the page's frame with where you
// ended up. Where you are is kept so a reload puts you back (place-face.h).
// It decides nothing. Every pointer is an offset into the host's
// WebAssembly.Memory; the page's state is the host's (coaxial_state_size).
#include "garden.h"
#include "Player.h"
#include "Grid.h"
#include "analytics-face.h"
#include <stdbool.h>
#include <stddef.h>

#define EXPORT(name) __attribute__((export_name(name)))

static coax_t_Player player;
static coax_t_WalkControlV2 controls;
static coax_v_t_WalkControlV2 control(void) { return (coax_v_t_WalkControlV2){&controls,1}; }
static coax_t_Sticks sticks;
static bool placed;
static double now;
static float width, height, dpr;
static uint8_t inbox[16384];
static coax_t_Track track_state;
// Golden mode (the release walk, coax/web/goldens.ts): what moves on its own holds still.
static bool golden;
EXPORT("coaxial_golden") void coaxial_golden(uint32_t on) { golden = on != 0; }
static coax_v_t_Track tr(void) { return (coax_v_t_Track){&track_state, 1}; }
#include "place-face.h"

static coax_t_Garden *garden(uint32_t state) { return (coax_t_Garden *)(uintptr_t)state; }
static coax_v_t_Garden at(uint32_t state) { return (coax_v_t_Garden){garden(state), 1}; }
static void start(uint32_t state) {
  if (!track_state.page_n) track_init(tr(), track_cstr("garden"));
  if (placed) return;
  coax_t_Point spawn = garden_spawn(at(state));
  player = metaverse_player_place(spawn.x, spawn.y, spawn.z, 0);
  controls = metaverse_player_v2_reset();
  sticks = metaverse_sticks_reset();
  placed = true;
  metaverse_place_golden(place_k(), golden);
  garden_walls(at(state));   // the page started: its orbit is where you start
  place_seen(state);
}

static coax_t_Place place_here(uint32_t state) {
  if (!placed) return (coax_t_Place){0};
  return metaverse_place_of(player.body.pos.x, player.body.pos.y, player.body.pos.z, metaverse_player_face(player), garden(state)->orbit, -1);
}
static void place_put(uint32_t state, coax_t_Place p) {
  coax_t_Place q = garden_place_fix(at(state), p);
  player = metaverse_player_place(q.x, 0, q.z, q.face);
  controls = metaverse_player_v2_reset();
  garden_place_camera(at(state), q);
}

EXPORT("coaxial_layout") uint32_t coaxial_layout(void) {
  return (uint32_t)(sizeof(coax_t_Garden) * 1000003u + offsetof(coax_t_Garden, objects) * 7u + offsetof(coax_t_Garden, draws) * 13u + 0x47415244u);
}
EXPORT("coaxial_state_size") uint32_t coaxial_state_size(void) { return (uint32_t)sizeof(coax_t_Garden); }
// A new state's declared defaults (coax_default_T, from the compiler). The host calls this first.
EXPORT("coaxial_state_init") void coaxial_state_init(uint32_t state) { coax_default_t_Garden((coax_t_Garden *)(uintptr_t)state); }
EXPORT("coaxial_max_vertices") uint32_t coaxial_max_vertices(void) { return (uint32_t)coaxial_garden_max_vertices(); }
EXPORT("coaxial_vertex_floats") uint32_t coaxial_vertex_floats(void) { return (uint32_t)coaxial_garden_vertex_floats(); }
EXPORT("coaxial_uniform_floats") uint32_t coaxial_uniform_floats(void) { return (uint32_t)coaxial_garden_uniform_floats(); }

EXPORT("coaxial_frame")
uint32_t coaxial_frame(uint32_t state, uint32_t vertices, uint32_t uniforms, float w, float h, float scale, float dt, uint32_t still) {
  start(state);
  coax_t_Garden *g = garden(state);
  width = w; height = h; dpr = scale;
  float frame = dt;   /* the player's clock (metaverse/engine/core/loop.coax) steps it; the rest moves by what it counts */
  dt = metaverse_player_counts(player, frame);
  now += dt;
  g->golden = golden;
  g->wall_ms = track_state.epoch + track_state.t * 1000.0;
  garden_controls(at(state), dt, sticks.dyaw, sticks.dpitch);
  bool busy = garden_busy(at(state));
  if (busy) sticks = metaverse_sticks_reset();
  metaverse_player_v2_input(control(), g->key_x, g->key_y, sticks.pad_x, sticks.pad_y, metaverse_runs(g->run, sticks.run, sticks.pad_x, sticks.pad_y), g->jump || sticks.jump, 0, 0);
  metaverse_player_v2_heading(control(), player, garden_player_theta(at(state)));
  if (sticks.zoom != 0) garden_wheel(at(state), sticks.zoom);   /* a pinch zooms as the wheel does (metaverse/worlds/grid.coax) */
  sticks = metaverse_sticks_used(sticks);
  int64_t walls = garden_walls(at(state));
  coax_t_AdvanceTrace walked = metaverse_player_v2_advance(control(), player, frame, (coax_v_f32){0, 0}, (coax_v_f32){g->walls.e, walls * 6},
                                         (coax_v_f32){0, 0}, (coax_string){"garden", sizeof "garden" - 1});
  player = walked.player;
  coax_t_Vec3 feet = metaverse_player_feet(player);
  coax_v_f32 out = {(float *)(uintptr_t)vertices, coaxial_garden_max_vertices() * coaxial_garden_vertex_floats()};
  coax_v_f32 u = {(float *)(uintptr_t)uniforms, coaxial_garden_uniform_floats()};
  int64_t n = garden_frame_on_clock(at(state), out, u, w, h, scale, player.body.clock,
                           (coax_v_t_StepTarget){walked.targets.e, walked.count}, still != 0, feet.x, feet.y, feet.z, metaverse_player_face(player),
                           metaverse_player_act(player), player.body.vel.x, player.body.vel.z,
                           sticks.move_on, sticks.ox, sticks.oy, sticks.pad_x, sticks.pad_y);
  place_frame(state);
  track_frame(tr(), dt, w, h, scale);
  if (n > 0) track_loaded(tr(), track_cstr("load-garden"));
  track_drain(&track_state);
  return n < 0 ? 0u : (uint32_t)n;
}

EXPORT("coaxial_draws") uint32_t coaxial_draws(uint32_t state) { return (uint32_t)(uintptr_t)garden(state)->draws.e; }
EXPORT("coaxial_draw_count") uint32_t coaxial_draw_count(uint32_t state) { return garden(state)->started ? (uint32_t)garden_draws(at(state)) : 0u; }
EXPORT("coaxial_stores") uint32_t coaxial_stores(void) { return 2; }
EXPORT("coaxial_store_cap") uint32_t coaxial_store_cap(int32_t k) { return (uint32_t)garden_store_cap(k); }
EXPORT("coaxial_store") uint32_t coaxial_store(uint32_t state, int32_t k) {
  return (uint32_t)(uintptr_t)(k == 0 ? (void *)garden(state)->heights.e : (void *)garden(state)->objects.e);
}
EXPORT("coaxial_store_bytes") uint32_t coaxial_store_bytes(uint32_t state, int32_t k) { (void)state; return (uint32_t)garden_store_cap(k); }

EXPORT("coaxial_key") uint32_t coaxial_key(uint32_t state, int32_t key, int32_t mods) {
  start(state);
  track_key(tr(), key, false);
  bool used = garden_key(at(state), key, mods);
  track_drain(&track_state);
  return used ? 1u : 0u;
}
EXPORT("coaxial_key_up") uint32_t coaxial_key_up(uint32_t state, int32_t key, int32_t mods) {
  track_key_up(tr(), key);
  return garden_key_up(at(state), key, mods) ? 1u : 0u;
}
EXPORT("coaxial_blur") void coaxial_blur(uint32_t state) { garden_blur(at(state)); sticks = metaverse_sticks_reset(); track_blur(tr()); }
EXPORT("coaxial_pointer") uint32_t coaxial_pointer(uint32_t state, float x, float y, int32_t phase, int32_t kind, int32_t id) {
  start(state);
  track_pointer(tr(), x, y, phase, kind, (coax_string){"", 0});
  track_drain(&track_state);
  if (garden_pointer(at(state), x, y, phase, kind, id)) return 1u;
  if (kind != 0) sticks = metaverse_sticks_world_touch(sticks, id, phase, x, y, width, height, dpr, now);
  return kind != 0 ? 1u : 0u;
}
EXPORT("coaxial_wheel") void coaxial_wheel(uint32_t state, float dy) { garden_wheel(at(state), dy); }

EXPORT("coaxial_inbox") uint32_t coaxial_inbox(uint32_t state) { (void)state; return (uint32_t)(uintptr_t)inbox; }
EXPORT("coaxial_inbox_cap") uint32_t coaxial_inbox_cap(void) { return sizeof inbox; }
EXPORT("coaxial_message") void coaxial_message(uint32_t state, int32_t kind, uint32_t length) {
  if (length > sizeof inbox) return;
  start(state);
  if (place_message(state, kind, inbox, length)) return;
  if (kind == 4) garden_kept(at(state), (coax_string){(const char *)inbox, length});   // the vase kept on a visit before
  if (track_message(tr(), kind, (coax_string){(const char *)inbox, length})) track_drain(&track_state);
}

// Output: the vase to keep (action 4, the realm save slot "garden").
EXPORT("coaxial_action") int32_t coaxial_action(uint32_t state) { int32_t a = (int32_t)garden_action(at(state)); return a ? a : place_action(); }
EXPORT("coaxial_outbox") uint32_t coaxial_outbox(uint32_t state) { return place_out_now ? place_outbox() : (uint32_t)(uintptr_t)garden(state)->kept.e; }
EXPORT("coaxial_outbox_len") uint32_t coaxial_outbox_len(uint32_t state) { return place_out_now ? place_outbox_len() : (uint32_t)garden_outbox_len(at(state)); }
EXPORT("coaxial_action_done") void coaxial_action_done(uint32_t state) { if (place_out_now) place_done(); else garden_action_done(at(state)); }

// The globals' declared defaults (coax_default_T, from the compiler), before any call:
// _initialize runs this in the browser, the loader natively.
__attribute__((constructor)) static void coaxial_face_defaults(void) {
  coax_default_t_Player(&player);
  coax_default_t_Sticks(&sticks);
}
