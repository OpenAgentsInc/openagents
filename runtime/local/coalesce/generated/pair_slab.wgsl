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
fn coax_p_pair_slab_vs(p_vid: u32, p_iid: u32) -> coax_t12 {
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
  l_c = coax_p_ps_quad_corner(l_vid);
  l_pad = 0x1.800000p1f;
  l_px = ((l_inst.x.x - l_pad) + (l_c.x * (l_inst.x.z + (l_pad * 0x1.000000p1f))));
  l_py = ((l_inst.x.y - l_pad) + (l_c.y * (l_inst.x.w + (l_pad * 0x1.000000p1f))));
  l_ndc = coax_p_screen_pt_to_ndc(coax_p_v2(l_px, l_py), coax_p_v2(l_vw_pt, l_vh_pt));
  return coax_t12(coax_p_v4(l_ndc.x, l_ndc.y, 0.0f, 0x1.000000p0f), coax_p_v4(l_px, l_py, f32(l_iid), l_inst.f4.w));
}
fn coax_p_pair_slab_fs(p_vin: coax_t12) -> vec4f {
  let l_vin: coax_t12 = p_vin;
  var l_z0: u32;
  var l_idx: u32;
  if ((l_vin.y.z < 0.0f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_z0 = 0u;
  l_idx = u32((l_vin.y.z + 0x1.000000p-1f));
  return coax_p_ps_eval_fragment(coax_p_v2(l_vin.y.x, l_vin.y.y), globals[l_z0], instances[l_idx]);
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
fn coax_p_ps_quad_corner(p_vid: u32) -> vec2f {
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
fn coax_p_ps_eval_fragment(p_pt: vec2f, p_g: coax_t7, p_inst: coax_t9) -> vec4f {
  let l_pt: vec2f = p_pt;
  let l_g: coax_t7 = p_g;
  let l_inst: coax_t9 = p_inst;
  var l_dpr: f32;
  var l_aa: f32;
  var l_reduced: f32;
  var l_press: f32;
  var l_press_sink_pt: f32;
  var l_w: f32;
  var l_h: f32;
  var l_half_ext: vec2f;
  var l_center: vec2f;
  var l_local: vec2f;
  var l_radius: f32;
  var l_sdf: f32;
  var l_body_cov: f32;
  var l_bevel: f32;
  var l_bevel_band: f32;
  var l_top_light: f32;
  var l_rim_sdf: f32;
  var l_rim_cov: f32;
  var l_ground: vec3f;
  var l_ink: vec3f;
  var l_muted: vec3f;
  var l_accent: vec3f;
  var l_base_fill: vec3f;
  var l_kind: f32;
  var l_morph: f32;
  var l_shimmer: f32;
  var l_border_a: f32;
  var l_brackets_on: f32;
  var l_surf: vec3f;
  var l_sweep_x: f32;
  var l_dist_x: f32;
  var l_band: f32;
  var l_icon_pt: vec2f;
  var l_icon_a: f32;
  var l_icon_col: vec3f;
  var l_br_a: f32;
  var l_ret_a: f32;
  var l_scan_y: f32;
  var l_laser_d: f32;
  var l_in_scan_x: f32;
  var l_laser_a: f32;
  var l_rim_col: vec3f;
  var l_final_rgb: vec3f;
  var l_alpha: f32;
  var l_premul: vec3f;
  if (((((l_pt.x < l_inst.y.x) || (l_pt.x > l_inst.y.z)) || (l_pt.y < l_inst.y.y)) || (l_pt.y > l_inst.y.w)))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_aa = coax_p_clamp_f32((0x1.b33334p-1f / l_dpr), 0x1.000000p-2f, 0x1.e66666p-1f);
  l_reduced = l_g.x.w;
  l_press = coax_p_clamp_f32(l_inst.f4.z, 0.0f, 0x1.333334p0f);
  l_press_sink_pt = select((l_press * 0x1.800000p0f), 0.0f, (l_reduced >= 0x1.000000p-1f));
  l_w = coax_p_max_f32(l_inst.x.z, 0x1.000000p1f);
  l_h = coax_p_max_f32(l_inst.x.w, 0x1.000000p1f);
  l_half_ext = coax_p_v2((l_w * 0x1.000000p-1f), (l_h * 0x1.000000p-1f));
  l_center = coax_p_v2((l_inst.x.x + l_half_ext.x), ((l_inst.x.y + l_half_ext.y) + l_press_sink_pt));
  l_local = coax_p_v2_sub(l_pt, l_center);
  l_radius = coax_p_clamp_f32(l_inst.f4.x, 0.0f, coax_p_min_f32(l_half_ext.x, l_half_ext.y));
  l_sdf = coax_p_ps_sd_round_box(l_local, l_half_ext, l_radius);
  l_body_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_sdf));
  if ((l_body_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_bevel = coax_p_clamp_f32(l_inst.f4.y, 0x1.000000p0f, 0x1.800000p3f);
  l_bevel_band = coax_p_saturate_f32((0x1.000000p0f + (l_sdf / l_bevel)));
  l_top_light = coax_p_saturate_f32(((-l_local.y) / coax_p_max_f32(l_half_ext.y, 0x1.000000p0f)));
  l_rim_sdf = (abs((l_sdf + 0x1.800000p-1f)) - 0x1.4cccccp-1f);
  l_rim_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_rim_sdf));
  l_ground = coax_p_v3(coax_p_saturate_f32(l_g.w.x), coax_p_saturate_f32(l_g.w.y), coax_p_saturate_f32(l_g.w.z));
  l_ink = coax_p_v3(coax_p_saturate_f32(l_g.f4.x), coax_p_saturate_f32(l_g.f4.y), coax_p_saturate_f32(l_g.f4.z));
  l_muted = coax_p_v3(coax_p_saturate_f32(l_g.f5.x), coax_p_saturate_f32(l_g.f5.y), coax_p_saturate_f32(l_g.f5.z));
  l_accent = coax_p_v3(coax_p_saturate_f32(l_inst.w.x), coax_p_saturate_f32(l_inst.w.y), coax_p_saturate_f32(l_inst.w.z));
  l_base_fill = coax_p_v3(coax_p_saturate_f32(l_inst.z.x), coax_p_saturate_f32(l_inst.z.y), coax_p_saturate_f32(l_inst.z.z));
  l_kind = l_inst.f4.w;
  l_morph = coax_p_saturate_f32(l_inst.f5.x);
  l_shimmer = coax_p_saturate_f32(l_inst.f5.y);
  l_border_a = coax_p_saturate_f32(l_inst.f5.z);
  l_brackets_on = coax_p_saturate_f32(l_inst.f5.w);
  l_surf = coax_p_v3_lerp(l_ground, l_base_fill, 0x1.c28f5cp-1f);
  l_surf = coax_p_v3_lerp(l_surf, l_ink, ((l_top_light * 0x1.99999ap-5f) + (l_bevel_band * 0x1.47ae14p-5f)));
  l_surf = coax_p_v3_lerp(l_surf, l_accent, (l_press * 0x1.1eb852p-3f));
  if ((l_kind < 0x1.000000p-1f))
  {
    if ((((l_shimmer > 0x1.47ae14p-7f) && (l_shimmer < 0x1.fae148p-1f)) && (l_reduced < 0x1.000000p-1f)))
    {
      l_sweep_x = coax_p_lerp_f32(((-l_half_ext.x) * 0x1.266666p0f), (l_half_ext.x * 0x1.266666p0f), l_shimmer);
      l_dist_x = ((l_local.x - l_sweep_x) / coax_p_max_f32((l_half_ext.x * 0x1.1eb852p-2f), 0x1.000000p0f));
      l_band = coax_p_saturate_f32((0x1.000000p0f - (l_dist_x * l_dist_x)));
      l_surf = coax_p_v3_lerp(l_surf, l_accent, (l_band * 0x1.5c28f6p-2f));
    }
    if ((((l_h >= 0x1.200000p5f) && (l_h <= 0x1.500000p6f)) && (l_w >= 0x1.680000p7f)))
    {
      l_icon_pt = coax_p_v2((l_local.x - (l_half_ext.x - 0x1.800000p4f)), l_local.y);
      l_icon_a = coax_p_ps_copy_check_icon(l_icon_pt, l_morph);
      l_icon_col = coax_p_v3_lerp(l_muted, l_accent, l_morph);
      l_surf = coax_p_v3_lerp(l_surf, l_icon_col, l_icon_a);
    }
  }
  else
  {
    if ((l_kind < 0x1.800000p0f))
    {
      l_surf = coax_p_v3_lerp(l_surf, l_accent, (0x1.99999ap-4f + (0x1.1eb852p-3f * l_top_light)));
      if ((l_brackets_on >= 0x1.000000p-1f))
      {
        l_br_a = coax_p_ps_corner_brackets(l_local, coax_p_v2((l_half_ext.x - 0x1.400000p2f), (l_half_ext.y - 0x1.400000p2f)), 0x1.800000p3f, 0x1.99999ap0f);
        l_surf = coax_p_v3_lerp(l_surf, coax_p_v3_lerp(l_accent, l_ink, 0x1.666666p-2f), (l_br_a * 0x1.b33334p-1f));
      }
    }
    else
    {
      if ((l_kind < 0x1.400000p1f))
      {
        l_surf = coax_p_v3_lerp(l_surf, l_accent, (l_morph * 0x1.47ae14p-4f));
      }
      else
      {
        if (((l_kind >= 0x1.c00000p1f) && (l_kind < 0x1.200000p2f)))
        {
          l_ret_a = coax_p_ps_corner_brackets(l_local, coax_p_v2((l_half_ext.x * 0x1.851eb8p-1f), (l_half_ext.y * 0x1.851eb8p-1f)), 0x1.600000p4f, 0x1.000000p1f);
          l_scan_y = coax_p_lerp_f32(((-l_half_ext.y) * 0x1.5c28f6p-1f), (l_half_ext.y * 0x1.5c28f6p-1f), l_morph);
          l_laser_d = abs((l_local.y - l_scan_y));
          l_in_scan_x = select(0.0f, 0x1.000000p0f, (abs(l_local.x) < (l_half_ext.x * 0x1.7ae148p-1f)));
          l_laser_a = ((0x1.000000p0f - coax_p_smoothstep_f32(0.0f, 0x1.c00000p1f, l_laser_d)) * l_in_scan_x);
          l_surf = coax_p_v3_lerp(l_surf, l_accent, coax_p_max_f32((l_ret_a * 0x1.c28f5cp-1f), (l_laser_a * 0x1.19999ap-1f)));
        }
      }
    }
  }
  l_rim_col = coax_p_v3_lerp(l_muted, l_accent, coax_p_saturate_f32(((0x1.ccccccp-2f + (0x1.ccccccp-2f * l_press)) + (0x1.666666p-2f * l_morph))));
  l_final_rgb = coax_p_v3_lerp(l_surf, l_rim_col, coax_p_saturate_f32((l_rim_cov * l_border_a)));
  l_alpha = coax_p_saturate_f32((l_body_cov * coax_p_saturate_f32(l_inst.z.w)));
  l_premul = coax_p_v3_scale(l_final_rgb, l_alpha);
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
fn coax_p_ps_sd_round_box(p_p: vec2f, p_b: vec2f, p_r: f32) -> f32 {
  let l_p: vec2f = p_p;
  let l_b: vec2f = p_b;
  let l_r: f32 = p_r;
  var l_qx: f32;
  var l_qy: f32;
  var l_out_d: f32;
  var l_in_d: f32;
  l_qx = ((abs(l_p.x) - l_b.x) + l_r);
  l_qy = ((abs(l_p.y) - l_b.y) + l_r);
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
fn coax_p_lerp_f32(p_a: f32, p_b: f32, p_t: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  let l_t: f32 = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
fn coax_p_ps_copy_check_icon(p_local_pt: vec2f, p_morph: f32) -> f32 {
  let l_local_pt: vec2f = p_local_pt;
  let l_morph: f32 = p_morph;
  var l_d_sq1: f32;
  var l_d_sq2: f32;
  var l_d_copy: f32;
  var l_d_c1: f32;
  var l_d_c2: f32;
  var l_d_check: f32;
  var l_copy_a: f32;
  var l_check_a: f32;
  l_d_sq1 = (abs(coax_p_ps_sd_round_box(coax_p_v2_sub(l_local_pt, coax_p_v2((-0x1.19999ap1f), 0x1.19999ap1f)), coax_p_v2(0x1.4cccccp2f, 0x1.4cccccp2f), 0x1.800000p0f)) - 0x1.ccccccp-1f);
  l_d_sq2 = (abs(coax_p_ps_sd_round_box(coax_p_v2_sub(l_local_pt, coax_p_v2(0x1.19999ap1f, (-0x1.19999ap1f))), coax_p_v2(0x1.4cccccp2f, 0x1.4cccccp2f), 0x1.800000p0f)) - 0x1.ccccccp-1f);
  l_d_copy = coax_p_min_f32(l_d_sq1, l_d_sq2);
  l_d_c1 = (coax_p_ps_sd_segment(l_local_pt, coax_p_v2((-0x1.800000p2f), 0x1.99999ap-2f), coax_p_v2((-0x1.666666p0f), 0x1.400000p2f)) - 0x1.400000p0f);
  l_d_c2 = (coax_p_ps_sd_segment(l_local_pt, coax_p_v2((-0x1.666666p0f), 0x1.400000p2f), coax_p_v2(0x1.b33334p2f, (-0x1.19999ap2f))) - 0x1.400000p0f);
  l_d_check = coax_p_min_f32(l_d_c1, l_d_c2);
  l_copy_a = ((0x1.000000p0f - coax_p_smoothstep_f32((-0x1.99999ap-1f), 0x1.99999ap-1f, l_d_copy)) * (0x1.000000p0f - coax_p_smoothstep_f32(0.0f, 0x1.ccccccp-2f, l_morph)));
  l_check_a = ((0x1.000000p0f - coax_p_smoothstep_f32((-0x1.99999ap-1f), 0x1.99999ap-1f, l_d_check)) * coax_p_smoothstep_f32(0x1.666666p-2f, 0x1.b33334p-1f, l_morph));
  return coax_p_max_f32(l_copy_a, l_check_a);
}
fn coax_p_ps_corner_brackets(p_local_pt: vec2f, p_half_ext: vec2f, p_arm_pt: f32, p_thick_pt: f32) -> f32 {
  let l_local_pt: vec2f = p_local_pt;
  let l_half_ext: vec2f = p_half_ext;
  let l_arm_pt: f32 = p_arm_pt;
  let l_thick_pt: f32 = p_thick_pt;
  var l_qx: f32;
  var l_qy: f32;
  var l_in_y: f32;
  var l_in_x: f32;
  var l_vert_a: f32;
  var l_horz_a: f32;
  l_qx = abs(l_local_pt.x);
  l_qy = abs(l_local_pt.y);
  l_in_y = select(0.0f, 0x1.000000p0f, ((l_qy >= (l_half_ext.y - l_arm_pt)) && (l_qy <= (l_half_ext.y + l_thick_pt))));
  l_in_x = select(0.0f, 0x1.000000p0f, ((l_qx >= (l_half_ext.x - l_arm_pt)) && (l_qx <= (l_half_ext.x + l_thick_pt))));
  l_vert_a = ((0x1.000000p0f - coax_p_smoothstep_f32(0.0f, l_thick_pt, abs((l_qx - l_half_ext.x)))) * l_in_y);
  l_horz_a = ((0x1.000000p0f - coax_p_smoothstep_f32(0.0f, l_thick_pt, abs((l_qy - l_half_ext.y)))) * l_in_x);
  return coax_p_max_f32(l_vert_a, l_horz_a);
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
fn coax_p_ps_sd_segment(p_p: vec2f, p_a: vec2f, p_b: vec2f) -> f32 {
  let l_p: vec2f = p_p;
  let l_a: vec2f = p_a;
  let l_b: vec2f = p_b;
  var l_pa: vec2f;
  var l_ba: vec2f;
  var l_denom: f32;
  var l_h: f32;
  l_pa = coax_p_v2_sub(l_p, l_a);
  l_ba = coax_p_v2_sub(l_b, l_a);
  l_denom = coax_p_max_f32(dot(l_ba, l_ba), 0x1.0c6f7ap-20f);
  l_h = coax_p_clamp_f32((dot(l_pa, l_ba) / l_denom), 0.0f, 0x1.000000p0f);
  return coax_p_v2_len(coax_p_v2_sub(l_pa, coax_p_v2_scale(l_ba, l_h)));
}
fn coax_p_v2_scale(p_a: vec2f, p_s: f32) -> vec2f {
  let l_a: vec2f = p_a;
  let l_s: f32 = p_s;
  return vec2f((l_a.x * l_s), (l_a.y * l_s));
}
@vertex
fn pair_slab_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_12 {
  let coax_r = coax_p_pair_slab_vs(coax_vid, coax_iid);
  return coax_io_12(coax_r.x, coax_r.y);
}
@fragment
fn pair_slab_fs(coax_in: coax_io_12) -> @location(0) vec4f {
  let coax_r = coax_p_pair_slab_fs(coax_t12(coax_in.x, coax_in.y));
  return coax_r;
}
