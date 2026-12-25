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
}
struct coax_t11 {
  x: vec4f,
  y: vec4f,
  z: vec4f,
}
struct coax_t13 {
  x: vec4f,
  y: vec4f,
}
struct coax_io_13 {
  @builtin(position) x: vec4f,
  @location(0) y: vec4f,
}
@group(0) @binding(0) var<uniform> globals: coax_t7;
@group(0) @binding(1) var<uniform> layer: coax_t9;
@group(0) @binding(2) var<storage, read> instances: array<coax_t11>;
fn coax_p_graph_vs(p_vid: u32, p_iid: u32) -> coax_t13 {
  let l_vid: u32 = p_vid;
  let l_iid: u32 = p_iid;
  var l_lu: coax_t9;
  var l_count: i32;
  var l_idx: i32;
  var l_inst: coax_t11;
  var l_bounds: vec4f;
  var l_vw: f32;
  var l_vh: f32;
  var l_sx: f32;
  var l_sy: f32;
  var l_zoom: f32;
  var l_min_vx: f32;
  var l_min_vy: f32;
  var l_max_vx: f32;
  var l_max_vy: f32;
  var l_corner_x: f32;
  var l_corner_y: f32;
  var l_gx: f32;
  var l_gy: f32;
  var l_vx: f32;
  var l_vy: f32;
  var l_ndc_x: f32;
  var l_ndc_y: f32;
  _ = globals.x.x;
  l_lu = layer;
  l_count = i32(arrayLength(&instances));
  l_idx = i32(l_iid);
  if (((l_idx < 0i) || (l_idx >= l_count)))
  {
    return coax_t13(coax_p_v4(0x1.000000p1f, 0x1.000000p1f, 0.0f, 0x1.000000p0f), coax_p_v4(0.0f, 0.0f, (-0x1.000000p0f), 0.0f));
  }
  l_inst = instances[l_idx];
  l_bounds = coax_p_graph_instance_bounds(l_inst);
  l_vw = coax_p_max_f32(l_lu.x.x, 0x1.000000p0f);
  l_vh = coax_p_max_f32(l_lu.x.y, 0x1.000000p0f);
  l_sx = l_lu.x.z;
  l_sy = l_lu.x.w;
  l_zoom = coax_p_clamp_f32(select(0x1.000000p0f, l_lu.y.x, (l_lu.y.x > 0.0f)), 0x1.99999ap-5f, 0x1.000000p3f);
  l_min_vx = ((l_bounds.x - l_sx) * l_zoom);
  l_min_vy = ((l_bounds.y - l_sy) * l_zoom);
  l_max_vx = ((l_bounds.z - l_sx) * l_zoom);
  l_max_vy = ((l_bounds.w - l_sy) * l_zoom);
  if (((((l_max_vx < 0.0f) || (l_min_vx > l_vw)) || (l_max_vy < 0.0f)) || (l_min_vy > l_vh)))
  {
    return coax_t13(coax_p_v4(0x1.000000p1f, 0x1.000000p1f, 0.0f, 0x1.000000p0f), coax_p_v4(0.0f, 0.0f, (-0x1.000000p0f), l_inst.z.x));
  }
  l_corner_x = select(0.0f, 0x1.000000p0f, (((l_vid == 1u) || (l_vid == 4u)) || (l_vid == 5u)));
  l_corner_y = select(0.0f, 0x1.000000p0f, (((l_vid == 2u) || (l_vid == 3u)) || (l_vid == 5u)));
  l_gx = coax_p_lerp_f32(l_bounds.x, l_bounds.z, l_corner_x);
  l_gy = coax_p_lerp_f32(l_bounds.y, l_bounds.w, l_corner_y);
  l_vx = coax_p_lerp_f32(l_min_vx, l_max_vx, l_corner_x);
  l_vy = coax_p_lerp_f32(l_min_vy, l_max_vy, l_corner_y);
  l_ndc_x = (((l_vx / l_vw) * 0x1.000000p1f) - 0x1.000000p0f);
  l_ndc_y = (0x1.000000p0f - ((l_vy / l_vh) * 0x1.000000p1f));
  return coax_t13(coax_p_v4(l_ndc_x, l_ndc_y, 0.0f, 0x1.000000p0f), coax_p_v4(l_gx, l_gy, f32(l_iid), l_inst.z.x));
}
fn coax_p_graph_fs(p_vin: coax_t13) -> vec4f {
  let l_vin: coax_t13 = p_vin;
  var l_idx: i32;
  _ = layer.x.x;
  if ((l_vin.y.z < (-0x1.000000p-1f)))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_idx = i32(floor((l_vin.y.z + 0x1.000000p-1f)));
  if (((l_idx < 0i) || (l_idx >= i32(arrayLength(&instances)))))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  return coax_p_graph_eval_instance(coax_p_v2(l_vin.y.x, l_vin.y.y), globals, instances[l_idx]);
}
fn coax_p_v4(p_x: f32, p_y: f32, p_z: f32, p_w: f32) -> vec4f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  let l_z: f32 = p_z;
  let l_w: f32 = p_w;
  return vec4f(l_x, l_y, l_z, l_w);
}
fn coax_p_graph_instance_bounds(p_inst: coax_t11) -> vec4f {
  let l_inst: coax_t11 = p_inst;
  var l_kind: f32;
  var l_sw: f32;
  var l_pad: f32;
  var l_min_x: f32;
  var l_min_y: f32;
  var l_max_x: f32;
  var l_max_y: f32;
  var l_r: f32;
  var l_w: f32;
  var l_h: f32;
  var l_hr: f32;
  l_kind = l_inst.z.x;
  l_sw = coax_p_graph_stroke_width(l_inst.z.z);
  l_pad = (l_sw + 0x1.c00000p1f);
  if ((l_kind < 0x1.000000p-1f))
  {
    l_min_x = (coax_p_min_f32(coax_p_min_f32(l_inst.x.x, l_inst.x.z), coax_p_min_f32(l_inst.y.x, l_inst.y.z)) - l_pad);
    l_min_y = (coax_p_min_f32(coax_p_min_f32(l_inst.x.y, l_inst.x.w), coax_p_min_f32(l_inst.y.y, l_inst.y.w)) - l_pad);
    l_max_x = (coax_p_max_f32(coax_p_max_f32(l_inst.x.x, l_inst.x.z), coax_p_max_f32(l_inst.y.x, l_inst.y.z)) + l_pad);
    l_max_y = (coax_p_max_f32(coax_p_max_f32(l_inst.x.y, l_inst.x.w), coax_p_max_f32(l_inst.y.y, l_inst.y.w)) + l_pad);
    return coax_p_v4(l_min_x, l_min_y, l_max_x, l_max_y);
  }
  if ((l_kind < 0x1.800000p0f))
  {
    l_r = (coax_p_max_f32(l_inst.x.z, 0x1.000000p0f) + l_pad);
    return coax_p_v4((l_inst.x.x - l_r), (l_inst.x.y - l_r), (l_inst.x.x + l_r), (l_inst.x.y + l_r));
  }
  if ((l_kind < 0x1.400000p1f))
  {
    l_w = coax_p_max_f32(l_inst.x.z, 0x1.000000p1f);
    l_h = coax_p_max_f32(l_inst.x.w, 0x1.000000p1f);
    return coax_p_v4((l_inst.x.x - l_pad), (l_inst.x.y - l_pad), ((l_inst.x.x + l_w) + l_pad), ((l_inst.x.y + l_h) + l_pad));
  }
  l_hr = (coax_p_max_f32(l_inst.x.z, 0x1.000000p1f) + 0x1.000000p2f);
  return coax_p_v4((l_inst.x.x - l_hr), (l_inst.x.y - l_hr), (l_inst.x.x + l_hr), (l_inst.x.y + l_hr));
}
fn coax_p_max_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a > l_b));
}
fn coax_p_clamp_f32(p_x: f32, p_lo: f32, p_hi: f32) -> f32 {
  let l_x: f32 = p_x;
  let l_lo: f32 = p_lo;
  let l_hi: f32 = p_hi;
  return coax_p_min_f32(coax_p_max_f32(l_x, l_lo), l_hi);
}
fn coax_p_lerp_f32(p_a: f32, p_b: f32, p_t: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  let l_t: f32 = p_t;
  return (l_a + ((l_b - l_a) * l_t));
}
fn coax_p_v2(p_x: f32, p_y: f32) -> vec2f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  return vec2f(l_x, l_y);
}
fn coax_p_graph_eval_instance(p_pt: vec2f, p_g: coax_t7, p_inst: coax_t11) -> vec4f {
  let l_pt: vec2f = p_pt;
  let l_g: coax_t7 = p_g;
  let l_inst: coax_t11 = p_inst;
  var l_kind: f32;
  var l_tone: vec4f;
  var l_sw: f32;
  var l_style_mode: f32;
  var l_dim: f32;
  var l_dpr: f32;
  var l_aa: f32;
  var l_reduced: f32;
  var l_time_s: f32;
  var l_base_rgb: vec3f;
  var l_cov: f32;
  var l_da: vec2f;
  var l_edge_sdf: f32;
  var l_line_cov: f32;
  var l_dash_gain: f32;
  var l_cycle: f32;
  var l_frac_c: f32;
  var l_phase: f32;
  var l_wave: f32;
  var l_center: vec2f;
  var l_radius: f32;
  var l_inner_mode: f32;
  var l_delta: vec2f;
  var l_dist: f32;
  var l_dot_sdf: f32;
  var l_ring_sdf: f32;
  var l_ring_cov: f32;
  var l_arc_gain: f32;
  var l_dir: vec2f;
  var l_theta: f32;
  var l_notch_dir: vec2f;
  var l_align: f32;
  var l_core_fill: f32;
  var l_w: f32;
  var l_h: f32;
  var l_half_ext: vec2f;
  var l_box_center: vec2f;
  var l_box_sdf: f32;
  var l_border_sdf: f32;
  var l_border_cov: f32;
  var l_inside_cov: f32;
  var l_fill_alpha: f32;
  var l_ground_rgb: vec3f;
  var l_surf_rgb: vec3f;
  var l_total_a: f32;
  var l_mix_t: f32;
  var l_mixed_rgb: vec3f;
  var l_premul_box: vec3f;
  var l_center_51: vec2f;
  var l_radius_52: f32;
  var l_dist_53: f32;
  var l_halo_ring: f32;
  var l_halo_glow: f32;
  var l_alpha: f32;
  var l_premul: vec3f;
  l_kind = l_inst.z.x;
  l_tone = coax_p_graph_resolve_tone(l_g, l_inst.z.y);
  l_sw = coax_p_graph_stroke_width(l_inst.z.z);
  l_style_mode = coax_p_graph_style_mode(l_inst.z.z);
  l_dim = coax_p_clamp_f32(l_inst.z.w, 0.0f, 0x1.000000p0f);
  if ((l_dim <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_dpr = coax_p_clamp_f32(l_g.x.z, 0x1.000000p0f, 0x1.000000p2f);
  l_aa = coax_p_clamp_f32((0x1.b33334p-1f / l_dpr), 0x1.000000p-2f, 0x1.e66666p-1f);
  l_reduced = l_g.x.w;
  l_time_s = l_g.y.x;
  l_base_rgb = coax_p_v3(l_tone.x, l_tone.y, l_tone.z);
  l_cov = 0.0f;
  if ((l_kind < 0x1.000000p-1f))
  {
    l_da = coax_p_graph_bezier_dist_and_arc(l_pt, coax_p_v2(l_inst.x.x, l_inst.x.y), coax_p_v2(l_inst.x.z, l_inst.x.w), coax_p_v2(l_inst.y.x, l_inst.y.y), coax_p_v2(l_inst.y.z, l_inst.y.w));
    l_edge_sdf = (l_da.x - (l_sw * 0x1.000000p-1f));
    l_line_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_edge_sdf));
    l_dash_gain = 0x1.000000p0f;
    if ((l_style_mode >= 0x1.800000p0f))
    {
      l_cycle = (l_da.y * 0x1.249248p-3f);
      l_frac_c = (l_cycle - floor(l_cycle));
      l_dash_gain = (0x1.000000p0f - coax_p_smoothstep_f32(0x1.99999ap-2f, 0x1.0a3d70p-1f, l_frac_c));
    }
    else
    {
      if (((l_style_mode >= 0x1.000000p-1f) && (l_reduced < 0x1.000000p-1f)))
      {
        l_phase = ((l_da.y * 0x1.333334p-4f) - (l_time_s * 0x1.19999ap1f));
        l_wave = (0x1.3d70a4p-1f + (0x1.851eb8p-2f * sin((l_phase * 0x1.921fb4p2f))));
        l_dash_gain = l_wave;
      }
    }
    l_cov = ((l_line_cov * l_dash_gain) * l_tone.w);
  }
  else
  {
    if ((l_kind < 0x1.800000p0f))
    {
      l_center = coax_p_v2(l_inst.x.x, l_inst.x.y);
      l_radius = coax_p_max_f32(l_inst.x.z, 0x1.800000p0f);
      l_inner_mode = l_inst.x.w;
      l_delta = coax_p_v2_sub(l_pt, l_center);
      l_dist = coax_p_v2_len(l_delta);
      if (((l_inner_mode >= 0x1.000000p-1f) && (l_inner_mode < 0x1.800000p0f)))
      {
        l_dot_sdf = (l_dist - l_radius);
        l_cov = ((0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_dot_sdf)) * l_tone.w);
      }
      else
      {
        l_ring_sdf = (abs((l_dist - l_radius)) - (l_sw * 0x1.000000p-1f));
        l_ring_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_ring_sdf));
        l_arc_gain = 0x1.000000p0f;
        if (((l_inst.y.x >= 0x1.000000p-1f) && (l_reduced < 0x1.000000p-1f)))
        {
          l_dir = coax_p_graph_v2_norm(l_delta);
          l_theta = ((l_time_s * 0x1.666666p1f) + l_inst.y.y);
          l_notch_dir = coax_p_v2(cos(l_theta), sin(l_theta));
          l_align = dot(l_dir, l_notch_dir);
          l_arc_gain = (0x1.000000p0f - coax_p_smoothstep_f32(0x1.3d70a4p-1f, 0x1.b851ecp-1f, l_align));
        }
        l_core_fill = select(0.0f, ((0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, (l_dist - (l_radius * 0x1.5c28f6p-2f)))) * 0x1.b33334p-1f), (l_inner_mode >= 0x1.800000p0f));
        l_cov = (coax_p_max_f32((l_ring_cov * l_arc_gain), l_core_fill) * l_tone.w);
      }
    }
    else
    {
      if ((l_kind < 0x1.400000p1f))
      {
        l_w = coax_p_max_f32(l_inst.x.z, 0x1.000000p1f);
        l_h = coax_p_max_f32(l_inst.x.w, 0x1.000000p1f);
        l_half_ext = coax_p_v2((l_w * 0x1.000000p-1f), (l_h * 0x1.000000p-1f));
        l_box_center = coax_p_v2((l_inst.x.x + l_half_ext.x), (l_inst.x.y + l_half_ext.y));
        l_box_sdf = coax_p_graph_rounded_box_sdf(l_pt, l_box_center, l_half_ext, l_inst.y.x);
        l_border_sdf = (abs(l_box_sdf) - (l_sw * 0x1.000000p-1f));
        l_border_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_border_sdf));
        l_inside_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-l_aa), l_aa, l_box_sdf));
        l_fill_alpha = select(0x1.47ae14p-5f, 0x1.99999ap-4f, (l_inst.y.y >= 0x1.000000p-1f));
        l_ground_rgb = coax_p_v3(coax_p_saturate_f32(l_g.w.x), coax_p_saturate_f32(l_g.w.y), coax_p_saturate_f32(l_g.w.z));
        l_surf_rgb = coax_p_v3_lerp(l_ground_rgb, l_base_rgb, 0x1.47ae14p-3f);
        l_total_a = coax_p_saturate_f32((coax_p_max_f32((l_border_cov * l_tone.w), (l_inside_cov * l_fill_alpha)) * l_dim));
        if ((l_total_a <= 0x1.a36e2ep-14f))
        {
          return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
        }
        l_mix_t = coax_p_saturate_f32(((l_border_cov * l_tone.w) / coax_p_max_f32(l_total_a, 0x1.a36e2ep-14f)));
        l_mixed_rgb = coax_p_v3_lerp(l_surf_rgb, l_base_rgb, l_mix_t);
        l_premul_box = coax_p_v3_scale(l_mixed_rgb, l_total_a);
        return coax_p_v4(coax_p_clamp_f32(l_premul_box.x, 0.0f, l_total_a), coax_p_clamp_f32(l_premul_box.y, 0.0f, l_total_a), coax_p_clamp_f32(l_premul_box.z, 0.0f, l_total_a), l_total_a);
      }
      else
      {
        l_center_51 = coax_p_v2(l_inst.x.x, l_inst.x.y);
        l_radius_52 = coax_p_max_f32(l_inst.x.z, 0x1.000000p2f);
        l_dist_53 = coax_p_v2_len(coax_p_v2_sub(l_pt, l_center_51));
        l_halo_ring = (0x1.000000p0f - coax_p_smoothstep_f32(0.0f, 0x1.666666p0f, abs((l_dist_53 - l_radius_52))));
        l_halo_glow = ((0x1.000000p0f - coax_p_smoothstep_f32(0.0f, l_radius_52, l_dist_53)) * 0x1.70a3d8p-5f);
        l_cov = coax_p_max_f32((l_halo_ring * 0x1.70a3d8p-3f), l_halo_glow);
      }
    }
  }
  l_alpha = coax_p_saturate_f32((l_cov * l_dim));
  if ((l_alpha <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_premul = coax_p_v3_scale(l_base_rgb, l_alpha);
  return coax_p_v4(coax_p_clamp_f32(l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.z, 0.0f, l_alpha), l_alpha);
}
fn coax_p_graph_stroke_width(p_encoded: f32) -> f32 {
  let l_encoded: f32 = p_encoded;
  var l_raw: f32;
  l_raw = select(select(l_encoded, (l_encoded - 0x1.400000p3f), (l_encoded >= 0x1.400000p3f)), (l_encoded - 0x1.400000p4f), (l_encoded >= 0x1.400000p4f));
  return coax_p_clamp_f32(l_raw, 0x1.800000p-1f, 0x1.200000p2f);
}
fn coax_p_min_f32(p_a: f32, p_b: f32) -> f32 {
  let l_a: f32 = p_a;
  let l_b: f32 = p_b;
  return select(l_b, l_a, (l_a < l_b));
}
fn coax_p_graph_resolve_tone(p_g: coax_t7, p_tone_code: f32) -> vec4f {
  let l_g: coax_t7 = p_g;
  let l_tone_code: f32 = p_tone_code;
  var l_theme_code: f32;
  var l_ink: vec3f;
  var l_muted: vec3f;
  var l_tint: vec3f;
  var l_line: vec3f;
  var l_col: vec3f;
  var l_col_8: vec3f;
  l_theme_code = l_g.y.z;
  l_ink = coax_p_v3(coax_p_saturate_f32(l_g.f4.x), coax_p_saturate_f32(l_g.f4.y), coax_p_saturate_f32(l_g.f4.z));
  l_muted = coax_p_v3(coax_p_saturate_f32(l_g.f5.x), coax_p_saturate_f32(l_g.f5.y), coax_p_saturate_f32(l_g.f5.z));
  l_tint = coax_p_v3(coax_p_saturate_f32(l_g.f6.x), coax_p_saturate_f32(l_g.f6.y), coax_p_saturate_f32(l_g.f6.z));
  l_line = coax_p_v3(coax_p_saturate_f32(l_g.f7.x), coax_p_saturate_f32(l_g.f7.y), coax_p_saturate_f32(l_g.f7.z));
  if ((l_tone_code < 0x1.000000p-1f))
  {
    l_col = select(l_muted, coax_p_v3_lerp(l_muted, l_line, 0x1.19999ap-1f), ((l_theme_code >= 0x1.000000p-1f) && (l_theme_code < 0x1.800000p0f)));
    return coax_p_v4(l_col.x, l_col.y, l_col.z, 0x1.c28f5cp-2f);
  }
  if ((l_tone_code < 0x1.800000p0f))
  {
    return coax_p_v4(l_muted.x, l_muted.y, l_muted.z, 0x1.8f5c28p-1f);
  }
  if ((l_tone_code < 0x1.400000p1f))
  {
    l_col_8 = select(l_ink, coax_p_v3_lerp(l_ink, l_tint, 0x1.851eb8p-2f), (l_theme_code >= 0x1.000000p-1f));
    return coax_p_v4(l_col_8.x, l_col_8.y, l_col_8.z, 0x1.000000p0f);
  }
  if ((l_tone_code < 0x1.c00000p1f))
  {
    return coax_p_v4(l_tint.x, l_tint.y, l_tint.z, 0x1.000000p0f);
  }
  if ((l_tone_code < 0x1.200000p2f))
  {
    return coax_p_v4(coax_p_saturate_f32(l_g.f8.x), coax_p_saturate_f32(l_g.f8.y), coax_p_saturate_f32(l_g.f8.z), 0x1.000000p0f);
  }
  if ((l_tone_code < 0x1.600000p2f))
  {
    return coax_p_v4(coax_p_saturate_f32(l_g.f9.x), coax_p_saturate_f32(l_g.f9.y), coax_p_saturate_f32(l_g.f9.z), 0x1.000000p0f);
  }
  if ((l_tone_code < 0x1.a00000p2f))
  {
    return coax_p_v4(coax_p_saturate_f32(l_g.f10.x), coax_p_saturate_f32(l_g.f10.y), coax_p_saturate_f32(l_g.f10.z), 0x1.000000p0f);
  }
  return coax_p_v4(coax_p_saturate_f32(l_g.f11.x), coax_p_saturate_f32(l_g.f11.y), coax_p_saturate_f32(l_g.f11.z), 0x1.000000p0f);
}
fn coax_p_graph_style_mode(p_encoded: f32) -> f32 {
  let l_encoded: f32 = p_encoded;
  return select(select(0.0f, 0x1.000000p0f, (l_encoded >= 0x1.300000p3f)), 0x1.000000p1f, (l_encoded >= 0x1.380000p4f));
}
fn coax_p_v3(p_x: f32, p_y: f32, p_z: f32) -> vec3f {
  let l_x: f32 = p_x;
  let l_y: f32 = p_y;
  let l_z: f32 = p_z;
  return vec3f(l_x, l_y, l_z);
}
fn coax_p_graph_bezier_dist_and_arc(p_pt: vec2f, p_p0: vec2f, p_c0: vec2f, p_c1: vec2f, p_p1: vec2f) -> vec2f {
  let l_pt: vec2f = p_pt;
  let l_p0: vec2f = p_p0;
  let l_c0: vec2f = p_c0;
  let l_c1: vec2f = p_c1;
  let l_p1: vec2f = p_p1;
  var l_best_d: f32;
  var l_best_arc: f32;
  var l_accum_arc: f32;
  var l_prev: vec2f;
  var l_s_i: i32;
  var l_t: f32;
  var l_curr: vec2f;
  var l_ab: vec2f;
  var l_ap: vec2f;
  var l_ab_len2: f32;
  var l_seg_len: f32;
  var l_h: f32;
  var l_closest: vec2f;
  var l_d: f32;
  l_best_d = 0x1.e84800p19f;
  l_best_arc = 0.0f;
  l_accum_arc = 0.0f;
  l_prev = l_p0;
  {
    let coax_from: i32 = 1i;
    let coax_to: i32 = 9i;
    for (l_s_i = coax_from; l_s_i < coax_to; l_s_i = l_s_i + 1i)
    {
      l_t = (f32(l_s_i) * 0x1.000000p-3f);
      l_curr = coax_p_graph_eval_bezier(l_p0, l_c0, l_c1, l_p1, l_t);
      l_ab = coax_p_v2_sub(l_curr, l_prev);
      l_ap = coax_p_v2_sub(l_pt, l_prev);
      l_ab_len2 = dot(l_ab, l_ab);
      l_seg_len = sqrt(coax_p_max_f32(l_ab_len2, 0.0f));
      l_h = select(0.0f, coax_p_saturate_f32((dot(l_ap, l_ab) / l_ab_len2)), (l_ab_len2 > 0x1.4f8b58p-17f));
      l_closest = coax_p_v2_add(l_prev, coax_p_v2_scale(l_ab, l_h));
      l_d = coax_p_v2_len(coax_p_v2_sub(l_pt, l_closest));
      if ((l_d < l_best_d))
      {
        l_best_d = l_d;
        l_best_arc = (l_accum_arc + (l_seg_len * l_h));
      }
      l_accum_arc = (l_accum_arc + l_seg_len);
      l_prev = l_curr;
    }
  }
  return coax_p_v2(l_best_d, l_best_arc);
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
fn coax_p_v2_sub(p_a: vec2f, p_b: vec2f) -> vec2f {
  let l_a: vec2f = p_a;
  let l_b: vec2f = p_b;
  return vec2f((l_a.x - l_b.x), (l_a.y - l_b.y));
}
fn coax_p_v2_len(p_a: vec2f) -> f32 {
  let l_a: vec2f = p_a;
  return sqrt(dot(l_a, l_a));
}
fn coax_p_graph_v2_norm(p_a: vec2f) -> vec2f {
  let l_a: vec2f = p_a;
  var l_mag: f32;
  l_mag = coax_p_v2_len(l_a);
  if ((l_mag <= 0x1.4f8b58p-17f))
  {
    return coax_p_v2(0x1.000000p0f, 0.0f);
  }
  return coax_p_v2_scale(l_a, (0x1.000000p0f / l_mag));
}
fn coax_p_graph_rounded_box_sdf(p_pt: vec2f, p_box_center: vec2f, p_half_ext: vec2f, p_rx: f32) -> f32 {
  let l_pt: vec2f = p_pt;
  let l_box_center: vec2f = p_box_center;
  let l_half_ext: vec2f = p_half_ext;
  let l_rx: f32 = p_rx;
  var l_r: f32;
  var l_qx: f32;
  var l_qy: f32;
  var l_out_d: f32;
  var l_in_d: f32;
  l_r = coax_p_clamp_f32(l_rx, 0.0f, coax_p_min_f32(l_half_ext.x, l_half_ext.y));
  l_qx = (abs((l_pt.x - l_box_center.x)) - (l_half_ext.x - l_r));
  l_qy = (abs((l_pt.y - l_box_center.y)) - (l_half_ext.y - l_r));
  l_out_d = coax_p_v2_len(coax_p_v2(coax_p_max_f32(l_qx, 0.0f), coax_p_max_f32(l_qy, 0.0f)));
  l_in_d = coax_p_min_f32(coax_p_max_f32(l_qx, l_qy), 0.0f);
  return ((l_out_d + l_in_d) - l_r);
}
fn coax_p_saturate_f32(p_x: f32) -> f32 {
  let l_x: f32 = p_x;
  return coax_p_clamp_f32(l_x, 0.0f, 0x1.000000p0f);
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
fn coax_p_graph_eval_bezier(p_p0: vec2f, p_c0: vec2f, p_c1: vec2f, p_p1: vec2f, p_t: f32) -> vec2f {
  let l_p0: vec2f = p_p0;
  let l_c0: vec2f = p_c0;
  let l_c1: vec2f = p_c1;
  let l_p1: vec2f = p_p1;
  let l_t: f32 = p_t;
  var l_u: f32;
  var l_uu: f32;
  var l_tt: f32;
  var l_w0: f32;
  var l_w1: f32;
  var l_w2: f32;
  var l_w3: f32;
  l_u = (0x1.000000p0f - l_t);
  l_uu = (l_u * l_u);
  l_tt = (l_t * l_t);
  l_w0 = (l_uu * l_u);
  l_w1 = ((0x1.800000p1f * l_uu) * l_t);
  l_w2 = ((0x1.800000p1f * l_u) * l_tt);
  l_w3 = (l_tt * l_t);
  return coax_p_v2(((((l_w0 * l_p0.x) + (l_w1 * l_c0.x)) + (l_w2 * l_c1.x)) + (l_w3 * l_p1.x)), ((((l_w0 * l_p0.y) + (l_w1 * l_c0.y)) + (l_w2 * l_c1.y)) + (l_w3 * l_p1.y)));
}
fn coax_p_v2_scale(p_a: vec2f, p_s: f32) -> vec2f {
  let l_a: vec2f = p_a;
  let l_s: f32 = p_s;
  return vec2f((l_a.x * l_s), (l_a.y * l_s));
}
fn coax_p_v2_add(p_a: vec2f, p_b: vec2f) -> vec2f {
  let l_a: vec2f = p_a;
  let l_b: vec2f = p_b;
  return vec2f((l_a.x + l_b.x), (l_a.y + l_b.y));
}
@vertex
fn graph_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_13 {
  let coax_r = coax_p_graph_vs(coax_vid, coax_iid);
  return coax_io_13(coax_r.x, coax_r.y);
}
@fragment
fn graph_fs(coax_in: coax_io_13) -> @location(0) vec4f {
  let coax_r = coax_p_graph_fs(coax_t13(coax_in.x, coax_in.y));
  return coax_r;
}
