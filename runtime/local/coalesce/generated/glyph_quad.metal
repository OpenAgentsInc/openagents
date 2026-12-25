// Coax Metal graphics; compile as Metal 2.3 or later, without fast math.
#include <metal_stdlib>
using namespace metal;
struct coax_t7 {
  float4 x;
  float4 y;
  float4 z;
  float4 w;
  float4 f4;
  float4 f5;
  float4 f6;
  float4 f7;
  float4 f8;
  float4 f9;
  float4 f10;
  float4 f11;
};
struct coax_t9 {
  float4 x;
  float4 y;
  float4 z;
  float4 w;
};
struct coax_t12 {
  float4 x;
  float4 y;
};
struct coax_io_12 {
  float4 x [[position]];
  float4 y [[user(locn0)]];
};
static_assert(sizeof(coax_t7) == 192, "portable storage stride");
static_assert(sizeof(coax_t9) == 64, "portable storage stride");
static_assert(sizeof(uint) == 4, "portable storage stride");
struct CoaxResources {
  device const coax_t7* r_globals [[buffer(0)]];
  device const coax_t9* r_quads [[buffer(1)]];
  device const uint* r_atlas [[buffer(2)]];
  constant uint* coax_lengths [[buffer(29)]];
};
inline float coax_metal_pow(float x, float y) {
  if (y == 0.0f) return 1.0f;
  if (x == 0.0f) return y > 0.0f ? 0.0f : as_type<float>(0x7f800000u);
  float r = pow(abs(x), y);
  if (!(x < 0.0f)) return r;
  if (floor(y) != y) return as_type<float>(0x7fc00000u);
  return fract(y * 0.5f) != 0.0f ? -r : r;
}
coax_t12 coax_p_glyph_quad_vs(CoaxResources cx, uint p_vid, uint p_iid);
float4 coax_p_glyph_quad_fs(CoaxResources cx, coax_t12 p_vin);
float coax_p_clamp_f32(CoaxResources cx, float p_x, float p_lo, float p_hi);
float coax_p_max_f32(CoaxResources cx, float p_a, float p_b);
float2 coax_p_gq_quad_corner(CoaxResources cx, uint p_vid);
float2 coax_p_v2(CoaxResources cx, float p_x, float p_y);
float2 coax_p_screen_pt_to_ndc(CoaxResources cx, float2 p_pt, float2 p_viewport_pt);
float4 coax_p_v4(CoaxResources cx, float p_x, float p_y, float p_z, float p_w);
float coax_p_saturate_f32(CoaxResources cx, float p_x);
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t);
float4 coax_p_gq_sample_bilinear_buf(CoaxResources cx, uint p_dim_u, float p_u, float p_v);
float3 coax_p_v3(CoaxResources cx, float p_x, float p_y, float p_z);
float3 coax_p_v3_scale(CoaxResources cx, float3 p_a, float p_s);
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b);
float4 coax_p_gq_unpack_rgba8(CoaxResources cx, uint p_packed);
coax_t12 coax_p_glyph_quad_vs(CoaxResources cx, uint p_vid, uint p_iid) {
  uint l_vid = p_vid;
  uint l_iid = p_iid;
  uint l_z0{};
  coax_t7 l_g{};
  coax_t9 l_q{};
  float l_dpr{};
  float l_vw_pt{};
  float l_vh_pt{};
  float2 l_c{};
  float l_px{};
  float l_py{};
  float2 l_ndc{};
  l_z0 = 0u;
  l_g = cx.r_globals[l_z0];
  l_q = cx.r_quads[l_iid];
  l_dpr = coax_p_clamp_f32(cx, l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_vw_pt = coax_p_max_f32(cx, (l_g.x.x / l_dpr), 0x1.000000p0f);
  l_vh_pt = coax_p_max_f32(cx, (l_g.x.y / l_dpr), 0x1.000000p0f);
  l_c = coax_p_gq_quad_corner(cx, l_vid);
  l_px = (l_q.x.x + (l_c.x * l_q.x.z));
  l_py = (l_q.x.y + (l_c.y * l_q.x.w));
  l_ndc = coax_p_screen_pt_to_ndc(cx, coax_p_v2(cx, l_px, l_py), coax_p_v2(cx, l_vw_pt, l_vh_pt));
  return coax_t12{coax_p_v4(cx, l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(cx, l_px, l_py, float(l_iid), 0.0f)};
}
float4 coax_p_glyph_quad_fs(CoaxResources cx, coax_t12 p_vin) {
  coax_t12 l_vin = p_vin;
  uint l_z0{};
  float l_safe_iid{};
  uint l_idx{};
  coax_t9 l_q{};
  float l_tx{};
  float l_ty{};
  float l_u{};
  float l_v{};
  float4 l_texel{};
  float l_valid_vp{};
  float l_in_clip{};
  float l_cov{};
  float l_raw_a{};
  float l_alpha{};
  float l_r{};
  float l_gr{};
  float l_b{};
  float3 l_premul{};
  l_z0 = 0u;
  l_safe_iid = coax_p_max_f32(cx, l_vin.y.z, 0.0f);
  l_idx = uint((l_safe_iid + 0x1.000000p-1f));
  l_q = cx.r_quads[l_idx];
  l_tx = coax_p_saturate_f32(cx, ((l_vin.y.x - l_q.x.x) / coax_p_max_f32(cx, l_q.x.z, 0x1.0624dep-10f)));
  l_ty = coax_p_saturate_f32(cx, ((l_vin.y.y - l_q.x.y) / coax_p_max_f32(cx, l_q.x.w, 0x1.0624dep-10f)));
  l_u = coax_p_lerp_f32(cx, l_q.y.x, l_q.y.z, l_tx);
  l_v = coax_p_lerp_f32(cx, l_q.y.y, l_q.y.w, l_ty);
  l_texel = coax_p_gq_sample_bilinear_buf(cx, 1024u, l_u, l_v);
  l_valid_vp = (((cx.r_globals[l_z0].x.x > 0.0f) && (l_vin.y.z >= 0.0f)) ? 0x1.000000p0f : 0.0f);
  l_in_clip = (((((l_vin.y.x >= l_q.w.x) && (l_vin.y.x <= l_q.w.z)) && (l_vin.y.y >= l_q.w.y)) && (l_vin.y.y <= l_q.w.w)) ? 0x1.000000p0f : 0.0f);
  l_cov = coax_p_saturate_f32(cx, l_texel.w);
  l_raw_a = ((coax_p_saturate_f32(cx, (l_cov * coax_p_saturate_f32(cx, l_q.z.w))) * l_valid_vp) * l_in_clip);
  l_alpha = ((l_raw_a <= 0x1.a36e2ep-14f) ? 0.0f : l_raw_a);
  l_r = (coax_p_saturate_f32(cx, l_q.z.x) * coax_p_saturate_f32(cx, ((l_texel.x > 0.0f) ? l_texel.x : 0x1.000000p0f)));
  l_gr = (coax_p_saturate_f32(cx, l_q.z.y) * coax_p_saturate_f32(cx, ((l_texel.y > 0.0f) ? l_texel.y : 0x1.000000p0f)));
  l_b = (coax_p_saturate_f32(cx, l_q.z.z) * coax_p_saturate_f32(cx, ((l_texel.z > 0.0f) ? l_texel.z : 0x1.000000p0f)));
  l_premul = coax_p_v3_scale(cx, coax_p_v3(cx, l_r, l_gr, l_b), l_alpha);
  return coax_p_v4(cx, coax_p_clamp_f32(cx, l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(cx, l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(cx, l_premul.z, 0.0f, l_alpha), l_alpha);
}
float coax_p_clamp_f32(CoaxResources cx, float p_x, float p_lo, float p_hi) {
  float l_x = p_x;
  float l_lo = p_lo;
  float l_hi = p_hi;
  return coax_p_min_f32(cx, coax_p_max_f32(cx, l_x, l_lo), l_hi);
}
float coax_p_max_f32(CoaxResources cx, float p_a, float p_b) {
  float l_a = p_a;
  float l_b = p_b;
  return ((l_a > l_b) ? l_a : l_b);
}
float2 coax_p_gq_quad_corner(CoaxResources cx, uint p_vid) {
  uint l_vid = p_vid;
  float l_ux{};
  float l_uy{};
  l_ux = ((((l_vid == 1u) || (l_vid == 4u)) || (l_vid == 5u)) ? 0x1.000000p0f : 0.0f);
  l_uy = ((((l_vid == 2u) || (l_vid == 3u)) || (l_vid == 5u)) ? 0x1.000000p0f : 0.0f);
  return coax_p_v2(cx, l_ux, l_uy);
}
float2 coax_p_v2(CoaxResources cx, float p_x, float p_y) {
  float l_x = p_x;
  float l_y = p_y;
  return float2(l_x, l_y);
}
float2 coax_p_screen_pt_to_ndc(CoaxResources cx, float2 p_pt, float2 p_viewport_pt) {
  float2 l_pt = p_pt;
  float2 l_viewport_pt = p_viewport_pt;
  float l_vw{};
  float l_vh{};
  l_vw = coax_p_max_f32(cx, l_viewport_pt.x, 0x1.000000p0f);
  l_vh = coax_p_max_f32(cx, l_viewport_pt.y, 0x1.000000p0f);
  return coax_p_v2(cx, (((l_pt.x / l_vw) * 0x1.000000p1f) - 0x1.000000p0f), (0x1.000000p0f - ((l_pt.y / l_vh) * 0x1.000000p1f)));
}
float4 coax_p_v4(CoaxResources cx, float p_x, float p_y, float p_z, float p_w) {
  float l_x = p_x;
  float l_y = p_y;
  float l_z = p_z;
  float l_w = p_w;
  return float4(l_x, l_y, l_z, l_w);
}
float coax_p_saturate_f32(CoaxResources cx, float p_x) {
  float l_x = p_x;
  return coax_p_clamp_f32(cx, l_x, 0.0f, 0x1.000000p0f);
}
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t) {
  float l_a = p_a;
  float l_b = p_b;
  float l_t = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
float4 coax_p_gq_sample_bilinear_buf(CoaxResources cx, uint p_dim_u, float p_u, float p_v) {
  uint l_dim_u = p_dim_u;
  float l_u = p_u;
  float l_v = p_v;
  uint l_safe_dim{};
  float l_dim_f{};
  uint l_max_c{};
  float l_fx{};
  float l_fy{};
  uint l_ix0{};
  uint l_iy0{};
  uint l_ix1{};
  uint l_iy1{};
  float l_sx{};
  float l_sy{};
  float4 l_c00{};
  float4 l_c10{};
  float4 l_c01{};
  float4 l_c11{};
  float4 l_top{};
  float4 l_bot{};
  l_safe_dim = ((l_dim_u > 1u) ? l_dim_u : 1u);
  l_dim_f = float(l_safe_dim);
  l_max_c = (l_safe_dim - 1u);
  l_fx = coax_p_clamp_f32(cx, ((l_u * l_dim_f) - 0x1.000000p-1f), 0.0f, coax_p_max_f32(cx, (l_dim_f - 0x1.000000p0f), 0.0f));
  l_fy = coax_p_clamp_f32(cx, ((l_v * l_dim_f) - 0x1.000000p-1f), 0.0f, coax_p_max_f32(cx, (l_dim_f - 0x1.000000p0f), 0.0f));
  l_ix0 = uint(l_fx);
  l_iy0 = uint(l_fy);
  l_ix1 = ((l_ix0 < l_max_c) ? (l_ix0 + 1u) : l_max_c);
  l_iy1 = ((l_iy0 < l_max_c) ? (l_iy0 + 1u) : l_max_c);
  l_sx = coax_p_saturate_f32(cx, (l_fx - float(l_ix0)));
  l_sy = coax_p_saturate_f32(cx, (l_fy - float(l_iy0)));
  l_c00 = coax_p_gq_unpack_rgba8(cx, cx.r_atlas[((l_iy0 * l_safe_dim) + l_ix0)]);
  l_c10 = coax_p_gq_unpack_rgba8(cx, cx.r_atlas[((l_iy0 * l_safe_dim) + l_ix1)]);
  l_c01 = coax_p_gq_unpack_rgba8(cx, cx.r_atlas[((l_iy1 * l_safe_dim) + l_ix0)]);
  l_c11 = coax_p_gq_unpack_rgba8(cx, cx.r_atlas[((l_iy1 * l_safe_dim) + l_ix1)]);
  l_top = coax_p_v4(cx, coax_p_lerp_f32(cx, l_c00.x, l_c10.x, l_sx), coax_p_lerp_f32(cx, l_c00.y, l_c10.y, l_sx), coax_p_lerp_f32(cx, l_c00.z, l_c10.z, l_sx), coax_p_lerp_f32(cx, l_c00.w, l_c10.w, l_sx));
  l_bot = coax_p_v4(cx, coax_p_lerp_f32(cx, l_c01.x, l_c11.x, l_sx), coax_p_lerp_f32(cx, l_c01.y, l_c11.y, l_sx), coax_p_lerp_f32(cx, l_c01.z, l_c11.z, l_sx), coax_p_lerp_f32(cx, l_c01.w, l_c11.w, l_sx));
  return coax_p_v4(cx, coax_p_lerp_f32(cx, l_top.x, l_bot.x, l_sy), coax_p_lerp_f32(cx, l_top.y, l_bot.y, l_sy), coax_p_lerp_f32(cx, l_top.z, l_bot.z, l_sy), coax_p_lerp_f32(cx, l_top.w, l_bot.w, l_sy));
}
float3 coax_p_v3(CoaxResources cx, float p_x, float p_y, float p_z) {
  float l_x = p_x;
  float l_y = p_y;
  float l_z = p_z;
  return float3(l_x, l_y, l_z);
}
float3 coax_p_v3_scale(CoaxResources cx, float3 p_a, float p_s) {
  float3 l_a = p_a;
  float l_s = p_s;
  return float3((l_a.x * l_s), (l_a.y * l_s), (l_a.z * l_s));
}
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b) {
  float l_a = p_a;
  float l_b = p_b;
  return ((l_a < l_b) ? l_a : l_b);
}
float4 coax_p_gq_unpack_rgba8(CoaxResources cx, uint p_packed) {
  uint l_packed = p_packed;
  float l_r{};
  float l_g{};
  float l_b{};
  float l_a{};
  l_r = (float((l_packed & 255u)) / 0x1.fe0000p7f);
  l_g = (float(((l_packed >> uint(8u)) & 255u)) / 0x1.fe0000p7f);
  l_b = (float(((l_packed >> uint(16u)) & 255u)) / 0x1.fe0000p7f);
  l_a = (float(((l_packed >> uint(24u)) & 255u)) / 0x1.fe0000p7f);
  return coax_p_v4(cx, l_r, l_g, l_b, l_a);
}
vertex coax_io_12 glyph_quad_vs(uint coax_vid [[vertex_id]], uint coax_iid [[instance_id]], CoaxResources cx) {
  auto coax_r = coax_p_glyph_quad_vs(cx, coax_vid, coax_iid);
  return coax_io_12{coax_r.x, coax_r.y};
}
fragment float4 glyph_quad_fs(coax_io_12 coax_in [[stage_in]], CoaxResources cx) {
  auto coax_r = coax_p_glyph_quad_fs(cx, coax_t12{coax_in.x, coax_in.y});
  return coax_r;
}
