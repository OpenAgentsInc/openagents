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
  float4 f4;
  float4 f5;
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
static_assert(sizeof(coax_t9) == 96, "portable storage stride");
struct CoaxResources {
  device const coax_t7* r_globals [[buffer(0)]];
  device const coax_t9* r_instances [[buffer(1)]];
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
coax_t12 coax_p_dot_scope_vs(CoaxResources cx, uint p_vid, uint p_iid);
float4 coax_p_dot_scope_fs(CoaxResources cx, coax_t12 p_vin);
float coax_p_clamp_f32(CoaxResources cx, float p_x, float p_lo, float p_hi);
float coax_p_max_f32(CoaxResources cx, float p_a, float p_b);
float2 coax_p_ds_quad_corner(CoaxResources cx, uint p_vid);
float2 coax_p_v2(CoaxResources cx, float p_x, float p_y);
float2 coax_p_screen_pt_to_ndc(CoaxResources cx, float2 p_pt, float2 p_viewport_pt);
float4 coax_p_v4(CoaxResources cx, float p_x, float p_y, float p_z, float p_w);
float4 coax_p_ds_eval_bar(CoaxResources cx, float2 p_pt, coax_t7 p_g, coax_t9 p_inst);
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b);
float2 coax_p_v2_sub(CoaxResources cx, float2 p_a, float2 p_b);
float coax_p_ds_sd_capsule(CoaxResources cx, float2 p_local_pt, float2 p_half_ext);
float coax_p_smoothstep_f32(CoaxResources cx, float p_edge0, float p_edge1, float p_x);
float coax_p_saturate_f32(CoaxResources cx, float p_x);
float3 coax_p_v3(CoaxResources cx, float p_x, float p_y, float p_z);
float3 coax_p_v3_lerp(CoaxResources cx, float3 p_a, float3 p_b, float p_t);
float3 coax_p_v3_scale(CoaxResources cx, float3 p_a, float p_s);
float coax_p_v2_len(CoaxResources cx, float2 p_a);
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t);
coax_t12 coax_p_dot_scope_vs(CoaxResources cx, uint p_vid, uint p_iid) {
  uint l_vid = p_vid;
  uint l_iid = p_iid;
  uint l_z0{};
  coax_t7 l_g{};
  coax_t9 l_inst{};
  float l_dpr{};
  float l_vw_pt{};
  float l_vh_pt{};
  float2 l_c{};
  float l_pad{};
  float l_px{};
  float l_py{};
  float2 l_ndc{};
  l_z0 = 0u;
  l_g = cx.r_globals[l_z0];
  l_inst = cx.r_instances[l_iid];
  l_dpr = coax_p_clamp_f32(cx, l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_vw_pt = coax_p_max_f32(cx, (l_g.x.x / l_dpr), 0x1.000000p0f);
  l_vh_pt = coax_p_max_f32(cx, (l_g.x.y / l_dpr), 0x1.000000p0f);
  l_c = coax_p_ds_quad_corner(cx, l_vid);
  l_pad = 0x1.000000p1f;
  l_px = ((l_inst.x.x - l_pad) + (l_c.x * (l_inst.x.z + (l_pad * 0x1.000000p1f))));
  l_py = ((l_inst.x.y - l_pad) + (l_c.y * (l_inst.x.w + (l_pad * 0x1.000000p1f))));
  l_ndc = coax_p_screen_pt_to_ndc(cx, coax_p_v2(cx, l_px, l_py), coax_p_v2(cx, l_vw_pt, l_vh_pt));
  return coax_t12{coax_p_v4(cx, l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(cx, l_px, l_py, float(l_iid), l_inst.f5.x)};
}
float4 coax_p_dot_scope_fs(CoaxResources cx, coax_t12 p_vin) {
  coax_t12 l_vin = p_vin;
  uint l_z0{};
  uint l_idx{};
  if ((l_vin.y.z < 0.0f))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_z0 = 0u;
  l_idx = uint((l_vin.y.z + 0x1.000000p-1f));
  return coax_p_ds_eval_bar(cx, coax_p_v2(cx, l_vin.y.x, l_vin.y.y), cx.r_globals[l_z0], cx.r_instances[l_idx]);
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
float2 coax_p_ds_quad_corner(CoaxResources cx, uint p_vid) {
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
float4 coax_p_ds_eval_bar(CoaxResources cx, float2 p_pt, coax_t7 p_g, coax_t9 p_inst) {
  float2 l_pt = p_pt;
  coax_t7 l_g = p_g;
  coax_t9 l_inst = p_inst;
  float l_dpr{};
  float l_aa{};
  float l_w{};
  float l_h{};
  float2 l_half_ext{};
  float2 l_center{};
  float2 l_local{};
  float l_sdf{};
  float l_cov{};
  float l_lvl{};
  float l_rms{};
  float3 l_ink{};
  float3 l_muted{};
  float3 l_accent{};
  float l_theme_code{};
  float3 l_active_col{};
  float3 l_bar_col{};
  float l_alpha{};
  float3 l_premul{};
  if (((((l_pt.x < l_inst.y.x) || (l_pt.x > l_inst.y.z)) || (l_pt.y < l_inst.y.y)) || (l_pt.y > l_inst.y.w)))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_dpr = coax_p_clamp_f32(cx, l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_aa = coax_p_clamp_f32(cx, (0x1.99999ap-1f / l_dpr), 0x1.000000p-2f, 0x1.ccccccp-1f);
  l_w = coax_p_max_f32(cx, l_inst.x.z, 0x1.000000p1f);
  l_h = coax_p_max_f32(cx, l_inst.x.w, 0x1.000000p1f);
  l_half_ext = coax_p_v2(cx, (l_w * 0x1.000000p-1f), (l_h * 0x1.000000p-1f));
  l_center = coax_p_v2(cx, (l_inst.x.x + l_half_ext.x), (l_inst.x.y + l_half_ext.y));
  l_local = coax_p_v2_sub(cx, l_pt, l_center);
  l_sdf = coax_p_ds_sd_capsule(cx, l_local, l_half_ext);
  l_cov = (0x1.000000p0f - coax_p_smoothstep_f32(cx, (-l_aa), l_aa, l_sdf));
  if ((l_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_lvl = coax_p_saturate_f32(cx, l_inst.f5.x);
  l_rms = coax_p_max_f32(cx, coax_p_saturate_f32(cx, l_inst.f5.z), coax_p_saturate_f32(cx, l_g.y.w));
  l_ink = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f4.x), coax_p_saturate_f32(cx, l_g.f4.y), coax_p_saturate_f32(cx, l_g.f4.z));
  l_muted = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f5.x), coax_p_saturate_f32(cx, l_g.f5.y), coax_p_saturate_f32(cx, l_g.f5.z));
  l_accent = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f6.x), coax_p_saturate_f32(cx, l_g.f6.y), coax_p_saturate_f32(cx, l_g.f6.z));
  l_theme_code = l_g.y.z;
  l_active_col = ((l_theme_code < 0x1.000000p-1f) ? l_ink : coax_p_v3_lerp(cx, l_accent, l_ink, (0x1.1eb852p-2f * l_lvl)));
  l_bar_col = coax_p_v3_lerp(cx, l_muted, l_active_col, coax_p_saturate_f32(cx, (0x1.000000p-2f + (0x1.800000p-1f * coax_p_max_f32(cx, l_lvl, (l_rms * 0x1.000000p-1f))))));
  l_alpha = coax_p_saturate_f32(cx, (l_cov * (0x1.ccccccp-2f + (0x1.19999ap-1f * l_lvl))));
  l_premul = coax_p_v3_scale(cx, l_bar_col, l_alpha);
  return coax_p_v4(cx, coax_p_clamp_f32(cx, l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(cx, l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(cx, l_premul.z, 0.0f, l_alpha), l_alpha);
}
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b) {
  float l_a = p_a;
  float l_b = p_b;
  return ((l_a < l_b) ? l_a : l_b);
}
float2 coax_p_v2_sub(CoaxResources cx, float2 p_a, float2 p_b) {
  float2 l_a = p_a;
  float2 l_b = p_b;
  return float2((l_a.x - l_b.x), (l_a.y - l_b.y));
}
float coax_p_ds_sd_capsule(CoaxResources cx, float2 p_local_pt, float2 p_half_ext) {
  float2 l_local_pt = p_local_pt;
  float2 l_half_ext = p_half_ext;
  float l_r{};
  float l_qx{};
  float l_qy{};
  float l_out_d{};
  float l_in_d{};
  l_r = coax_p_min_f32(cx, l_half_ext.x, l_half_ext.y);
  l_qx = ((abs(l_local_pt.x) - l_half_ext.x) + l_r);
  l_qy = ((abs(l_local_pt.y) - l_half_ext.y) + l_r);
  l_out_d = coax_p_v2_len(cx, coax_p_v2(cx, coax_p_max_f32(cx, l_qx, 0.0f), coax_p_max_f32(cx, l_qy, 0.0f)));
  l_in_d = coax_p_min_f32(cx, coax_p_max_f32(cx, l_qx, l_qy), 0.0f);
  return ((l_out_d + l_in_d) - l_r);
}
float coax_p_smoothstep_f32(CoaxResources cx, float p_edge0, float p_edge1, float p_x) {
  float l_edge0 = p_edge0;
  float l_edge1 = p_edge1;
  float l_x = p_x;
  float l_denom{};
  float l_t{};
  l_denom = (l_edge1 - l_edge0);
  l_t = ((l_denom == 0.0f) ? 0.0f : coax_p_saturate_f32(cx, ((l_x - l_edge0) / l_denom)));
  return ((l_t * l_t) * (0x1.800000p1f - (0x1.000000p1f * l_t)));
}
float coax_p_saturate_f32(CoaxResources cx, float p_x) {
  float l_x = p_x;
  return coax_p_clamp_f32(cx, l_x, 0.0f, 0x1.000000p0f);
}
float3 coax_p_v3(CoaxResources cx, float p_x, float p_y, float p_z) {
  float l_x = p_x;
  float l_y = p_y;
  float l_z = p_z;
  return float3(l_x, l_y, l_z);
}
float3 coax_p_v3_lerp(CoaxResources cx, float3 p_a, float3 p_b, float p_t) {
  float3 l_a = p_a;
  float3 l_b = p_b;
  float l_t = p_t;
  return float3(coax_p_lerp_f32(cx, l_a.x, l_b.x, l_t), coax_p_lerp_f32(cx, l_a.y, l_b.y, l_t), coax_p_lerp_f32(cx, l_a.z, l_b.z, l_t));
}
float3 coax_p_v3_scale(CoaxResources cx, float3 p_a, float p_s) {
  float3 l_a = p_a;
  float l_s = p_s;
  return float3((l_a.x * l_s), (l_a.y * l_s), (l_a.z * l_s));
}
float coax_p_v2_len(CoaxResources cx, float2 p_a) {
  float2 l_a = p_a;
  return sqrt(dot(l_a, l_a));
}
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t) {
  float l_a = p_a;
  float l_b = p_b;
  float l_t = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
vertex coax_io_12 dot_scope_vs(uint coax_vid [[vertex_id]], uint coax_iid [[instance_id]], CoaxResources cx) {
  auto coax_r = coax_p_dot_scope_vs(cx, coax_vid, coax_iid);
  return coax_io_12{coax_r.x, coax_r.y};
}
fragment float4 dot_scope_fs(coax_io_12 coax_in [[stage_in]], CoaxResources cx) {
  auto coax_r = coax_p_dot_scope_fs(cx, coax_t12{coax_in.x, coax_in.y});
  return coax_r;
}
