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
@group(0) @binding(1) var<storage, read> quads: array<coax_t9>;
@group(0) @binding(2) var<storage, read> atlas: array<u32>;
fn coax_p_glyph_quad_vs(p_vid: u32, p_iid: u32) -> coax_t12 {
  let l_vid: u32 = p_vid;
  let l_iid: u32 = p_iid;
  var l_z0: u32;
  var l_g: coax_t7;
  var l_q: coax_t9;
  var l_dpr: f32;
  var l_vw_pt: f32;
  var l_vh_pt: f32;
  var l_c: vec2f;
  var l_px: f32;
  var l_py: f32;
  var l_ndc: vec2f;
  l_z0 = 0u;
  l_g = globals[l_z0];
  l_q = quads[l_iid];
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_vw_pt = coax_p_max_f32((l_g.x.x / l_dpr), 0x1.000000p0f);
  l_vh_pt = coax_p_max_f32((l_g.x.y / l_dpr), 0x1.000000p0f);
  l_c = coax_p_gq_quad_corner(l_vid);
  l_px = (l_q.x.x + (l_c.x * l_q.x.z));
  l_py = (l_q.x.y + (l_c.y * l_q.x.w));
  l_ndc = coax_p_screen_pt_to_ndc(coax_p_v2(l_px, l_py), coax_p_v2(l_vw_pt, l_vh_pt));
  return coax_t12(coax_p_v4(l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(l_px, l_py, f32(l_iid), 0.0f));
}
fn coax_p_glyph_quad_fs(p_vin: coax_t12) -> vec4f {
  let l_vin: coax_t12 = p_vin;
  var l_z0: u32;
  var l_safe_iid: f32;
  var l_idx: u32;
  var l_q: coax_t9;
  var l_tx: f32;
  var l_ty: f32;
  var l_u: f32;
  var l_v: f32;
  var l_texel: vec4f;
  var l_valid_vp: f32;
  var l_in_clip: f32;
  var l_cov: f32;
  var l_raw_a: f32;
  var l_alpha: f32;
  var l_r: f32;
  var l_gr: f32;
  var l_b: f32;
  var l_premul: vec3f;
  l_z0 = 0u;
  l_safe_iid = coax_p_max_f32(l_vin.y.z, 0.0f);
  l_idx = u32((l_safe_iid + 0x1.000000p-1f));
  l_q = quads[l_idx];
  l_tx = coax_p_saturate_f32(((l_vin.y.x - l_q.x.x) / coax_p_max_f32(l_q.x.z, 0x1.0624dep-10f)));
  l_ty = coax_p_saturate_f32(((l_vin.y.y - l_q.x.y) / coax_p_max_f32(l_q.x.w, 0x1.0624dep-10f)));
  l_u = coax_p_lerp_f32(l_q.y.x, l_q.y.z, l_tx);
  l_v = coax_p_lerp_f32(l_q.y.y, l_q.y.w, l_ty);
  l_texel = coax_p_gq_sample_bilinear_buf(1024u, l_u, l_v);
  l_valid_vp = select(0.0f, 0x1.000000p0f, ((globals[l_z0].x.x > 0.0f) && (l_vin.y.z >= 0.0f)));
  l_in_clip = select(0.0f, 0x1.000000p0f, ((((l_vin.y.x >= l_q.w.x) && (l_vin.y.x <= l_q.w.z)) && (l_vin.y.y >= l_q.w.y)) && (l_vin.y.y <= l_q.w.w)));
  l_cov = coax_p_saturate_f32(l_texel.w);
  l_raw_a = ((coax_p_saturate_f32((l_cov * coax_p_saturate_f32(l_q.z.w))) * l_valid_vp) * l_in_clip);
  l_alpha = select(l_raw_a, 0.0f, (l_raw_a <= 0x1.a36e2ep-14f));
  l_r = (coax_p_saturate_f32(l_q.z.x) * coax_p_saturate_f32(select(0x1.000000p0f, l_texel.x, (l_texel.x > 0.0f))));
  l_gr = (coax_p_saturate_f32(l_q.z.y) * coax_p_saturate_f32(select(0x1.000000p0f, l_texel.y, (l_texel.y > 0.0f))));
  l_b = (coax_p_saturate_f32(l_q.z.z) * coax_p_saturate_f32(select(0x1.000000p0f, l_texel.z, (l_texel.z > 0.0f))));
  l_premul = coax_p_v3_scale(coax_p_v3(l_r, l_gr, l_b), l_alpha);
  return coax_p_v4(coax_p_clamp_f32(l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.z, 0.0f, l_alpha), l_alpha);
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
fn coax_p_gq_quad_corner(p_vid: u32) -> vec2f {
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
fn coax_p_saturate_f32(p_x: f32) -> f32 {
  let l_x: f32 = p_x;
  return coax_p_clamp_f32(l_x, 0.0f, 0x1.000000p0f);
}
fn coax_p_lerp_f32(p_a: f32, p_b: f32, p_t: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  let l_t: f32 = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
fn coax_p_gq_sample_bilinear_buf(p_dim_u: u32, p_u: f32, p_v: f32) -> vec4f {
  let l_dim_u: u32 = p_dim_u;
  let l_u: f32 = p_u;
  let l_v: f32 = p_v;
  var l_safe_dim: u32;
  var l_dim_f: f32;
  var l_max_c: u32;
  var l_fx: f32;
  var l_fy: f32;
  var l_ix0: u32;
  var l_iy0: u32;
  var l_ix1: u32;
  var l_iy1: u32;
  var l_sx: f32;
  var l_sy: f32;
  var l_c00: vec4f;
  var l_c10: vec4f;
  var l_c01: vec4f;
  var l_c11: vec4f;
  var l_top: vec4f;
  var l_bot: vec4f;
  l_safe_dim = select(1u, l_dim_u, (l_dim_u > 1u));
  l_dim_f = f32(l_safe_dim);
  l_max_c = (l_safe_dim - 1u);
  l_fx = coax_p_clamp_f32(((l_u * l_dim_f) - 0x1.000000p-1f), 0.0f, coax_p_max_f32((l_dim_f - 0x1.000000p0f), 0.0f));
  l_fy = coax_p_clamp_f32(((l_v * l_dim_f) - 0x1.000000p-1f), 0.0f, coax_p_max_f32((l_dim_f - 0x1.000000p0f), 0.0f));
  l_ix0 = u32(l_fx);
  l_iy0 = u32(l_fy);
  l_ix1 = select(l_max_c, (l_ix0 + 1u), (l_ix0 < l_max_c));
  l_iy1 = select(l_max_c, (l_iy0 + 1u), (l_iy0 < l_max_c));
  l_sx = coax_p_saturate_f32((l_fx - f32(l_ix0)));
  l_sy = coax_p_saturate_f32((l_fy - f32(l_iy0)));
  l_c00 = coax_p_gq_unpack_rgba8(atlas[((l_iy0 * l_safe_dim) + l_ix0)]);
  l_c10 = coax_p_gq_unpack_rgba8(atlas[((l_iy0 * l_safe_dim) + l_ix1)]);
  l_c01 = coax_p_gq_unpack_rgba8(atlas[((l_iy1 * l_safe_dim) + l_ix0)]);
  l_c11 = coax_p_gq_unpack_rgba8(atlas[((l_iy1 * l_safe_dim) + l_ix1)]);
  l_top = coax_p_v4(coax_p_lerp_f32(l_c00.x, l_c10.x, l_sx), coax_p_lerp_f32(l_c00.y, l_c10.y, l_sx), coax_p_lerp_f32(l_c00.z, l_c10.z, l_sx), coax_p_lerp_f32(l_c00.w, l_c10.w, l_sx));
  l_bot = coax_p_v4(coax_p_lerp_f32(l_c01.x, l_c11.x, l_sx), coax_p_lerp_f32(l_c01.y, l_c11.y, l_sx), coax_p_lerp_f32(l_c01.z, l_c11.z, l_sx), coax_p_lerp_f32(l_c01.w, l_c11.w, l_sx));
  return coax_p_v4(coax_p_lerp_f32(l_top.x, l_bot.x, l_sy), coax_p_lerp_f32(l_top.y, l_bot.y, l_sy), coax_p_lerp_f32(l_top.z, l_bot.z, l_sy), coax_p_lerp_f32(l_top.w, l_bot.w, l_sy));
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
fn coax_p_min_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a < l_b));
}
fn coax_p_gq_unpack_rgba8(p_packed: u32) -> vec4f {
  let l_packed: u32 = p_packed;
  var l_r: f32;
  var l_g: f32;
  var l_b: f32;
  var l_a: f32;
  l_r = (f32((l_packed & 255u)) / 0x1.fe0000p7f);
  l_g = (f32(((l_packed >> u32(8u)) & 255u)) / 0x1.fe0000p7f);
  l_b = (f32(((l_packed >> u32(16u)) & 255u)) / 0x1.fe0000p7f);
  l_a = (f32(((l_packed >> u32(24u)) & 255u)) / 0x1.fe0000p7f);
  return coax_p_v4(l_r, l_g, l_b, l_a);
}
@vertex
fn glyph_quad_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_12 {
  let coax_r = coax_p_glyph_quad_vs(coax_vid, coax_iid);
  return coax_io_12(coax_r.x, coax_r.y);
}
@fragment
fn glyph_quad_fs(coax_in: coax_io_12) -> @location(0) vec4f {
  let coax_r = coax_p_glyph_quad_fs(coax_t12(coax_in.x, coax_in.y));
  return coax_r;
}
