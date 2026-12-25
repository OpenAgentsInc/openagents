/**
 * Typed `CoaxWgslArtifact` and 32-byte (`2 x V4`) uniform packer for `VoiceWaveformCanvas` (`#15053`).
 *
 * The embedded WGSL string is compiled directly from `packages/ui/src/gpu/shaders/voice-waveform.coax`
 * via `./vendor/coax/coax/bin/coax wgsl` and verified byte-for-byte against
 * `packages/ui/src/gpu/generated/voice-waveform.wgsl` in `ThemeUniforms.test.ts`.
 */
import type { CoaxWgslArtifact } from "./GpuDeviceService.ts"
import { sanitizeGpuF32, type ThemeGpuGlobals } from "./ThemeUniforms.ts"

export type VoiceWaveformState = "idle" | "listening" | "speaking" | "muted"

export interface VoiceWaveformGpuUniforms {
  readonly barCount: number
  readonly level: number
  readonly state: VoiceWaveformState
  readonly dimmed: boolean
  readonly gapRatio?: number | undefined
  readonly minBarHeight?: number | undefined
  readonly gain?: number | undefined
  readonly scrollPhase?: number | undefined
}

export const VOICE_WAVEFORM_UNIFORM_BYTES = 32

export const voiceWaveformStateToCode = (state: VoiceWaveformState): number => {
  switch (state) {
    case "idle":
      return 0
    case "listening":
      return 1
    case "speaking":
      return 2
    case "muted":
      return 3
  }
}

export const packVoiceWaveformUniforms = (
  u: VoiceWaveformGpuUniforms,
  _globals: ThemeGpuGlobals,
  out: DataView
): void => {
  const barCount = Math.max(4, Math.min(128, Math.round(sanitizeGpuF32(u.barCount) || 24)))
  const level = Math.max(0, Math.min(1, sanitizeGpuF32(u.level)))
  const stateCode = voiceWaveformStateToCode(u.state)
  const scrollPhase = sanitizeGpuF32(u.scrollPhase ?? 0)
  const gapRatio = Math.max(0.15, Math.min(0.65, sanitizeGpuF32(u.gapRatio ?? 0.36) || 0.36))
  const minBarHeight = Math.max(0.04, Math.min(0.25, sanitizeGpuF32(u.minBarHeight ?? 0.08) || 0.08))
  const dimmedF32 = u.dimmed ? 1 : 0
  const gain = Math.max(0.1, Math.min(4, sanitizeGpuF32(u.gain ?? 1) || 1))

  // V4[0]: config (bar_count, rms_level, state_code, scroll_phase)
  out.setFloat32(0, barCount, true)
  out.setFloat32(4, level, true)
  out.setFloat32(8, stateCode, true)
  out.setFloat32(12, scrollPhase, true)

  // V4[1]: style (gap_ratio, min_bar_height, dimmed_f32, gain)
  out.setFloat32(16, gapRatio, true)
  out.setFloat32(20, minBarHeight, true)
  out.setFloat32(24, dimmedF32, true)
  out.setFloat32(28, gain, true)
}

export const VOICE_WAVEFORM_WGSL = `struct coax_t7 {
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
struct coax_t12 {
  x: vec4f,
  y: vec4f,
}
struct coax_io_12 {
  @builtin(position) x: vec4f,
  @location(0) y: vec4f,
}
@group(0) @binding(0) var<uniform> globals: coax_t7;
@group(0) @binding(1) var<uniform> wave: coax_t9;
@group(0) @binding(2) var<storage, read> samples: array<f32>;
fn coax_p_waveform_vs(p_vid: u32, p_iid: u32) -> coax_t12 {
  let l_vid: u32 = p_vid;
  let l_iid: u32 = p_iid;
  var l_nx: f32;
  var l_ny: f32;
  var l_u: f32;
  var l_v: f32;
  _ = l_iid;
  _ = globals.x.x;
  _ = wave.x.x;
  _ = i32(arrayLength(&samples));
  l_nx = select((-0x1.000000p0f), 0x1.800000p1f, (l_vid == 1u));
  l_ny = select((-0x1.000000p0f), 0x1.800000p1f, (l_vid == 2u));
  l_u = ((l_nx + 0x1.000000p0f) * 0x1.000000p-1f);
  l_v = ((0x1.000000p0f - l_ny) * 0x1.000000p-1f);
  return coax_t12(coax_p_v4(l_nx, l_ny, 0.0f, 0x1.000000p0f), coax_p_v4(l_u, l_v, l_nx, l_ny));
}
fn coax_p_waveform_fs(p_vin: coax_t12) -> vec4f {
  let l_vin: coax_t12 = p_vin;
  var l_g: coax_t7;
  var l_w: coax_t9;
  l_g = globals;
  l_w = wave;
  return coax_p_wave_eval_pixel(coax_p_v2(l_vin.y.x, l_vin.y.y), l_g, l_w);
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
fn coax_p_wave_eval_pixel(p_uv: vec2f, p_g: coax_t7, p_w: coax_t9) -> vec4f {
  let l_uv: vec2f = p_uv;
  let l_g: coax_t7 = p_g;
  let l_w: coax_t9 = p_w;
  var l_vw: f32;
  var l_vh: f32;
  var l_u: f32;
  var l_v: f32;
  var l_bars_f: f32;
  var l_bars: i32;
  var l_cell_u: f32;
  var l_bar_idx: i32;
  var l_frac_u: f32;
  var l_rms: f32;
  var l_state_code: f32;
  var l_time_s: f32;
  var l_reduced: f32;
  var l_gain: f32;
  var l_amp: f32;
  var l_min_h: f32;
  var l_half_h_norm: f32;
  var l_cell_w_px: f32;
  var l_half_vh_px: f32;
  var l_gap_ratio: f32;
  var l_half_bar_w_px: f32;
  var l_half_bar_h_px: f32;
  var l_local_x_px: f32;
  var l_local_y_px: f32;
  var l_sdf_px: f32;
  var l_bar_cov: f32;
  var l_baseline_cov: f32;
  var l_cov: f32;
  var l_theme_code: f32;
  var l_ink_rgb: vec3f;
  var l_muted_rgb: vec3f;
  var l_tint_rgb: vec3f;
  var l_line_rgb: vec3f;
  var l_warn_rgb: vec3f;
  var l_energy_t: f32;
  var l_bar_rgb: vec3f;
  var l_cyan_bar: vec3f;
  var l_crest: f32;
  var l_psi_mid: vec3f;
  var l_crest_43: f32;
  var l_chosen_rgb: vec3f;
  var l_muted_scale: f32;
  var l_dim_scale: f32;
  var l_alpha: f32;
  var l_premul: vec3f;
  l_vw = coax_p_max_f32(l_g.x.x, 0x1.000000p0f);
  l_vh = coax_p_max_f32(l_g.x.y, 0x1.000000p0f);
  l_u = coax_p_clamp_f32(l_uv.x, 0.0f, 0x1.000000p0f);
  l_v = coax_p_clamp_f32(l_uv.y, 0.0f, 0x1.000000p0f);
  l_bars_f = coax_p_clamp_f32(floor((l_w.x.x + 0x1.000000p-1f)), 0x1.000000p2f, 0x1.000000p7f);
  l_bars = i32(l_bars_f);
  l_cell_u = (l_u * l_bars_f);
  l_bar_idx = i32(coax_p_clamp_f32(floor(l_cell_u), 0.0f, (l_bars_f - 0x1.000000p0f)));
  l_frac_u = (l_cell_u - floor(l_cell_u));
  l_rms = coax_p_max_f32(coax_p_saturate_f32(l_w.x.y), coax_p_saturate_f32(l_g.y.w));
  l_state_code = l_w.x.z;
  l_time_s = (l_g.y.x + l_w.x.w);
  l_reduced = l_g.x.w;
  l_gain = select(0x1.000000p0f, l_w.y.w, (l_w.y.w > 0.0f));
  l_amp = coax_p_wave_sample_bar(l_bar_idx, l_bars, l_time_s, l_rms, l_state_code, l_reduced, l_gain);
  l_min_h = coax_p_clamp_f32(l_w.y.y, 0x1.47ae14p-5f, 0x1.000000p-2f);
  l_half_h_norm = coax_p_max_f32(l_min_h, (l_amp * 0x1.c28f5cp-1f));
  l_cell_w_px = (l_vw / l_bars_f);
  l_half_vh_px = (l_vh * 0x1.000000p-1f);
  l_gap_ratio = coax_p_clamp_f32(l_w.y.x, 0x1.333334p-3f, 0x1.4cccccp-1f);
  l_half_bar_w_px = coax_p_max_f32(0x1.000000p0f, ((l_cell_w_px * (0x1.000000p0f - l_gap_ratio)) * 0x1.000000p-1f));
  l_half_bar_h_px = coax_p_max_f32(l_half_bar_w_px, (l_half_vh_px * l_half_h_norm));
  l_local_x_px = ((l_frac_u - 0x1.000000p-1f) * l_cell_w_px);
  l_local_y_px = ((l_v - 0x1.000000p-1f) * l_vh);
  l_sdf_px = coax_p_wave_capsule_sdf(l_local_x_px, l_local_y_px, l_half_bar_w_px, l_half_bar_h_px);
  l_bar_cov = (0x1.000000p0f - coax_p_smoothstep_f32((-0x1.b33334p-1f), 0x1.b33334p-1f, l_sdf_px));
  l_baseline_cov = ((0x1.000000p0f - coax_p_smoothstep_f32(0.0f, 0x1.266666p0f, abs(l_local_y_px))) * 0x1.70a3d8p-3f);
  l_cov = coax_p_max_f32(l_bar_cov, l_baseline_cov);
  if ((l_cov <= 0x1.a36e2ep-14f))
  {
    return coax_p_v4(0.0f, 0.0f, 0.0f, 0.0f);
  }
  l_theme_code = l_g.y.z;
  l_ink_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f4.x), coax_p_saturate_f32(l_g.f4.y), coax_p_saturate_f32(l_g.f4.z));
  l_muted_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f5.x), coax_p_saturate_f32(l_g.f5.y), coax_p_saturate_f32(l_g.f5.z));
  l_tint_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f6.x), coax_p_saturate_f32(l_g.f6.y), coax_p_saturate_f32(l_g.f6.z));
  l_line_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f7.x), coax_p_saturate_f32(l_g.f7.y), coax_p_saturate_f32(l_g.f7.z));
  l_warn_rgb = coax_p_v3(coax_p_saturate_f32(l_g.f10.x), coax_p_saturate_f32(l_g.f10.y), coax_p_saturate_f32(l_g.f10.z));
  l_energy_t = coax_p_saturate_f32(((l_amp - 0x1.47ae14p-4f) / 0x1.8f5c28p-1f));
  l_bar_rgb = coax_p_v3_lerp(l_muted_rgb, l_ink_rgb, l_energy_t);
  if (((l_theme_code >= 0x1.000000p-1f) && (l_theme_code < 0x1.800000p0f)))
  {
    l_cyan_bar = coax_p_v3_lerp(l_line_rgb, l_tint_rgb, coax_p_saturate_f32((0x1.666666p-2f + (0x1.4cccccp-1f * l_energy_t))));
    l_crest = coax_p_smoothstep_f32(0x1.70a3d8p-1f, 0x1.e147aep-1f, l_amp);
    l_bar_rgb = coax_p_v3_lerp(l_cyan_bar, l_warn_rgb, (l_crest * 0x1.19999ap-1f));
  }
  else
  {
    if ((l_theme_code >= 0x1.800000p0f))
    {
      l_psi_mid = coax_p_v3_lerp(l_muted_rgb, l_tint_rgb, coax_p_saturate_f32((l_energy_t * 0x1.266666p0f)));
      l_crest_43 = coax_p_smoothstep_f32(0x1.8f5c28p-1f, 0x1.e66666p-1f, l_amp);
      l_bar_rgb = coax_p_v3_lerp(l_psi_mid, l_ink_rgb, (l_crest_43 * 0x1.666666p-2f));
    }
  }
  l_chosen_rgb = select(l_muted_rgb, l_bar_rgb, (l_bar_cov >= l_baseline_cov));
  l_muted_scale = select(0x1.000000p0f, 0x1.666666p-2f, (l_state_code >= 0x1.400000p1f));
  l_dim_scale = coax_p_lerp_f32(0x1.000000p0f, 0x1.333334p-3f, coax_p_saturate_f32(l_w.y.z));
  l_alpha = coax_p_saturate_f32(((l_cov * l_muted_scale) * l_dim_scale));
  l_premul = coax_p_v3_scale(l_chosen_rgb, l_alpha);
  return coax_p_v4(coax_p_clamp_f32(l_premul.x, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.y, 0.0f, l_alpha), coax_p_clamp_f32(l_premul.z, 0.0f, l_alpha), l_alpha);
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
fn coax_p_saturate_f32(p_x: f32) -> f32 {
  let l_x: f32 = p_x;
  return coax_p_clamp_f32(l_x, 0.0f, 0x1.000000p0f);
}
fn coax_p_wave_sample_bar(p_bar_idx: i32, p_bar_count: i32, p_time_s: f32, p_rms: f32, p_state_code: f32, p_reduced: f32, p_gain: f32) -> f32 {
  let l_bar_idx: i32 = p_bar_idx;
  let l_bar_count: i32 = p_bar_count;
  let l_time_s: f32 = p_time_s;
  let l_rms: f32 = p_rms;
  let l_state_code: f32 = p_state_code;
  let l_reduced: f32 = p_reduced;
  let l_gain: f32 = p_gain;
  var l_n: i32;
  var l_raw: f32;
  var l_mapped: i32;
  var l_clamped_idx: i32;
  var l_s: f32;
  var l_safe_s: f32;
  var l_norm_pos: f32;
  var l_center_weight: f32;
  var l_anim_wave: f32;
  var l_live_env: f32;
  var l_idle_floor: f32;
  l_n = i32(arrayLength(&samples));
  l_raw = 0.0f;
  if (((l_n > 0i) && (l_bar_count > 0i)))
  {
    l_mapped = ((l_bar_idx * l_n) / l_bar_count);
    l_clamped_idx = select(select(l_mapped, (l_n - 1i), (l_mapped >= l_n)), 0i, (l_mapped < 0i));
    l_s = samples[l_clamped_idx];
    l_safe_s = select(0.0f, abs(l_s), (l_s == l_s));
    l_raw = coax_p_saturate_f32((l_safe_s * coax_p_max_f32(l_gain, 0.0f)));
  }
  if ((l_state_code >= 0x1.400000p1f))
  {
    return 0x1.eb851ep-5f;
  }
  if ((l_reduced >= 0x1.000000p-1f))
  {
    return coax_p_clamp_f32(coax_p_max_f32(l_raw, (l_rms * 0x1.4cccccp-1f)), 0x1.47ae14p-4f, 0x1.d70a3ep-1f);
  }
  l_norm_pos = select(0x1.000000p-1f, (f32(l_bar_idx) / f32((l_bar_count - 1i))), (l_bar_count > 1i));
  l_center_weight = (0x1.000000p0f - (0x1.19999ap-1f * abs(((l_norm_pos * 0x1.000000p1f) - 0x1.000000p0f))));
  l_anim_wave = (0x1.000000p-1f + (0x1.000000p-1f * sin(((l_norm_pos * 0x1.2d97c8p3f) + (l_time_s * 0x1.0cccccp2f)))));
  l_live_env = ((coax_p_saturate_f32(l_rms) * l_center_weight) * (0x1.ccccccp-2f + (0x1.19999ap-1f * l_anim_wave)));
  l_idle_floor = select(0x1.99999ap-4f, (0x1.47ae14p-4f + (0x1.99999ap-6f * sin(((l_norm_pos * 0x1.921fb4p2f) + (l_time_s * 0x1.666666p0f))))), (l_state_code < 0x1.000000p-1f));
  return coax_p_clamp_f32(coax_p_max_f32(l_raw, coax_p_max_f32(l_live_env, l_idle_floor)), 0x1.eb851ep-5f, 0x1.e66666p-1f);
}
fn coax_p_wave_capsule_sdf(p_local_x: f32, p_local_y: f32, p_half_w: f32, p_half_h: f32) -> f32 {
  let l_local_x: f32 = p_local_x;
  let l_local_y: f32 = p_local_y;
  let l_half_w: f32 = p_half_w;
  let l_half_h: f32 = p_half_h;
  var l_ax: f32;
  var l_ay: f32;
  var l_cap_h: f32;
  var l_qx: f32;
  var l_qy: f32;
  var l_outside: f32;
  var l_inside: f32;
  l_ax = abs(l_local_x);
  l_ay = abs(l_local_y);
  l_cap_h = coax_p_max_f32((l_half_h - l_half_w), 0.0f);
  l_qx = l_ax;
  l_qy = coax_p_max_f32((l_ay - l_cap_h), 0.0f);
  l_outside = coax_p_v2_len(coax_p_v2(l_qx, l_qy));
  l_inside = coax_p_min_f32(coax_p_max_f32((l_ax - l_half_w), (l_ay - l_half_h)), 0.0f);
  return ((l_outside + l_inside) - l_half_w);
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
fn coax_p_v2_len(p_a: vec2f) -> f32 {
  let l_a: vec2f = p_a;
  return sqrt(dot(l_a, l_a));
}
@vertex
fn waveform_vs(@builtin(vertex_index) coax_vid: u32, @builtin(instance_index) coax_iid: u32) -> coax_io_12 {
  let coax_r = coax_p_waveform_vs(coax_vid, coax_iid);
  return coax_io_12(coax_r.x, coax_r.y);
}
@fragment
fn waveform_fs(coax_in: coax_io_12) -> @location(0) vec4f {
  let coax_r = coax_p_waveform_fs(coax_t12(coax_in.x, coax_in.y));
  return coax_r;
}
`

export const VOICE_WAVEFORM_SHADER: CoaxWgslArtifact = {
  kind: "coax-wgsl-v1",
  moduleId: "ui/gpu/voice-waveform",
  wgsl: VOICE_WAVEFORM_WGSL,
  vertexEntry: "waveform_vs",
  fragmentEntry: "waveform_fs",
  uniformBytes: VOICE_WAVEFORM_UNIFORM_BYTES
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
    if (artifact?.moduleId === VOICE_WAVEFORM_SHADER.moduleId && typeof artifact.wgsl === "string") {
      ;(VOICE_WAVEFORM_SHADER as { wgsl: string }).wgsl = artifact.wgsl
      window.dispatchEvent(new CustomEvent("oa:coax-wgsl-hmr", { detail: artifact }))
    }
  })
}
