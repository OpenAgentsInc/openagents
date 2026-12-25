struct coax_t7 {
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
  z: vec4f,
  w: vec4f,
  f4: vec4f,
  f5: vec4f,
}
struct coax_t12 {
  x: vec4f,
  y: vec4f,
}
struct coax_io_12 {
  @builtin(position) x: vec4f,
  @location(0) y: vec4f,
}
@group(0) @binding(0) var<storage, read> globals: array<coax_t7>;
@group(0) @binding(1) var<storage, read> instances: array<coax_t9>;
fn coax_p_voice_orb_vs(p_vid: u32, p_iid: u32) -> coax_t12 {
  let l_vid: u32 = p_vid;
  let l_iid: u32 = p_iid;
  var l_z0: u32;
  var l_g: coax_t7;
  var l_inst: coax_t9;
  var l_dpr: f32;
  var l_vw_pt: f32;
  var l_vh_pt: f32;
  var l_c: vec2f;
  var l_px: f32;
  var l_py: f32;
  var l_ndc: vec2f;
  var l_lnx: f32;
  var l_lny: f32;
  l_z0 = 0u;
  l_g = globals[l_z0];
  l_inst = instances[l_iid];
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_vw_pt = coax_p_max_f32((l_g.x.x / l_dpr), 0x1.000000p0f);
  l_vh_pt = coax_p_max_f32((l_g.x.y / l_dpr), 0x1.000000p0f);
  l_c = coax_p_vo_quad_corner(l_vid);
  l_px = (l_inst.x.x + (l_c.x * l_inst.x.z));
  l_py = (l_inst.x.y + (l_c.y * l_inst.x.w));
  l_ndc = coax_p_screen_pt_to_ndc(coax_p_v2(l_px, l_py), coax_p_v2(l_vw_pt, l_vh_pt));
  l_lnx = ((l_c.x * 0x1.000000p1f) - 0x1.000000p0f);
  l_lny = (0x1.000000p0f - (l_c.y * 0x1.000000p1f));
  return coax_t12(coax_p_v4(l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(l_lnx, l_lny, f32(l_iid), 0.0f));
}
fn coax_p_voice_orb_fs(p_vin: coax_t12) -> vec4f {
  let l_vin: coax_t12 = p_vin;
  var l_z0: u32;
  var l_idx: u32;
  if ((l_vin.y.z < 0.0f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_z0 = 0u;
  l_idx = u32((l_vin.y.z + 0x1.000000p-1f));
  return coax_p_vo_eval_orb(coax_p_v2(l_vin.y.x, l_vin.y.y), globals[l_z0], instances[l_idx]);
}
fn coax_p_clamp_f32(p_x: f32, p_lo: f32, p_hi: f32) -> f32 {
  let l_x: f32 = p_x;
  let l_lo: f32 = p_lo;
  let l_hi: f32 = p_hi;
  return coax_p_min_f32(coax_p_max_f32(l_x, l_lo), l_hi);
}
fn coax_p_max_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a > l_b));
}
fn coax_p_vo_quad_corner(p_vid: u32) -> vec2f {
  let l_vid: u32 = p_vid;
  var l_ux: f32;
  var l_uy: f32;
  l_ux = select(0.0f, 0x1.000000p0f, (((l_vid == 1u) || (l_vid == 4u)) || (l_vid == 5u)));
  l_uy = select(0.0f, 0x1.000000p0f, (((l_vid == 2u) || (l_vid == 3u)) || (l_vid == 5u)));
  return coax_p_v2(l_ux, l_uy);
}
fn coax_p_v2(p_x: f32, p_y: f32) -> vec2f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  return vec2f(l_x, l_y);
}
fn coax_p_screen_pt_to_ndc(p_pt: vec2f, p_viewport_pt: vec2f) -> vec2f {
  let l_pt: vec2f = p_pt;
  let l_viewport_pt: vec2f = p_viewport_pt;
  var l_vw: f32;
  var l_vh: f32;
  l_vw = coax_p_max_f32(l_viewport_pt.x, 0x1.000000p0f);
  l_vh = coax_p_max_f32(l_viewport_pt.y, 0x1.000000p0f);
  return coax_p_v2((((l_pt.x / l_vw) * 0x1.000000p1f) - 0x1.000000p0f), (0x1.000000p0f - ((l_pt.y / l_vh) * 0x1.000000p1f)));
}
fn coax_p_v4(p_x: f32, p_y: f32, p_z: f32, p_w: f32) -> vec4f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  let l_z: f32 = p_z;
  let l_w: f32 = p_w;
  return vec4f(l_x, l_y, l_z, l_w);
}
fn coax_p_vo_eval_orb(p_p: vec2f, p_g: coax_t7, p_inst: coax_t9) -> vec4f {
  let l_p: vec2f = p_p;
  let l_g: coax_t7 = p_g;
  let l_inst: coax_t9 = p_inst;
  var l_dist: f32;
  var l_dpr: f32;
  var l_diam_pt: f32;
  var l_px: f32;
  var l_reduced: f32;
  var l_theme_code: f32;
  var l_state_code: f32;
  var l_level: f32;
  var l_time_s: f32;
  var l_ground: vec3f;
  var l_ink: vec3f;
  var l_muted: vec3f;
  var l_accent: vec3f;
  var l_warn: vec3f;
  var l_ring_sdf: f32;
  var l_cov: f32;
  var l_gain: f32;
  var l_col_rm: vec3f;
  var l_a_rm: f32;
  var l_rgb_rm: vec3f;
  var l_radius: f32;
  var l_sdf: f32;
  var l_body_cov: f32;
  var l_norm_r: f32;
  var l_nz: f32;
  var l_normal: vec3f;
  var l_light_dir: vec3f;
  var l_ndotl: f32;
  var l_fres: f32;
  var l_rim: f32;
  var l_crown: f32;
  var l_core_mask: f32;
  var l_sub_rgb: vec3f;
  var l_rim_rgb: vec3f;
  var l_lit_sub: vec3f;
  var l_lit_rgb: vec3f;
  var l_muted_a: f32;
  var l_alpha: f32;
  var l_premul: vec3f;
  l_dist = coax_p_v2_len(l_p);
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_diam_pt = coax_p_max_f32(coax_p_min_f32(l_inst.x.z, l_inst.x.w), 0x1.000000p4f);
  l_px = coax_p_clamp_f32((0x1.000000p1f / (l_diam_pt * l_dpr)), 0x1.0624dep-9f, 0x1.99999ap-5f);
  l_reduced = l_g.x.w;
  l_theme_code = l_g.y.z;
  l_state_code = l_inst.f5.x;
  l_level = coax_p_max_f32(coax_p_saturate_f32(l_inst.f5.y), coax_p_saturate_f32(l_g.y.w));
  l_time_s = (l_g.y.x + (l_inst.f5.z * 0x1.99999ap-4f));
  l_ground = coax_p_v3(coax_p_saturate_f32(l_g.w.x), coax_p_saturate_f32(l_g.w.y), coax_p_saturate_f32(l_g.w.z));
  l_ink = coax_p_v3(coax_p_saturate_f32(l_g.f4.x), coax_p_saturate_f32(l_g.f4.y), coax_p_saturate_f32(l_g.f4.z));
  l_muted = coax_p_v3(coax_p_saturate_f32(l_g.f5.x), coax_p_saturate_f32(l_g.f5.y), coax_p_saturate_f32(l_g.f5.z));
  l_accent = coax_p_v3(coax_p_saturate_f32(l_g.f6.x), coax_p_saturate_f32(l_g.f6.y), coax_p_saturate_f32(l_g.f6.z));
  l_warn = coax_p_v3(coax_p_saturate_f32(l_g.f10.x), coax_p_saturate_f32(l_g.f10.y), coax_p_saturate_f32(l_g.f10.z));
  if ((l_reduced >= 0x1.000000p-1f))
  {
    l_ring_sdf = (abs((l_dist - 0x1.851eb8p-1f)) - 0x1.47ae14p-6f);
    l_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_px), l_px, l_ring_sdf));
    l_gain = select(select(0x1.ccccccp-2f, 0x1.b33334p-1f, (l_state_code >= 0x1.000000p-1f)), 0x1.000000p-2f, (l_state_code >= 0x1.c00000p1f));
    l_col_rm = select(l_ink, coax_p_v3_lerp(l_ink, l_accent, 0x1.70a3d8p-1f), (l_theme_code >= 0x1.000000p-1f));
    l_a_rm = coax_p_saturate_f32((l_cov * l_gain));
    l_rgb_rm = coax_p_v3_scale(l_col_rm, l_a_rm);
    return coax_p_v4(coax_p_clamp_f32(l_rgb_rm.x, 0.0f, l_a_rm), coax_p_clamp_f32(l_rgb_rm.y, 0.0f, l_a_rm), coax_p_clamp_f32(l_rgb_rm.z, 0.0f, l_a_rm), l_a_rm);
  }
  l_radius = coax_p_vo_radius_at(l_p, l_time_s, l_state_code, l_level, l_reduced);
  l_sdf = (l_dist - l_radius);
  l_body_cov = (0x1.000000p0f - coax_p_smoothstep_f32(((-l_px) * 0x1.400000p0f), (l_px * 0x1.400000p0f), l_sdf));
  if ((l_body_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_norm_r = coax_p_clamp_f32((l_dist / coax_p_max_f32(l_radius, 0x1.0624dep-10f)), 0.0f, 0x1.000000p0f);
  l_nz = sqrt(coax_p_max_f32(0.0f, (0x1.000000p0f - (l_norm_r * l_norm_r))));
  l_normal = coax_p_v3_norm(coax_p_v3((l_p.x / coax_p_max_f32(l_radius, 0x1.0624dep-10f)), (l_p.y / coax_p_max_f32(l_radius, 0x1.0624dep-10f)), l_nz));
  l_light_dir = coax_p_v3_norm(coax_p_v3(((-0x1.70a3d8p-2f) + (0x1.47ae14p-3f * cos((l_time_s * 0x1.333334p-1f)))), (0x1.147ae2p-1f + (0x1.1eb852p-3f * sin((l_time_s * 0x1.333334p-1f)))), 0x1.800000p-1f));
  l_ndotl = coax_p_saturate_f32(dot(l_normal, l_light_dir));
  l_fres = coax_p_saturate_f32((0x1.000000p0f - l_nz));
  l_rim = ((l_fres * l_fres) * (0x1.666666p-2f + (0x1.4cccccp-1f * l_fres)));
  l_crown = ((l_ndotl * l_ndotl) * (0x1.333334p-2f + (0x1.000000p-1f * l_level)));
  l_core_mask = coax_p_smoothstep_f32(0x1.47ae14p-3f, 0x1.eb851ep-1f, l_norm_r);
  l_sub_rgb = select(l_muted, coax_p_v3_lerp(l_muted, l_accent, 0x1.eb851ep-2f), (l_theme_code >= 0x1.000000p-1f));
  l_rim_rgb = select(select(l_ink, coax_p_v3_lerp(l_accent, l_ink, (0x1.70a3d8p-2f + (0x1.0a3d70p-2f * l_crown))), (l_theme_code >= 0x1.800000p0f)), coax_p_v3_lerp(l_accent, l_warn, (l_level * 0x1.666666p-2f)), ((l_theme_code >= 0x1.000000p-1f) && (l_theme_code < 0x1.800000p0f)));
  l_lit_sub = coax_p_v3_lerp(l_ground, l_sub_rgb, coax_p_saturate_f32(((0x1.99999ap-3f + (0x1.eb851ep-2f * l_crown)) * l_core_mask)));
  l_lit_rgb = coax_p_v3_lerp(l_lit_sub, l_rim_rgb, coax_p_saturate_f32(((0x1.1eb852p-2f + (0x1.5c28f6p-1f * l_rim)) * l_core_mask)));
  l_muted_a = select(0x1.000000p0f, 0x1.ccccccp-2f, (l_state_code >= 0x1.c00000p1f));
  l_alpha = coax_p_saturate_f32((l_body_cov * l_muted_a));
  l_premul = coax_p_v3_scale(l_lit_rgb, l_alpha);
  return coax_p_v4(coax_p_clamp_f32(l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.z, 0.0f, l_alpha), l_alpha);
}
fn coax_p_min_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a < l_b));
}
fn coax_p_v2_len(p_a: vec2f) -> f32 {
  let l_a: vec2f = p_a;
  return sqrt(dot(l_a, l_a));
}
fn coax_p_saturate_f32(p_x: f32) -> f32 {
  let l_x: f32 = p_x;
  return coax_p_clamp_f32(l_x, 0.0f, 0x1.000000p0f);
}
fn coax_p_v3(p_x: f32, p_y: f32, p_z: f32) -> vec3f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  let l_z: f32 = p_z;
  return vec3f(l_x, l_y, l_z);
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
fn coax_p_v3_lerp(p_a: vec3f, p_b: vec3f, p_t: f32) -> vec3f {
  let l_a: vec3f = p_a;
  let l_b: vec3f = p_b;
  let l_t: f32 = p_t;
  return vec3f(coax_p_lerp_f32(l_a.x, l_b.x, l_t), coax_p_lerp_f32(l_a.y, l_b.y, l_t), coax_p_lerp_f32(l_a.z, l_b.z, l_t));
}
fn coax_p_v3_scale(p_a: vec3f, p_s: f32) -> vec3f {
  let l_a: vec3f = p_a;
  let l_s: f32 = p_s;
  return vec3f((l_a.x * l_s), (l_a.y * l_s), (l_a.z * l_s));
}
fn coax_p_vo_radius_at(p_p: vec2f, p_time_s: f32, p_state_code: f32, p_level: f32, p_reduced_motion: f32) -> f32 {
  let l_p: vec2f = p_p;
  let l_time_s: f32 = p_time_s;
  let l_state_code: f32 = p_state_code;
  let l_level: f32 = p_level;
  let l_reduced_motion: f32 = p_reduced_motion;
  var l_base_r: f32;
  var l_lvl: f32;
  var l_harm: f32;
  var l_reach: f32;
  var l_rip: f32;
  var l_swing: f32;
  var l_wa: f32;
  var l_wb: f32;
  l_base_r = 0x1.8f5c28p-1f;
  if (((l_reduced_motion >= 0x1.000000p-1f) || (l_state_code >= 0x1.c00000p1f)))
  {
    return l_base_r;
  }
  l_lvl = coax_p_saturate_f32(l_level);
  l_harm = (sin(((l_p.x * 0x1.ccccccp1f) + (l_time_s * 0x1.666666p0f))) * cos(((l_p.y * 0x1.ccccccp1f) - (l_time_s * 0x1.19999ap0f))));
  if ((l_state_code < 0x1.000000p-1f))
  {
    return ((l_base_r + (0x1.cac084p-7f * sin((l_time_s * 0x1.333334p0f)))) + (0x1.cac084p-8f * l_harm));
  }
  if ((l_state_code < 0x1.800000p0f))
  {
    l_reach = (0x1.89374cp-6f + (l_lvl * 0x1.47ae14p-4f));
    l_rip = (sin(((l_p.x * 0x1.8cccccp2f) + (l_time_s * 0x1.b33334p1f))) * cos(((l_p.y * 0x1.8cccccp2f) - (l_time_s * 0x1.666666p1f))));
    return (l_base_r + (l_reach * ((0x1.ccccccp-2f * sin((l_time_s * 0x1.400000p1f))) + (0x1.19999ap-1f * l_rip))));
  }
  if ((l_state_code < 0x1.400000p1f))
  {
    return (((l_base_r - 0x1.eb851ep-6f) + (0x1.47ae14p-6f * sin((l_time_s * 0x1.733334p1f)))) + (0x1.89374cp-7f * sin(((((l_p.x * l_p.x) + (l_p.y * l_p.y)) * 0x1.100000p3f) - (l_time_s * 0x1.e66666p1f)))));
  }
  l_swing = (0x1.eb851ep-6f + (l_lvl * 0x1.c28f5cp-4f));
  l_wa = (sin(((l_p.x * 0x1.400000p2f) + (l_time_s * 0x1.0cccccp2f))) * cos(((l_p.y * 0x1.266666p2f) - (l_time_s * 0x1.b33334p1f))));
  l_wb = sin((((l_p.x - l_p.y) * 0x1.ccccccp2f) + (l_time_s * 0x1.466666p2f)));
  return (l_base_r + (l_swing * ((0x1.3d70a4p-1f * l_wa) + (0x1.851eb8p-2f * l_wb))));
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
fn coax_p_lerp_f32(p_a: f32, p_b: f32, p_t: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  let l_t: f32 = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
fn coax_p_v3_len(p_a: vec3f) -> f32 {
  let l_a: vec3f = p_a;
  return sqrt(dot(l_a, l_a));
}
@vertex
fn voice_orb_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_12 {
  let coax_r = coax_p_voice_orb_vs(coax_vid, coax_iid);
  return coax_io_12(coax_r.x, coax_r.y);
}
@fragment
fn voice_orb_fs(coax_in: coax_io_12) -> @location(0) vec4f {
  let coax_r = coax_p_voice_orb_fs(coax_t12(coax_in.x, coax_in.y));
  return coax_r;
}
