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
fn coax_p_dot_scope_vs(p_vid: u32, p_iid: u32) -> coax_t12 {
  let l_vid: u32 = p_vid;
  let l_iid: u32 = p_iid;
  var l_z0: u32;
  var l_g: coax_t7;
  var l_inst: coax_t9;
  var l_dpr: f32;
  var l_vw_pt: f32;
  var l_vh_pt: f32;
  var l_c: vec2f;
  var l_pad: f32;
  var l_px: f32;
  var l_py: f32;
  var l_ndc: vec2f;
  l_z0 = 0u;
  l_g = globals[l_z0];
  l_inst = instances[l_iid];
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_vw_pt = coax_p_max_f32((l_g.x.x / l_dpr), 0x1.000000p0f);
  l_vh_pt = coax_p_max_f32((l_g.x.y / l_dpr), 0x1.000000p0f);
  l_c = coax_p_ds_quad_corner(l_vid);
  l_pad = 0x1.000000p1f;
  l_px = ((l_inst.x.x - l_pad) + (l_c.x * (l_inst.x.z + (l_pad * 0x1.000000p1f))));
  l_py = ((l_inst.x.y - l_pad) + (l_c.y * (l_inst.x.w + (l_pad * 0x1.000000p1f))));
  l_ndc = coax_p_screen_pt_to_ndc(coax_p_v2(l_px, l_py), coax_p_v2(l_vw_pt, l_vh_pt));
  return coax_t12(coax_p_v4(l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(l_px, l_py, f32(l_iid), l_inst.f5.x));
}
fn coax_p_dot_scope_fs(p_vin: coax_t12) -> vec4f {
  let l_vin: coax_t12 = p_vin;
  var l_z0: u32;
  var l_idx: u32;
  if ((l_vin.y.z < 0.0f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_z0 = 0u;
  l_idx = u32((l_vin.y.z + 0x1.000000p-1f));
  return coax_p_ds_eval_bar(coax_p_v2(l_vin.y.x, l_vin.y.y), globals[l_z0], instances[l_idx]);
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
fn coax_p_ds_quad_corner(p_vid: u32) -> vec2f {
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
fn coax_p_ds_eval_bar(p_pt: vec2f, p_g: coax_t7, p_inst: coax_t9) -> vec4f {
  let l_pt: vec2f = p_pt;
  let l_g: coax_t7 = p_g;
  let l_inst: coax_t9 = p_inst;
  var l_dpr: f32;
  var l_aa: f32;
  var l_w: f32;
  var l_h: f32;
  var l_half_ext: vec2f;
  var l_center: vec2f;
  var l_local: vec2f;
  var l_sdf: f32;
  var l_cov: f32;
  var l_lvl: f32;
  var l_rms: f32;
  var l_ink: vec3f;
  var l_muted: vec3f;
  var l_accent: vec3f;
  var l_theme_code: f32;
  var l_active_col: vec3f;
  var l_bar_col: vec3f;
  var l_alpha: f32;
  var l_premul: vec3f;
  if (((((l_pt.x < l_inst.y.x) || (l_pt.x > l_inst.y.z)) || (l_pt.y < l_inst.y.y)) || (l_pt.y > l_inst.y.w)))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_aa = coax_p_clamp_f32((0x1.99999ap-1f / l_dpr), 0x1.000000p-2f, 0x1.ccccccp-1f);
  l_w = coax_p_max_f32(l_inst.x.z, 0x1.000000p1f);
  l_h = coax_p_max_f32(l_inst.x.w, 0x1.000000p1f);
  l_half_ext = coax_p_v2((l_w * 0x1.000000p-1f), (l_h * 0x1.000000p-1f));
  l_center = coax_p_v2((l_inst.x.x + l_half_ext.x), (l_inst.x.y + l_half_ext.y));
  l_local = coax_p_v2_sub(l_pt, l_center);
  l_sdf = coax_p_ds_sd_capsule(l_local, l_half_ext);
  l_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_sdf));
  if ((l_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_lvl = coax_p_saturate_f32(l_inst.f5.x);
  l_rms = coax_p_max_f32(coax_p_saturate_f32(l_inst.f5.z), coax_p_saturate_f32(l_g.y.w));
  l_ink = coax_p_v3(coax_p_saturate_f32(l_g.f4.x), coax_p_saturate_f32(l_g.f4.y), coax_p_saturate_f32(l_g.f4.z));
  l_muted = coax_p_v3(coax_p_saturate_f32(l_g.f5.x), coax_p_saturate_f32(l_g.f5.y), coax_p_saturate_f32(l_g.f5.z));
  l_accent = coax_p_v3(coax_p_saturate_f32(l_g.f6.x), coax_p_saturate_f32(l_g.f6.y), coax_p_saturate_f32(l_g.f6.z));
  l_theme_code = l_g.y.z;
  l_active_col = select(coax_p_v3_lerp(l_accent, l_ink, (0x1.1eb852p-2f * l_lvl)), l_ink, (l_theme_code < 0x1.000000p-1f));
  l_bar_col = coax_p_v3_lerp(l_muted, l_active_col, coax_p_saturate_f32((0x1.000000p-2f + (0x1.800000p-1f * coax_p_max_f32(l_lvl, (l_rms * 0x1.000000p-1f))))));
  l_alpha = coax_p_saturate_f32((l_cov * (0x1.ccccccp-2f + (0x1.19999ap-1f * l_lvl))));
  l_premul = coax_p_v3_scale(l_bar_col, l_alpha);
  return coax_p_v4(coax_p_clamp_f32(l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.z, 0.0f, l_alpha), l_alpha);
}
fn coax_p_min_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a < l_b));
}
fn coax_p_v2_sub(p_a: vec2f, p_b: vec2f) -> vec2f {
  let l_a: vec2f = p_a;
  let l_b: vec2f = p_b;
  return vec2f((l_a.x - l_b.x), (l_a.y - l_b.y));
}
fn coax_p_ds_sd_capsule(p_local_pt: vec2f, p_half_ext: vec2f) -> f32 {
  let l_local_pt: vec2f = p_local_pt;
  let l_half_ext: vec2f = p_half_ext;
  var l_r: f32;
  var l_qx: f32;
  var l_qy: f32;
  var l_out_d: f32;
  var l_in_d: f32;
  l_r = coax_p_min_f32(l_half_ext.x, l_half_ext.y);
  l_qx = ((abs(l_local_pt.x) - l_half_ext.x) + l_r);
  l_qy = ((abs(l_local_pt.y) - l_half_ext.y) + l_r);
  l_out_d = coax_p_v2_len(coax_p_v2(coax_p_max_f32(l_qx, 0.0f), coax_p_max_f32(l_qy, 0.0f)));
  l_in_d = coax_p_min_f32(coax_p_max_f32(l_qx, l_qy), 0.0f);
  return ((l_out_d + l_in_d) - l_r);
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
fn coax_p_v2_len(p_a: vec2f) -> f32 {
  let l_a: vec2f = p_a;
  return sqrt(dot(l_a, l_a));
}
fn coax_p_lerp_f32(p_a: f32, p_b: f32, p_t: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  let l_t: f32 = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
@vertex
fn dot_scope_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_12 {
  let coax_r = coax_p_dot_scope_vs(coax_vid, coax_iid);
  return coax_io_12(coax_r.x, coax_r.y);
}
@fragment
fn dot_scope_fs(coax_in: coax_io_12) -> @location(0) vec4f {
  let coax_r = coax_p_dot_scope_fs(coax_t12(coax_in.x, coax_in.y));
  return coax_r;
}
