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
coax_t12 coax_p_voice_orb_vs(CoaxResources cx, uint p_vid, uint p_iid);
float4 coax_p_voice_orb_fs(CoaxResources cx, coax_t12 p_vin);
float coax_p_clamp_f32(CoaxResources cx, float p_x, float p_lo, float p_hi);
float coax_p_max_f32(CoaxResources cx, float p_a, float p_b);
float2 coax_p_vo_quad_corner(CoaxResources cx, uint p_vid);
float2 coax_p_v2(CoaxResources cx, float p_x, float p_y);
float2 coax_p_screen_pt_to_ndc(CoaxResources cx, float2 p_pt, float2 p_viewport_pt);
float4 coax_p_v4(CoaxResources cx, float p_x, float p_y, float p_z, float p_w);
float4 coax_p_vo_eval_orb(CoaxResources cx, float2 p_p, coax_t7 p_g, coax_t9 p_inst);
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b);
float coax_p_v2_len(CoaxResources cx, float2 p_a);
float coax_p_saturate_f32(CoaxResources cx, float p_x);
float3 coax_p_v3(CoaxResources cx, float p_x, float p_y, float p_z);
float coax_p_smoothstep_f32(CoaxResources cx, float p_edge0, float p_edge1, float p_x);
float3 coax_p_v3_lerp(CoaxResources cx, float3 p_a, float3 p_b, float p_t);
float3 coax_p_v3_scale(CoaxResources cx, float3 p_a, float p_s);
float coax_p_vo_radius_at(CoaxResources cx, float2 p_p, float p_time_s, float p_state_code, float p_level, float p_reduced_motion);
float3 coax_p_v3_norm(CoaxResources cx, float3 p_a);
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t);
float coax_p_v3_len(CoaxResources cx, float3 p_a);
coax_t12 coax_p_voice_orb_vs(CoaxResources cx, uint p_vid, uint p_iid) {
  uint l_vid = p_vid;
  uint l_iid = p_iid;
  uint l_z0{};
  coax_t7 l_g{};
  coax_t9 l_inst{};
  float l_dpr{};
  float l_vw_pt{};
  float l_vh_pt{};
  float2 l_c{};
  float l_px{};
  float l_py{};
  float2 l_ndc{};
  float l_lnx{};
  float l_lny{};
  l_z0 = 0u;
  l_g = cx.r_globals[l_z0];
  l_inst = cx.r_instances[l_iid];
  l_dpr = coax_p_clamp_f32(cx, l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_vw_pt = coax_p_max_f32(cx, (l_g.x.x / l_dpr), 0x1.000000p0f);
  l_vh_pt = coax_p_max_f32(cx, (l_g.x.y / l_dpr), 0x1.000000p0f);
  l_c = coax_p_vo_quad_corner(cx, l_vid);
  l_px = (l_inst.x.x + (l_c.x * l_inst.x.z));
  l_py = (l_inst.x.y + (l_c.y * l_inst.x.w));
  l_ndc = coax_p_screen_pt_to_ndc(cx, coax_p_v2(cx, l_px, l_py), coax_p_v2(cx, l_vw_pt, l_vh_pt));
  l_lnx = ((l_c.x * 0x1.000000p1f) - 0x1.000000p0f);
  l_lny = (0x1.000000p0f - (l_c.y * 0x1.000000p1f));
  return coax_t12{coax_p_v4(cx, l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(cx, l_lnx, l_lny, float(l_iid), 0.0f)};
}
float4 coax_p_voice_orb_fs(CoaxResources cx, coax_t12 p_vin) {
  coax_t12 l_vin = p_vin;
  uint l_z0{};
  uint l_idx{};
  if ((l_vin.y.z < 0.0f))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_z0 = 0u;
  l_idx = uint((l_vin.y.z + 0x1.000000p-1f));
  return coax_p_vo_eval_orb(cx, coax_p_v2(cx, l_vin.y.x, l_vin.y.y), cx.r_globals[l_z0], cx.r_instances[l_idx]);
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
float2 coax_p_vo_quad_corner(CoaxResources cx, uint p_vid) {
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
float4 coax_p_vo_eval_orb(CoaxResources cx, float2 p_p, coax_t7 p_g, coax_t9 p_inst) {
  float2 l_p = p_p;
  coax_t7 l_g = p_g;
  coax_t9 l_inst = p_inst;
  float l_dist{};
  float l_dpr{};
  float l_diam_pt{};
  float l_px{};
  float l_reduced{};
  float l_theme_code{};
  float l_state_code{};
  float l_level{};
  float l_time_s{};
  float3 l_ground{};
  float3 l_ink{};
  float3 l_muted{};
  float3 l_accent{};
  float3 l_warn{};
  float l_ring_sdf{};
  float l_cov{};
  float l_gain{};
  float3 l_col_rm{};
  float l_a_rm{};
  float3 l_rgb_rm{};
  float l_radius{};
  float l_sdf{};
  float l_body_cov{};
  float l_norm_r{};
  float l_nz{};
  float3 l_normal{};
  float3 l_light_dir{};
  float l_ndotl{};
  float l_fres{};
  float l_rim{};
  float l_crown{};
  float l_core_mask{};
  float3 l_sub_rgb{};
  float3 l_rim_rgb{};
  float3 l_lit_sub{};
  float3 l_lit_rgb{};
  float l_muted_a{};
  float l_alpha{};
  float3 l_premul{};
  l_dist = coax_p_v2_len(cx, l_p);
  l_dpr = coax_p_clamp_f32(cx, l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_diam_pt = coax_p_max_f32(cx, coax_p_min_f32(cx, l_inst.x.z, l_inst.x.w), 0x1.000000p4f);
  l_px = coax_p_clamp_f32(cx, (0x1.000000p1f / (l_diam_pt * l_dpr)), 0x1.0624dep-9f, 0x1.99999ap-5f);
  l_reduced = l_g.x.w;
  l_theme_code = l_g.y.z;
  l_state_code = l_inst.f5.x;
  l_level = coax_p_max_f32(cx, coax_p_saturate_f32(cx, l_inst.f5.y), coax_p_saturate_f32(cx, l_g.y.w));
  l_time_s = (l_g.y.x + (l_inst.f5.z * 0x1.99999ap-4f));
  l_ground = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.w.x), coax_p_saturate_f32(cx, l_g.w.y), coax_p_saturate_f32(cx, l_g.w.z));
  l_ink = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f4.x), coax_p_saturate_f32(cx, l_g.f4.y), coax_p_saturate_f32(cx, l_g.f4.z));
  l_muted = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f5.x), coax_p_saturate_f32(cx, l_g.f5.y), coax_p_saturate_f32(cx, l_g.f5.z));
  l_accent = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f6.x), coax_p_saturate_f32(cx, l_g.f6.y), coax_p_saturate_f32(cx, l_g.f6.z));
  l_warn = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f10.x), coax_p_saturate_f32(cx, l_g.f10.y), coax_p_saturate_f32(cx, l_g.f10.z));
  if ((l_reduced >= 0x1.000000p-1f))
  {
    l_ring_sdf = (abs((l_dist - 0x1.851eb8p-1f)) - 0x1.47ae14p-6f);
    l_cov = (0x1.000000p0f - coax_p_smoothstep_f32(cx, (-l_px), l_px, l_ring_sdf));
    l_gain = ((l_state_code >= 0x1.c00000p1f) ? 0x1.000000p-2f : ((l_state_code >= 0x1.000000p-1f) ? 0x1.b33334p-1f : 0x1.ccccccp-2f));
    l_col_rm = ((l_theme_code >= 0x1.000000p-1f) ? coax_p_v3_lerp(cx, l_ink, l_accent, 0x1.70a3d8p-1f) : l_ink);
    l_a_rm = coax_p_saturate_f32(cx, (l_cov * l_gain));
    l_rgb_rm = coax_p_v3_scale(cx, l_col_rm, l_a_rm);
    return coax_p_v4(cx, coax_p_clamp_f32(cx, l_rgb_rm.x, 0.0f, l_a_rm), coax_p_clamp_f32(cx, l_rgb_rm.y, 0.0f, l_a_rm), coax_p_clamp_f32(cx, l_rgb_rm.z, 0.0f, l_a_rm), l_a_rm);
  }
  l_radius = coax_p_vo_radius_at(cx, l_p, l_time_s, l_state_code, l_level, l_reduced);
  l_sdf = (l_dist - l_radius);
  l_body_cov = (0x1.000000p0f - coax_p_smoothstep_f32(cx, ((-l_px) * 0x1.400000p0f), (l_px * 0x1.400000p0f), l_sdf));
  if ((l_body_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_norm_r = coax_p_clamp_f32(cx, (l_dist / coax_p_max_f32(cx, l_radius, 0x1.0624dep-10f)), 0.0f, 0x1.000000p0f);
  l_nz = sqrt(coax_p_max_f32(cx, 0.0f, (0x1.000000p0f - (l_norm_r * l_norm_r))));
  l_normal = coax_p_v3_norm(cx, coax_p_v3(cx, (l_p.x / coax_p_max_f32(cx, l_radius, 0x1.0624dep-10f)), (l_p.y / coax_p_max_f32(cx, l_radius, 0x1.0624dep-10f)), l_nz));
  l_light_dir = coax_p_v3_norm(cx, coax_p_v3(cx, ((-0x1.70a3d8p-2f) + (0x1.47ae14p-3f * cos((l_time_s * 0x1.333334p-1f)))), (0x1.147ae2p-1f + (0x1.1eb852p-3f * sin((l_time_s * 0x1.333334p-1f)))), 0x1.800000p-1f));
  l_ndotl = coax_p_saturate_f32(cx, dot(l_normal, l_light_dir));
  l_fres = coax_p_saturate_f32(cx, (0x1.000000p0f - l_nz));
  l_rim = ((l_fres * l_fres) * (0x1.666666p-2f + (0x1.4cccccp-1f * l_fres)));
  l_crown = ((l_ndotl * l_ndotl) * (0x1.333334p-2f + (0x1.000000p-1f * l_level)));
  l_core_mask = coax_p_smoothstep_f32(cx, 0x1.47ae14p-3f, 0x1.eb851ep-1f, l_norm_r);
  l_sub_rgb = ((l_theme_code >= 0x1.000000p-1f) ? coax_p_v3_lerp(cx, l_muted, l_accent, 0x1.eb851ep-2f) : l_muted);
  l_rim_rgb = (((l_theme_code >= 0x1.000000p-1f) && (l_theme_code < 0x1.800000p0f)) ? coax_p_v3_lerp(cx, l_accent, l_warn, (l_level * 0x1.666666p-2f)) : ((l_theme_code >= 0x1.800000p0f) ? coax_p_v3_lerp(cx, l_accent, l_ink, (0x1.70a3d8p-2f + (0x1.0a3d70p-2f * l_crown))) : l_ink));
  l_lit_sub = coax_p_v3_lerp(cx, l_ground, l_sub_rgb, coax_p_saturate_f32(cx, ((0x1.99999ap-3f + (0x1.eb851ep-2f * l_crown)) * l_core_mask)));
  l_lit_rgb = coax_p_v3_lerp(cx, l_lit_sub, l_rim_rgb, coax_p_saturate_f32(cx, ((0x1.1eb852p-2f + (0x1.5c28f6p-1f * l_rim)) * l_core_mask)));
  l_muted_a = ((l_state_code >= 0x1.c00000p1f) ? 0x1.ccccccp-2f : 0x1.000000p0f);
  l_alpha = coax_p_saturate_f32(cx, (l_body_cov * l_muted_a));
  l_premul = coax_p_v3_scale(cx, l_lit_rgb, l_alpha);
  return coax_p_v4(cx, coax_p_clamp_f32(cx, l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(cx, l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(cx, l_premul.z, 0.0f, l_alpha), l_alpha);
}
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b) {
  float l_a = p_a;
  float l_b = p_b;
  return ((l_a < l_b) ? l_a : l_b);
}
float coax_p_v2_len(CoaxResources cx, float2 p_a) {
  float2 l_a = p_a;
  return sqrt(dot(l_a, l_a));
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
float coax_p_vo_radius_at(CoaxResources cx, float2 p_p, float p_time_s, float p_state_code, float p_level, float p_reduced_motion) {
  float2 l_p = p_p;
  float l_time_s = p_time_s;
  float l_state_code = p_state_code;
  float l_level = p_level;
  float l_reduced_motion = p_reduced_motion;
  float l_base_r{};
  float l_lvl{};
  float l_harm{};
  float l_reach{};
  float l_rip{};
  float l_swing{};
  float l_wa{};
  float l_wb{};
  l_base_r = 0x1.8f5c28p-1f;
  if (((l_reduced_motion >= 0x1.000000p-1f) || (l_state_code >= 0x1.c00000p1f)))
  {
    return l_base_r;
  }
  l_lvl = coax_p_saturate_f32(cx, l_level);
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
float3 coax_p_v3_norm(CoaxResources cx, float3 p_a) {
  float3 l_a = p_a;
  float l_mag{};
  float l_inv{};
  l_mag = coax_p_v3_len(cx, l_a);
  if ((l_mag <= 0x1.ad7f2ap-24f))
  {
    return float3(0.0f, 0.0f, 0.0f);
  }
  l_inv = (0x1.000000p0f / l_mag);
  return coax_p_v3_scale(cx, l_a, l_inv);
}
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t) {
  float l_a = p_a;
  float l_b = p_b;
  float l_t = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
float coax_p_v3_len(CoaxResources cx, float3 p_a) {
  float3 l_a = p_a;
  return sqrt(dot(l_a, l_a));
}
vertex coax_io_12 voice_orb_vs(uint coax_vid [[vertex_id]], uint coax_iid [[instance_id]], CoaxResources cx) {
  auto coax_r = coax_p_voice_orb_vs(cx, coax_vid, coax_iid);
  return coax_io_12{coax_r.x, coax_r.y};
}
fragment float4 voice_orb_fs(coax_io_12 coax_in [[stage_in]], CoaxResources cx) {
  auto coax_r = coax_p_voice_orb_fs(cx, coax_t12{coax_in.x, coax_in.y});
  return coax_r;
}
