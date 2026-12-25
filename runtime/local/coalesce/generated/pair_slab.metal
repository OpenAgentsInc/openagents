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
coax_t12 coax_p_pair_slab_vs(CoaxResources cx, uint p_vid, uint p_iid);
float4 coax_p_pair_slab_fs(CoaxResources cx, coax_t12 p_vin);
float coax_p_clamp_f32(CoaxResources cx, float p_x, float p_lo, float p_hi);
float coax_p_max_f32(CoaxResources cx, float p_a, float p_b);
float2 coax_p_ps_quad_corner(CoaxResources cx, uint p_vid);
float2 coax_p_v2(CoaxResources cx, float p_x, float p_y);
float2 coax_p_screen_pt_to_ndc(CoaxResources cx, float2 p_pt, float2 p_viewport_pt);
float4 coax_p_v4(CoaxResources cx, float p_x, float p_y, float p_z, float p_w);
float4 coax_p_ps_eval_fragment(CoaxResources cx, float2 p_pt, coax_t7 p_g, coax_t9 p_inst);
float coax_p_min_f32(CoaxResources cx, float p_a, float p_b);
float2 coax_p_v2_sub(CoaxResources cx, float2 p_a, float2 p_b);
float coax_p_ps_sd_round_box(CoaxResources cx, float2 p_p, float2 p_b, float p_r);
float coax_p_smoothstep_f32(CoaxResources cx, float p_edge0, float p_edge1, float p_x);
float coax_p_saturate_f32(CoaxResources cx, float p_x);
float3 coax_p_v3(CoaxResources cx, float p_x, float p_y, float p_z);
float3 coax_p_v3_lerp(CoaxResources cx, float3 p_a, float3 p_b, float p_t);
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t);
float coax_p_ps_copy_check_icon(CoaxResources cx, float2 p_local_pt, float p_morph);
float coax_p_ps_corner_brackets(CoaxResources cx, float2 p_local_pt, float2 p_half_ext, float p_arm_pt, float p_thick_pt);
float3 coax_p_v3_scale(CoaxResources cx, float3 p_a, float p_s);
float coax_p_v2_len(CoaxResources cx, float2 p_a);
float coax_p_ps_sd_segment(CoaxResources cx, float2 p_p, float2 p_a, float2 p_b);
float2 coax_p_v2_scale(CoaxResources cx, float2 p_a, float p_s);
coax_t12 coax_p_pair_slab_vs(CoaxResources cx, uint p_vid, uint p_iid) {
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
  l_c = coax_p_ps_quad_corner(cx, l_vid);
  l_pad = 0x1.800000p1f;
  l_px = ((l_inst.x.x - l_pad) + (l_c.x * (l_inst.x.z + (l_pad * 0x1.000000p1f))));
  l_py = ((l_inst.x.y - l_pad) + (l_c.y * (l_inst.x.w + (l_pad * 0x1.000000p1f))));
  l_ndc = coax_p_screen_pt_to_ndc(cx, coax_p_v2(cx, l_px, l_py), coax_p_v2(cx, l_vw_pt, l_vh_pt));
  return coax_t12{coax_p_v4(cx, l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(cx, l_px, l_py, float(l_iid), l_inst.f4.w)};
}
float4 coax_p_pair_slab_fs(CoaxResources cx, coax_t12 p_vin) {
  coax_t12 l_vin = p_vin;
  uint l_z0{};
  uint l_idx{};
  if ((l_vin.y.z < 0.0f))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_z0 = 0u;
  l_idx = uint((l_vin.y.z + 0x1.000000p-1f));
  return coax_p_ps_eval_fragment(cx, coax_p_v2(cx, l_vin.y.x, l_vin.y.y), cx.r_globals[l_z0], cx.r_instances[l_idx]);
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
float2 coax_p_ps_quad_corner(CoaxResources cx, uint p_vid) {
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
float4 coax_p_ps_eval_fragment(CoaxResources cx, float2 p_pt, coax_t7 p_g, coax_t9 p_inst) {
  float2 l_pt = p_pt;
  coax_t7 l_g = p_g;
  coax_t9 l_inst = p_inst;
  float l_dpr{};
  float l_aa{};
  float l_reduced{};
  float l_press{};
  float l_press_sink_pt{};
  float l_w{};
  float l_h{};
  float2 l_half_ext{};
  float2 l_center{};
  float2 l_local{};
  float l_radius{};
  float l_sdf{};
  float l_body_cov{};
  float l_bevel{};
  float l_bevel_band{};
  float l_top_light{};
  float l_rim_sdf{};
  float l_rim_cov{};
  float3 l_ground{};
  float3 l_ink{};
  float3 l_muted{};
  float3 l_accent{};
  float3 l_base_fill{};
  float l_kind{};
  float l_morph{};
  float l_shimmer{};
  float l_border_a{};
  float l_brackets_on{};
  float3 l_surf{};
  float l_sweep_x{};
  float l_dist_x{};
  float l_band{};
  float2 l_icon_pt{};
  float l_icon_a{};
  float3 l_icon_col{};
  float l_br_a{};
  float l_ret_a{};
  float l_scan_y{};
  float l_laser_d{};
  float l_in_scan_x{};
  float l_laser_a{};
  float3 l_rim_col{};
  float3 l_final_rgb{};
  float l_alpha{};
  float3 l_premul{};
  if (((((l_pt.x < l_inst.y.x) || (l_pt.x > l_inst.y.z)) || (l_pt.y < l_inst.y.y)) || (l_pt.y > l_inst.y.w)))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_dpr = coax_p_clamp_f32(cx, l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_aa = coax_p_clamp_f32(cx, (0x1.b33334p-1f / l_dpr), 0x1.000000p-2f, 0x1.e66666p-1f);
  l_reduced = l_g.x.w;
  l_press = coax_p_clamp_f32(cx, l_inst.f4.z, 0.0f, 0x1.333334p0f);
  l_press_sink_pt = ((l_reduced >= 0x1.000000p-1f) ? 0.0f : (l_press * 0x1.800000p0f));
  l_w = coax_p_max_f32(cx, l_inst.x.z, 0x1.000000p1f);
  l_h = coax_p_max_f32(cx, l_inst.x.w, 0x1.000000p1f);
  l_half_ext = coax_p_v2(cx, (l_w * 0x1.000000p-1f), (l_h * 0x1.000000p-1f));
  l_center = coax_p_v2(cx, (l_inst.x.x + l_half_ext.x), ((l_inst.x.y + l_half_ext.y) + l_press_sink_pt));
  l_local = coax_p_v2_sub(cx, l_pt, l_center);
  l_radius = coax_p_clamp_f32(cx, l_inst.f4.x, 0.0f, coax_p_min_f32(cx, l_half_ext.x, l_half_ext.y));
  l_sdf = coax_p_ps_sd_round_box(cx, l_local, l_half_ext, l_radius);
  l_body_cov = (0x1.000000p0f - coax_p_smoothstep_f32(cx, (-l_aa), l_aa, l_sdf));
  if ((l_body_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(cx, 0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_bevel = coax_p_clamp_f32(cx, l_inst.f4.y, 0x1.000000p0f, 0x1.800000p3f);
  l_bevel_band = coax_p_saturate_f32(cx, (0x1.000000p0f + (l_sdf / l_bevel)));
  l_top_light = coax_p_saturate_f32(cx, ((-l_local.y) / coax_p_max_f32(cx, l_half_ext.y, 0x1.000000p0f)));
  l_rim_sdf = (abs((l_sdf + 0x1.800000p-1f)) - 0x1.4cccccp-1f);
  l_rim_cov = (0x1.000000p0f - coax_p_smoothstep_f32(cx, (-l_aa), l_aa, l_rim_sdf));
  l_ground = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.w.x), coax_p_saturate_f32(cx, l_g.w.y), coax_p_saturate_f32(cx, l_g.w.z));
  l_ink = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f4.x), coax_p_saturate_f32(cx, l_g.f4.y), coax_p_saturate_f32(cx, l_g.f4.z));
  l_muted = coax_p_v3(cx, coax_p_saturate_f32(cx, l_g.f5.x), coax_p_saturate_f32(cx, l_g.f5.y), coax_p_saturate_f32(cx, l_g.f5.z));
  l_accent = coax_p_v3(cx, coax_p_saturate_f32(cx, l_inst.w.x), coax_p_saturate_f32(cx, l_inst.w.y), coax_p_saturate_f32(cx, l_inst.w.z));
  l_base_fill = coax_p_v3(cx, coax_p_saturate_f32(cx, l_inst.z.x), coax_p_saturate_f32(cx, l_inst.z.y), coax_p_saturate_f32(cx, l_inst.z.z));
  l_kind = l_inst.f4.w;
  l_morph = coax_p_saturate_f32(cx, l_inst.f5.x);
  l_shimmer = coax_p_saturate_f32(cx, l_inst.f5.y);
  l_border_a = coax_p_saturate_f32(cx, l_inst.f5.z);
  l_brackets_on = coax_p_saturate_f32(cx, l_inst.f5.w);
  l_surf = coax_p_v3_lerp(cx, l_ground, l_base_fill, 0x1.c28f5cp-1f);
  l_surf = coax_p_v3_lerp(cx, l_surf, l_ink, ((l_top_light * 0x1.99999ap-5f) + (l_bevel_band * 0x1.47ae14p-5f)));
  l_surf = coax_p_v3_lerp(cx, l_surf, l_accent, (l_press * 0x1.1eb852p-3f));
  if ((l_kind < 0x1.000000p-1f))
  {
    if ((((l_shimmer > 0x1.47ae14p-7f) && (l_shimmer < 0x1.fae148p-1f)) && (l_reduced < 0x1.000000p-1f)))
    {
      l_sweep_x = coax_p_lerp_f32(cx, ((-l_half_ext.x) * 0x1.266666p0f), (l_half_ext.x * 0x1.266666p0f), l_shimmer);
      l_dist_x = ((l_local.x - l_sweep_x) / coax_p_max_f32(cx, (l_half_ext.x * 0x1.1eb852p-2f), 0x1.000000p0f));
      l_band = coax_p_saturate_f32(cx, (0x1.000000p0f - (l_dist_x * l_dist_x)));
      l_surf = coax_p_v3_lerp(cx, l_surf, l_accent, (l_band * 0x1.5c28f6p-2f));
    }
    if ((((l_h >= 0x1.200000p5f) && (l_h <= 0x1.500000p6f)) && (l_w >= 0x1.680000p7f)))
    {
      l_icon_pt = coax_p_v2(cx, (l_local.x - (l_half_ext.x - 0x1.800000p4f)), l_local.y);
      l_icon_a = coax_p_ps_copy_check_icon(cx, l_icon_pt, l_morph);
      l_icon_col = coax_p_v3_lerp(cx, l_muted, l_accent, l_morph);
      l_surf = coax_p_v3_lerp(cx, l_surf, l_icon_col, l_icon_a);
    }
  }
  else
  {
    if ((l_kind < 0x1.800000p0f))
    {
      l_surf = coax_p_v3_lerp(cx, l_surf, l_accent, (0x1.99999ap-4f + (0x1.1eb852p-3f * l_top_light)));
      if ((l_brackets_on >= 0x1.000000p-1f))
      {
        l_br_a = coax_p_ps_corner_brackets(cx, l_local, coax_p_v2(cx, (l_half_ext.x - 0x1.400000p2f), (l_half_ext.y - 0x1.400000p2f)), 0x1.800000p3f, 0x1.99999ap0f);
        l_surf = coax_p_v3_lerp(cx, l_surf, coax_p_v3_lerp(cx, l_accent, l_ink, 0x1.666666p-2f), (l_br_a * 0x1.b33334p-1f));
      }
    }
    else
    {
      if ((l_kind < 0x1.400000p1f))
      {
        l_surf = coax_p_v3_lerp(cx, l_surf, l_accent, (l_morph * 0x1.47ae14p-4f));
      }
      else
      {
        if (((l_kind >= 0x1.c00000p1f) && (l_kind < 0x1.200000p2f)))
        {
          l_ret_a = coax_p_ps_corner_brackets(cx, l_local, coax_p_v2(cx, (l_half_ext.x * 0x1.851eb8p-1f), (l_half_ext.y * 0x1.851eb8p-1f)), 0x1.600000p4f, 0x1.000000p1f);
          l_scan_y = coax_p_lerp_f32(cx, ((-l_half_ext.y) * 0x1.5c28f6p-1f), (l_half_ext.y * 0x1.5c28f6p-1f), l_morph);
          l_laser_d = abs((l_local.y - l_scan_y));
          l_in_scan_x = ((abs(l_local.x) < (l_half_ext.x * 0x1.7ae148p-1f)) ? 0x1.000000p0f : 0.0f);
          l_laser_a = ((0x1.000000p0f - coax_p_smoothstep_f32(cx, 0.0f, 0x1.c00000p1f, l_laser_d)) * l_in_scan_x);
          l_surf = coax_p_v3_lerp(cx, l_surf, l_accent, coax_p_max_f32(cx, (l_ret_a * 0x1.c28f5cp-1f), (l_laser_a * 0x1.19999ap-1f)));
        }
      }
    }
  }
  l_rim_col = coax_p_v3_lerp(cx, l_muted, l_accent, coax_p_saturate_f32(cx, ((0x1.ccccccp-2f + (0x1.ccccccp-2f * l_press)) + (0x1.666666p-2f * l_morph))));
  l_final_rgb = coax_p_v3_lerp(cx, l_surf, l_rim_col, coax_p_saturate_f32(cx, (l_rim_cov * l_border_a)));
  l_alpha = coax_p_saturate_f32(cx, (l_body_cov * coax_p_saturate_f32(cx, l_inst.z.w)));
  l_premul = coax_p_v3_scale(cx, l_final_rgb, l_alpha);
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
float coax_p_ps_sd_round_box(CoaxResources cx, float2 p_p, float2 p_b, float p_r) {
  float2 l_p = p_p;
  float2 l_b = p_b;
  float l_r = p_r;
  float l_qx{};
  float l_qy{};
  float l_out_d{};
  float l_in_d{};
  l_qx = ((abs(l_p.x) - l_b.x) + l_r);
  l_qy = ((abs(l_p.y) - l_b.y) + l_r);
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
float coax_p_lerp_f32(CoaxResources cx, float p_a, float p_b, float p_t) {
  float l_a = p_a;
  float l_b = p_b;
  float l_t = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
float coax_p_ps_copy_check_icon(CoaxResources cx, float2 p_local_pt, float p_morph) {
  float2 l_local_pt = p_local_pt;
  float l_morph = p_morph;
  float l_d_sq1{};
  float l_d_sq2{};
  float l_d_copy{};
  float l_d_c1{};
  float l_d_c2{};
  float l_d_check{};
  float l_copy_a{};
  float l_check_a{};
  l_d_sq1 = (abs(coax_p_ps_sd_round_box(cx, coax_p_v2_sub(cx, l_local_pt, coax_p_v2(cx, (-0x1.19999ap1f), 0x1.19999ap1f)), coax_p_v2(cx, 0x1.4cccccp2f, 0x1.4cccccp2f), 0x1.800000p0f)) - 0x1.ccccccp-1f);
  l_d_sq2 = (abs(coax_p_ps_sd_round_box(cx, coax_p_v2_sub(cx, l_local_pt, coax_p_v2(cx, 0x1.19999ap1f, (-0x1.19999ap1f))), coax_p_v2(cx, 0x1.4cccccp2f, 0x1.4cccccp2f), 0x1.800000p0f)) - 0x1.ccccccp-1f);
  l_d_copy = coax_p_min_f32(cx, l_d_sq1, l_d_sq2);
  l_d_c1 = (coax_p_ps_sd_segment(cx, l_local_pt, coax_p_v2(cx, (-0x1.800000p2f), 0x1.99999ap-2f), coax_p_v2(cx, (-0x1.666666p0f), 0x1.400000p2f)) - 0x1.400000p0f);
  l_d_c2 = (coax_p_ps_sd_segment(cx, l_local_pt, coax_p_v2(cx, (-0x1.666666p0f), 0x1.400000p2f), coax_p_v2(cx, 0x1.b33334p2f, (-0x1.19999ap2f))) - 0x1.400000p0f);
  l_d_check = coax_p_min_f32(cx, l_d_c1, l_d_c2);
  l_copy_a = ((0x1.000000p0f - coax_p_smoothstep_f32(cx, (-0x1.99999ap-1f), 0x1.99999ap-1f, l_d_copy)) * (0x1.000000p0f - coax_p_smoothstep_f32(cx, 0.0f, 0x1.ccccccp-2f, l_morph)));
  l_check_a = ((0x1.000000p0f - coax_p_smoothstep_f32(cx, (-0x1.99999ap-1f), 0x1.99999ap-1f, l_d_check)) * coax_p_smoothstep_f32(cx, 0x1.666666p-2f, 0x1.b33334p-1f, l_morph));
  return coax_p_max_f32(cx, l_copy_a, l_check_a);
}
float coax_p_ps_corner_brackets(CoaxResources cx, float2 p_local_pt, float2 p_half_ext, float p_arm_pt, float p_thick_pt) {
  float2 l_local_pt = p_local_pt;
  float2 l_half_ext = p_half_ext;
  float l_arm_pt = p_arm_pt;
  float l_thick_pt = p_thick_pt;
  float l_qx{};
  float l_qy{};
  float l_in_y{};
  float l_in_x{};
  float l_vert_a{};
  float l_horz_a{};
  l_qx = abs(l_local_pt.x);
  l_qy = abs(l_local_pt.y);
  l_in_y = (((l_qy >= (l_half_ext.y - l_arm_pt)) && (l_qy <= (l_half_ext.y + l_thick_pt))) ? 0x1.000000p0f : 0.0f);
  l_in_x = (((l_qx >= (l_half_ext.x - l_arm_pt)) && (l_qx <= (l_half_ext.x + l_thick_pt))) ? 0x1.000000p0f : 0.0f);
  l_vert_a = ((0x1.000000p0f - coax_p_smoothstep_f32(cx, 0.0f, l_thick_pt, abs((l_qx - l_half_ext.x)))) * l_in_y);
  l_horz_a = ((0x1.000000p0f - coax_p_smoothstep_f32(cx, 0.0f, l_thick_pt, abs((l_qy - l_half_ext.y)))) * l_in_x);
  return coax_p_max_f32(cx, l_vert_a, l_horz_a);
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
float coax_p_ps_sd_segment(CoaxResources cx, float2 p_p, float2 p_a, float2 p_b) {
  float2 l_p = p_p;
  float2 l_a = p_a;
  float2 l_b = p_b;
  float2 l_pa{};
  float2 l_ba{};
  float l_denom{};
  float l_h{};
  l_pa = coax_p_v2_sub(cx, l_p, l_a);
  l_ba = coax_p_v2_sub(cx, l_b, l_a);
  l_denom = coax_p_max_f32(cx, dot(l_ba, l_ba), 0x1.0c6f7ap-20f);
  l_h = coax_p_clamp_f32(cx, (dot(l_pa, l_ba) / l_denom), 0.0f, 0x1.000000p0f);
  return coax_p_v2_len(cx, coax_p_v2_sub(cx, l_pa, coax_p_v2_scale(cx, l_ba, l_h)));
}
float2 coax_p_v2_scale(CoaxResources cx, float2 p_a, float p_s) {
  float2 l_a = p_a;
  float l_s = p_s;
  return float2((l_a.x * l_s), (l_a.y * l_s));
}
vertex coax_io_12 pair_slab_vs(uint coax_vid [[vertex_id]], uint coax_iid [[instance_id]], CoaxResources cx) {
  auto coax_r = coax_p_pair_slab_vs(cx, coax_vid, coax_iid);
  return coax_io_12{coax_r.x, coax_r.y};
}
fragment float4 pair_slab_fs(coax_io_12 coax_in [[stage_in]], CoaxResources cx) {
  auto coax_r = coax_p_pair_slab_fs(cx, coax_t12{coax_in.x, coax_in.y});
  return coax_r;
}
