/**
 * Typed `CoaxWgslArtifact` and 32-byte (`2 x V4`) uniform packer for `PresenceOrb` 2.0 (`#15053`).
 *
 * The embedded WGSL string is compiled directly from `packages/ui/src/gpu/shaders/presence-orb.coax`
 * via `./vendor/coax/coax/bin/coax wgsl` and verified byte-for-byte against
 * `packages/ui/src/gpu/generated/presence-orb.wgsl` in `ThemeUniforms.test.ts`.
 */
import type { CoaxWgslArtifact } from "./GpuDeviceService.ts"
import { sanitizeGpuF32, type ThemeGpuGlobals } from "./ThemeUniforms.ts"

export type PresenceOrbShaderState = "idle" | "listening" | "thinking" | "speaking" | "muted"

export interface PresenceOrbGpuUniforms {
  readonly state: PresenceOrbShaderState
  readonly level: number
  readonly dimmed: boolean
  readonly sizePx: number
  readonly harmonicPhase?: number | undefined
}

export const PRESENCE_ORB_UNIFORM_BYTES = 32

export const presenceOrbStateToCode = (state: PresenceOrbShaderState): number => {
  switch (state) {
    case "idle":
      return 0
    case "listening":
      return 1
    case "thinking":
      return 2
    case "speaking":
      return 3
    case "muted":
      return 4
  }
}

export const packPresenceOrbUniforms = (
  u: PresenceOrbGpuUniforms,
  _globals: ThemeGpuGlobals,
  out: DataView
): void => {
  const stateCode = presenceOrbStateToCode(u.state)
  const clampedLevel =
    u.state === "listening" || u.state === "speaking"
      ? Math.max(0, Math.min(1, sanitizeGpuF32(u.level)))
      : 0
  const dimmedF32 = u.dimmed ? 1 : 0
  const phase = sanitizeGpuF32(u.harmonicPhase ?? 0)

  // V4[0]: state_level (state_code, audio_level, dimmed_f32, harmonic_phase)
  out.setFloat32(0, stateCode, true)
  out.setFloat32(4, clampedLevel, true)
  out.setFloat32(8, dimmedF32, true)
  out.setFloat32(12, phase, true)

  // V4[1]: params (diameter_px, rim_sharpness, breath_scale, energy_gain)
  out.setFloat32(16, Math.max(160, Math.min(240, sanitizeGpuF32(u.sizePx) || 200)), true)
  out.setFloat32(20, 1, true)
  out.setFloat32(24, 1, true)
  out.setFloat32(28, 1, true)
}

export const PRESENCE_ORB_WGSL = `struct coax_t7 {
  x: vec4f,
  y: vec4f,
  z: vec4f,
  w: vec4f,
  f4: vec4f,
  f5: vec4f,
  f6: vec4f,
  f7: vec4f,
  f8: vec4f,
  f9: vec4f,
  f10: vec4f,
  f11: vec4f,
}
struct coax_t9 {
  x: vec4f,
  y: vec4f,
}
struct coax_t11 {
  x: vec4f,
  y: vec4f,
}
struct coax_io_11 {
  @builtin(position) x: vec4f,
  @location(0) y: vec4f,
}
@group(0) @binding(0) var<uniform> globals: coax_t7;
@group(0) @binding(1) var<uniform> orb: coax_t9;
fn coax_p_orb_vs(p_vid: u32, p_iid: u32) -> coax_t11 {
  let l_vid: u32 = p_vid;
  let l_iid: u32 = p_iid;
  var l_nx: f32;
  var l_ny: f32;
  var l_u: f32;
  var l_v: f32;
  _ = l_iid;
  _ = globals.x.x;
  _ = orb.x.x;
  l_nx = select((-0x1.000000p0f), 0x1.800000p1f, (l_vid == 1u));
  l_ny = select((-0x1.000000p0f), 0x1.800000p1f, (l_vid == 2u));
  l_u = ((l_nx + 0x1.000000p0f) * 0x1.000000p-1f);
  l_v = ((0x1.000000p0f - l_ny) * 0x1.000000p-1f);
  return coax_t11(coax_p_v4(l_nx, l_ny, 0.0f, 0x1.000000p0f), coax_p_v4(l_nx, l_ny, l_u, l_v));
}
fn coax_p_orb_fs(p_vin: coax_t11) -> vec4f {
  let l_vin: coax_t11 = p_vin;
  var l_g: coax_t7;
  var l_u: coax_t9;
  l_g = globals;
  l_u = orb;
  return coax_p_orb_eval_pixel(coax_p_v2(l_vin.y.x, l_vin.y.y), l_g, l_u);
}
fn coax_p_v4(p_x: f32, p_y: f32, p_z: f32, p_w: f32) -> vec4f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  let l_z: f32 = p_z;
  let l_w: f32 = p_w;
  return vec4f(l_x, l_y, l_z, l_w);
}
fn coax_p_v2(p_x: f32, p_y: f32) -> vec2f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  return vec2f(l_x, l_y);
}
fn coax_p_orb_eval_pixel(p_ndc: vec2f, p_g: coax_t7, p_u: coax_t9) -> vec4f {
  let l_ndc: vec2f = p_ndc;
  let l_g: coax_t7 = p_g;
  let l_u: coax_t9 = p_u;
  var l_w: f32;
  var l_h: f32;
  var l_aspect: f32;
  var l_p: vec2f;
  var l_time_s: f32;
  var l_theme_code: f32;
  var l_reduced: f32;
  var l_state_code: f32;
  var l_raw_level: f32;
  var l_level: f32;
  var l_px: f32;
  var l_dist: f32;
  var l_ring_r: f32;
  var l_ring_sdf: f32;
  var l_ring_cov: f32;
  var l_state_gain: f32;
  var l_stroke_col: vec4f;
  var l_dim_scale: f32;
  var l_alpha_rm: f32;
  var l_rgb_rm: vec3f;
  var l_radius: f32;
  var l_sdf: f32;
  var l_body_cov: f32;
  var l_norm_r: f32;
  var l_nz: f32;
  var l_normal: vec3f;
  var l_drift_angle: f32;
  var l_light_dir: vec3f;
  var l_ndotl: f32;
  var l_fresnel: f32;
  var l_rim: f32;
  var l_crown: f32;
  var l_core_mask: f32;
  var l_ground_rgb: vec3f;
  var l_ink_rgb: vec3f;
  var l_muted_rgb: vec3f;
  var l_tint_rgb: vec3f;
  var l_line_rgb: vec3f;
  var l_warn_rgb: vec3f;
  var l_subsurface_rgb: vec3f;
  var l_rim_rgb: vec3f;
  var l_harmonic_band: f32;
  var l_warm_mix: f32;
  var l_scan_line: f32;
  var l_state_energy: f32;
  var l_lit_sub: vec3f;
  var l_rim_weight: f32;
  var l_lit_rgb: vec3f;
  var l_shell: f32;
  var l_final_rgb: vec3f;
  var l_muted_alpha: f32;
  var l_dim_factor: f32;
  var l_alpha: f32;
  var l_premul: vec3f;
  l_w = coax_p_max_f32(l_g.x.x, 0x1.000000p0f);
  l_h = coax_p_max_f32(l_g.x.y, 0x1.000000p0f);
  l_aspect = (l_w / l_h);
  l_p = coax_p_v2(select(l_ndc.x, (l_ndc.x * l_aspect), (l_aspect >= 0x1.000000p0f)), select(l_ndc.y, (l_ndc.y / l_aspect), (l_aspect < 0x1.000000p0f)));
  l_time_s = (l_g.y.x + l_u.x.w);
  l_theme_code = l_g.y.z;
  l_reduced = l_g.x.w;
  l_state_code = l_u.x.x;
  l_raw_level = coax_p_saturate_f32(l_u.x.y);
  l_level = select(0.0f, coax_p_max_f32(l_raw_level, coax_p_saturate_f32(l_g.y.w)), (((l_state_code >= 0x1.000000p-1f) && (l_state_code < 0x1.800000p0f)) || ((l_state_code >= 0x1.400000p1f) && (l_state_code < 0x1.c00000p1f))));
  l_px = coax_p_orb_safe_pixel(l_g);
  l_dist = coax_p_v2_len(l_p);
  if ((l_reduced >= 0x1.000000p-1f))
  {
    l_ring_r = 0x1.7ae148p-1f;
    l_ring_sdf = (abs((l_dist - l_ring_r)) - 0x1.26e978p-6f);
    l_ring_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_px), l_px, l_ring_sdf));
    l_state_gain = select(select(select(select(0x1.ae147ap-2f, 0x1.7ae148p-1f, (l_state_code >= 0x1.000000p-1f)), 0x1.28f5c2p-1f, (l_state_code >= 0x1.800000p0f)), 0x1.eb851ep-1f, (l_state_code >= 0x1.400000p1f)), 0x1.70a3d8p-3f, (l_state_code >= 0x1.c00000p1f));
    l_stroke_col = select(l_g.f4, coax_p_v4_lerp(l_g.f4, l_g.f6, 0x1.70a3d8p-1f), (l_theme_code >= 0x1.000000p-1f));
    l_dim_scale = coax_p_lerp_f32(0x1.000000p0f, 0x1.333334p-3f, coax_p_saturate_f32(l_u.x.z));
    l_alpha_rm = coax_p_saturate_f32(((l_ring_cov * l_state_gain) * l_dim_scale));
    l_rgb_rm = coax_p_v3_scale(coax_p_v3(l_stroke_col.x, l_stroke_col.y, l_stroke_col.z), l_alpha_rm);
    return coax_p_v4(coax_p_clamp_f32(l_rgb_rm.x, 0.0f, l_alpha_rm), coax_p_clamp_f32(l_rgb_rm.y, 0.0f, l_alpha_rm), coax_p_clamp_f32(l_rgb_rm.z, 0.0f, l_alpha_rm), l_alpha_rm);
  }
  l_radius = coax_p_orb_radius_at(l_p, l_time_s, l_state_code, l_level, l_reduced);
  l_sdf = (l_dist - l_radius);
  l_body_cov = (0x1.000000p0f - coax_p_smoothstep_f32(((-l_px) * 0x1.400000p0f), (l_px * 0x1.400000p0f), l_sdf));
  if ((l_body_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_norm_r = coax_p_clamp_f32((l_dist / coax_p_max_f32(l_radius, 0x1.0624dep-10f)), 0.0f, 0x1.000000p0f);
  l_nz = sqrt(coax_p_max_f32(0.0f, (0x1.000000p0f - (l_norm_r * l_norm_r))));
  l_normal = coax_p_v3_norm(coax_p_v3((l_p.x / coax_p_max_f32(l_radius, 0x1.0624dep-10f)), (l_p.y / coax_p_max_f32(l_radius, 0x1.0624dep-10f)), l_nz));
  l_drift_angle = select((l_time_s * 0x1.19999ap-1f), 0x1.333334p-1f, (l_state_code >= 0x1.c00000p1f));
  l_light_dir = coax_p_v3_norm(coax_p_v3(((-0x1.851eb8p-2f) + (0x1.70a3d8p-3f * cos(l_drift_angle))), (0x1.0a3d70p-1f + (0x1.47ae14p-3f * sin(l_drift_angle))), 0x1.7ae148p-1f));
  l_ndotl = coax_p_saturate_f32(dot(l_normal, l_light_dir));
  l_fresnel = coax_p_saturate_f32((0x1.000000p0f - l_nz));
  l_rim = ((l_fresnel * l_fresnel) * (0x1.666666p-2f + (0x1.4cccccp-1f * l_fresnel)));
  l_crown = ((l_ndotl * l_ndotl) * (0x1.1eb852p-2f + (0x1.0a3d70p-1f * l_level)));
  l_core_mask = coax_p_smoothstep_f32(0x1.70a3d8p-3f, 0x1.eb851ep-1f, l_norm_r);
  l_ground_rgb = coax_p_v3(coax_p_saturate_f32(l_g.w.x), coax_p_saturate_f32(l_g.w.y), coax_p_saturate_f32(l_g.w.z));
  l_ink_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f4.x), coax_p_saturate_f32(l_g.f4.y), coax_p_saturate_f32(l_g.f4.z));
  l_muted_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f5.x), coax_p_saturate_f32(l_g.f5.y), coax_p_saturate_f32(l_g.f5.z));
  l_tint_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f6.x), coax_p_saturate_f32(l_g.f6.y), coax_p_saturate_f32(l_g.f6.z));
  l_line_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f7.x), coax_p_saturate_f32(l_g.f7.y), coax_p_saturate_f32(l_g.f7.z));
  l_warn_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f10.x), coax_p_saturate_f32(l_g.f10.y), coax_p_saturate_f32(l_g.f10.z));
  l_subsurface_rgb = l_muted_rgb;
  l_rim_rgb = l_ink_rgb;
  l_harmonic_band = 0.0f;
  if (((l_theme_code >= 0x1.000000p-1f) && (l_theme_code < 0x1.800000p0f)))
  {
    l_subsurface_rgb = coax_p_v3_lerp(l_line_rgb, l_tint_rgb, 0x1.19999ap-1f);
    l_warm_mix = coax_p_saturate_f32((l_level * (0x1.ccccccp-2f + (0x1.ccccccp-2f * sin(((l_p.y * 0x1.800000p2f) - (l_time_s * 0x1.ccccccp1f)))))));
    l_rim_rgb = coax_p_v3_lerp(l_tint_rgb, l_warn_rgb, (l_warm_mix * 0x1.eb851ep-2f));
    l_scan_line = (0x1.000000p0f - coax_p_smoothstep_f32(0.0f, 0x1.1eb852p-5f, abs((l_p.y - (0x1.70a3d8p-3f * sin((l_time_s * 0x1.666666p0f)))))));
    l_harmonic_band = ((l_scan_line * (0x1.99999ap-4f + (0x1.70a3d8p-3f * l_level))) * l_core_mask);
  }
  else
  {
    if ((l_theme_code >= 0x1.800000p0f))
    {
      l_subsurface_rgb = coax_p_v3_lerp(l_muted_rgb, l_tint_rgb, 0x1.ae147ap-2f);
      l_rim_rgb = coax_p_v3_lerp(l_tint_rgb, l_ink_rgb, (0x1.70a3d8p-2f + (0x1.1eb852p-2f * l_crown)));
      l_harmonic_band = (l_rim * (0x1.1eb852p-3f + (0x1.eb851ep-3f * l_level)));
    }
  }
  l_state_energy = select(select(select(select(0x1.47ae14p-1f, (0x1.99999ap-1f + (0x1.99999ap-3f * l_level)), (l_state_code >= 0x1.000000p-1f)), 0x1.70a3d8p-1f, (l_state_code >= 0x1.800000p0f)), (0x1.c28f5cp-1f + (0x1.eb851ep-4f * l_level)), (l_state_code >= 0x1.400000p1f)), 0x1.5c28f6p-2f, (l_state_code >= 0x1.c00000p1f));
  l_lit_sub = coax_p_v3_lerp(l_ground_rgb, l_subsurface_rgb, coax_p_saturate_f32((((0x1.99999ap-3f + (0x1.eb851ep-2f * l_crown)) * l_core_mask) * l_state_energy)));
  l_rim_weight = coax_p_saturate_f32(((((0x1.0a3d70p-2f + (0x1.5c28f6p-1f * l_rim)) + l_harmonic_band) * l_state_energy) * l_core_mask));
  l_lit_rgb = coax_p_v3_lerp(l_lit_sub, l_rim_rgb, l_rim_weight);
  l_shell = (0x1.000000p0f - coax_p_smoothstep_f32(0.0f, (l_px * 0x1.99999ap0f), abs((l_sdf + (l_px * 0x1.ccccccp-1f)))));
  l_final_rgb = coax_p_v3_lerp(l_lit_rgb, l_rim_rgb, coax_p_saturate_f32(((l_shell * 0x1.ae147ap-2f) * l_state_energy)));
  l_muted_alpha = select(0x1.000000p0f, 0x1.ccccccp-2f, (l_state_code >= 0x1.c00000p1f));
  l_dim_factor = coax_p_lerp_f32(0x1.000000p0f, 0x1.333334p-3f, coax_p_saturate_f32(l_u.x.z));
  l_alpha = coax_p_saturate_f32(((l_body_cov * l_muted_alpha) * l_dim_factor));
  l_premul = coax_p_v3_scale(l_final_rgb, l_alpha);
  return coax_p_v4(coax_p_clamp_f32(l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.z, 0.0f, l_alpha), l_alpha);
}
fn coax_p_max_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a > l_b));
}
fn coax_p_saturate_f32(p_x: f32) -> f32 {
  let l_x: f32 = p_x;
  return coax_p_clamp_f32(l_x, 0.0f, 0x1.000000p0f);
}
fn coax_p_orb_safe_pixel(p_g: coax_t7) -> f32 {
  let l_g: coax_t7 = p_g;
  var l_min_dim: f32;
  l_min_dim = coax_p_min_f32(coax_p_max_f32(l_g.x.x, 0x1.000000p0f), coax_p_max_f32(l_g.x.y, 0x1.000000p0f));
  return coax_p_clamp_f32((0x1.000000p1f / l_min_dim), 0x1.0624dep-10f, 0x1.99999ap-5f);
}
fn coax_p_v2_len(p_a: vec2f) -> f32 {
  let l_a: vec2f = p_a;
  return sqrt(dot(l_a, l_a));
}
fn coax_p_smoothstep_f32(p_edge0: f32, p_edge1: f32, p_x: f32) -> f32 {
  let l_edge0: f32 = p_edge0;
  let l_edge1: f32 = p_edge1;
  let l_x: f32 = p_x;
  var l_denom: f32;
  var l_t: f32;
  l_denom = (l_edge1 - l_edge0);
  l_t = select(coax_p_saturate_f32(((l_x - l_edge0) / l_denom)), 0.0f, (l_denom == 0.0f));
  return ((l_t * l_t) * (0x1.800000p1f - (0x1.000000p1f * l_t)));
}
fn coax_p_v4_lerp(p_a: vec4f, p_b: vec4f, p_t: f32) -> vec4f {
  let l_a: vec4f = p_a;
  let l_b: vec4f = p_b;
  let l_t: f32 = p_t;
  return vec4f(coax_p_lerp_f32(l_a.x, l_b.x, l_t), coax_p_lerp_f32(l_a.y, l_b.y, l_t), coax_p_lerp_f32(l_a.z, l_b.z, l_t), coax_p_lerp_f32(l_a.w, l_b.w, l_t));
}
fn coax_p_lerp_f32(p_a: f32, p_b: f32, p_t: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  let l_t: f32 = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
fn coax_p_v3(p_x: f32, p_y: f32, p_z: f32) -> vec3f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  let l_z: f32 = p_z;
  return vec3f(l_x, l_y, l_z);
}
fn coax_p_v3_scale(p_a: vec3f, p_s: f32) -> vec3f {
  let l_a: vec3f = p_a;
  let l_s: f32 = p_s;
  return vec3f((l_a.x * l_s), (l_a.y * l_s), (l_a.z * l_s));
}
fn coax_p_clamp_f32(p_x: f32, p_lo: f32, p_hi: f32) -> f32 {
  let l_x: f32 = p_x;
  let l_lo: f32 = p_lo;
  let l_hi: f32 = p_hi;
  return coax_p_min_f32(coax_p_max_f32(l_x, l_lo), l_hi);
}
fn coax_p_orb_radius_at(p_p: vec2f, p_time_s: f32, p_state_code: f32, p_level: f32, p_reduced_motion: f32) -> f32 {
  let l_p: vec2f = p_p;
  let l_time_s: f32 = p_time_s;
  let l_state_code: f32 = p_state_code;
  let l_level: f32 = p_level;
  let l_reduced_motion: f32 = p_reduced_motion;
  var l_base_r: f32;
  var l_lvl: f32;
  var l_ang_x: f32;
  var l_ang_y: f32;
  var l_harmonic: f32;
  var l_reach: f32;
  var l_ripple: f32;
  var l_inward: f32;
  var l_swirl: f32;
  var l_swing: f32;
  var l_wave_a: f32;
  var l_wave_b: f32;
  l_base_r = 0x1.851eb8p-1f;
  if (((l_reduced_motion >= 0x1.000000p-1f) || (l_state_code >= 0x1.c00000p1f)))
  {
    return l_base_r;
  }
  l_lvl = coax_p_saturate_f32(l_level);
  l_ang_x = ((l_p.x * 0x1.b33334p1f) + (l_time_s * 0x1.59999ap0f));
  l_ang_y = ((l_p.y * 0x1.b33334p1f) - (l_time_s * 0x1.0cccccp0f));
  l_harmonic = (sin(l_ang_x) * cos(l_ang_y));
  if ((l_state_code < 0x1.000000p-1f))
  {
    return ((l_base_r + (0x1.0624dep-6f * sin((l_time_s * 0x1.266666p0f)))) + (0x1.0624dep-7f * l_harmonic));
  }
  if ((l_state_code < 0x1.800000p0f))
  {
    l_reach = (0x1.6872b0p-6f + (l_lvl * 0x1.333334p-4f));
    l_ripple = (sin(((l_p.x * 0x1.800000p2f) + (l_time_s * 0x1.99999ap1f))) * cos(((l_p.y * 0x1.800000p2f) - (l_time_s * 0x1.59999ap1f))));
    return (l_base_r + (l_reach * ((0x1.ccccccp-2f * sin((l_time_s * 0x1.333334p1f))) + (0x1.19999ap-1f * l_ripple))));
  }
  if ((l_state_code < 0x1.400000p1f))
  {
    l_inward = ((-0x1.0624dep-5f) + (0x1.6872b0p-6f * sin((l_time_s * 0x1.666666p1f))));
    l_swirl = (0x1.cac084p-7f * sin(((((l_p.x * l_p.x) + (l_p.y * l_p.y)) * 0x1.200000p3f) - (l_time_s * 0x1.000000p2f))));
    return ((l_base_r + l_inward) + l_swirl);
  }
  l_swing = (0x1.cac084p-6f + (l_lvl * 0x1.d70a3ep-4f));
  l_wave_a = (sin(((l_p.x * 0x1.4cccccp2f) + (l_time_s * 0x1.066666p2f))) * cos(((l_p.y * 0x1.333334p2f) - (l_time_s * 0x1.c00000p1f))));
  l_wave_b = sin((((l_p.x - l_p.y) * 0x1.e00000p2f) + (l_time_s * 0x1.533334p2f)));
  return (l_base_r + (l_swing * ((0x1.3d70a4p-1f * l_wave_a) + (0x1.851eb8p-2f * l_wave_b))));
}
fn coax_p_v3_norm(p_a: vec3f) -> vec3f {
  let l_a: vec3f = p_a;
  var l_mag: f32;
  var l_inv: f32;
  l_mag = coax_p_v3_len(l_a);
  if ((l_mag <= 0x1.ad7f2ap-24f))
  {
    return vec3f(0.0f, 0.0f, 0.0f);
  }
  l_inv = (0x1.000000p0f / l_mag);
  return coax_p_v3_scale(l_a, l_inv);
}
fn coax_p_v3_lerp(p_a: vec3f, p_b: vec3f, p_t: f32) -> vec3f {
  let l_a: vec3f = p_a;
  let l_b: vec3f = p_b;
  let l_t: f32 = p_t;
  return vec3f(coax_p_lerp_f32(l_a.x, l_b.x, l_t), coax_p_lerp_f32(l_a.y, l_b.y, l_t), coax_p_lerp_f32(l_a.z, l_b.z, l_t));
}
fn coax_p_min_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a < l_b));
}
fn coax_p_v3_len(p_a: vec3f) -> f32 {
  let l_a: vec3f = p_a;
  return sqrt(dot(l_a, l_a));
}
@vertex
fn orb_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_11 {
  let coax_r = coax_p_orb_vs(coax_vid, coax_iid);
  return coax_io_11(coax_r.x, coax_r.y);
}
@fragment
fn orb_fs(coax_in: coax_io_11) -> @location(0) vec4f {
  let coax_r = coax_p_orb_fs(coax_t11(coax_in.x, coax_in.y));
  return coax_r;
}
`

export const PRESENCE_ORB_SHADER: CoaxWgslArtifact = {
  kind: "coax-wgsl-v1",
  moduleId: "ui/gpu/presence-orb",
  wgsl: PRESENCE_ORB_WGSL,
  vertexEntry: "orb_vs",
  fragmentEntry: "orb_fs",
  uniformBytes: PRESENCE_ORB_UNIFORM_BYTES
}

const maybeHot = (
  import.meta as unknown as {
    readonly hot?: {
      readonly on?: (event: string, cb: (payload: CoaxWgslArtifact) => void) => void
    }
  }
).hot
if (maybeHot?.on && typeof window !== "undefined") {
  maybeHot.on("oa:coax-wgsl-hmr", (artifact) => {
    if (artifact?.moduleId === PRESENCE_ORB_SHADER.moduleId && typeof artifact.wgsl === "string") {
      ;(PRESENCE_ORB_SHADER as { wgsl: string }).wgsl = artifact.wgsl
      window.dispatchEvent(new CustomEvent("oa:coax-wgsl-hmr", { detail: artifact }))
    }
  })
}
