// Live Protoss Psionic Electricity WebGPU shader + SDF-rounded textured image quad shader
// for @openagentsinc/coalesce-zeron-gpu.

export const ZERON_PSI_ELECTRICITY_WGSL = `
struct PsiParams {
  // viewport_and_dpr: (vw_px, vh_px, dpr, time_s)
  viewport_and_time: vec4f,
  // rect: (x, y, w, h) in logical pt (this panel's rounded mask & border)
  rect: vec4f,
  // clip_rect: (x0, y0, x1, y1) in logical pt
  clip_rect: vec4f,
  // scene_rect: (sx, sy, sw, sh) shared continuous field coordinate frame
  scene_rect: vec4f,
  // style: (radius, seed, intensity, border_alpha)
  style: vec4f,
}

struct PsiVaryings {
  @builtin(position) pos: vec4f,
  @location(0) pt: vec2f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) idx: u32,
}

@group(0) @binding(0) var<storage, read> panels: array<PsiParams>;

fn psi_quad_corner(vid: u32) -> vec2f {
  if (vid == 0u) { return vec2f(0.0, 0.0); }
  if (vid == 1u) { return vec2f(1.0, 0.0); }
  if (vid == 2u) { return vec2f(1.0, 1.0); }
  if (vid == 3u) { return vec2f(0.0, 0.0); }
  if (vid == 4u) { return vec2f(1.0, 1.0); }
  return vec2f(0.0, 1.0);
}

fn psi_hash(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn psi_noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = psi_hash(i);
  let b = psi_hash(i + vec2f(1.0, 0.0));
  let c = psi_hash(i + vec2f(0.0, 1.0));
  let d = psi_hash(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn psi_fbm(p_in: vec2f) -> f32 {
  var p = p_in;
  var v = 0.0;
  var a = 0.5;
  let rot = mat2x2<f32>(0.80, -0.60, 0.60, 0.80);
  for (var i = 0; i < 5; i = i + 1) {
    v = v + a * psi_noise(p);
    p = rot * p * 2.04 + vec2f(17.3, 9.2);
    a = a * 0.5;
  }
  return v;
}

fn psi_ridge_fbm(p_in: vec2f) -> f32 {
  var p = p_in;
  var v = 0.0;
  var a = 0.55;
  let rot = mat2x2<f32>(0.82, 0.57, -0.57, 0.82);
  for (var i = 0; i < 5; i = i + 1) {
    let n = psi_noise(p);
    let r = 1.0 - abs(n * 2.0 - 1.0);
    v = v + a * (r * r);
    p = rot * p * 2.15 + vec2f(5.1, 13.7);
    a = a * 0.5;
  }
  return v;
}

fn psi_bolt(uv: vec2f, t: f32, seed: f32, angle: f32, offset: f32, freq: f32, width: f32) -> f32 {
  let ca = cos(angle);
  let sa = sin(angle);
  let q = vec2f(uv.x * ca - uv.y * sa, uv.x * sa + uv.y * ca);
  let disp = (psi_fbm(vec2f(q.x * freq + seed * 7.1, t * 1.15 + seed * 3.3)) - 0.5) * 0.42
           + (psi_noise(vec2f(q.x * freq * 3.4 - t * 3.6, seed * 11.0)) - 0.5) * 0.095;
  let d = abs(q.y - offset + disp);
  let core = width / (d + width * 0.45);
  let flicker = 0.72 + 0.28 * sin(t * 9.0 + seed * 13.0 + q.x * 4.0);
  return pow(clamp(core, 0.0, 2.2), 1.85) * flicker;
}

fn psi_sd_round_box(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r, r);
  return length(max(q, vec2f(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
}

@vertex
fn psi_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> PsiVaryings {
  let p = panels[iid];
  let dpr = clamp(p.viewport_and_time.z, 1.0, 4.0);
  let vw_pt = max(p.viewport_and_time.x / dpr, 1.0);
  let vh_pt = max(p.viewport_and_time.y / dpr, 1.0);
  let c = psi_quad_corner(vid);
  let px = p.rect.x + c.x * max(p.rect.z, 0.0);
  let py = p.rect.y + c.y * max(p.rect.w, 0.0);
  let ndc_x = (px / vw_pt) * 2.0 - 1.0;
  let ndc_y = 1.0 - (py / vh_pt) * 2.0;
  return PsiVaryings(vec4f(ndc_x, ndc_y, 0.0, 1.0), vec2f(px, py), c, iid);
}

@fragment
fn psi_fs(vin: PsiVaryings) -> @location(0) vec4f {
  let p = panels[vin.idx];
  let pt = vin.pt;
  if (pt.x < p.clip_rect.x || pt.y < p.clip_rect.y || pt.x > p.clip_rect.z || pt.y > p.clip_rect.w) {
    discard;
  }

  let dpr = clamp(p.viewport_and_time.z, 1.0, 4.0);
  let aa = 0.75 / dpr;
  let half_sz = p.rect.zw * 0.5;
  let center = p.rect.xy + half_sz;
  let lp = pt - center;
  let r = clamp(p.style.x, 0.0, min(half_sz.x, half_sz.y));
  let sd = psi_sd_round_box(lp, half_sz, r);
  let mask = 1.0 - smoothstep(-aa, aa, sd);
  if (mask <= 0.002) {
    discard;
  }

  let t = p.viewport_and_time.w;
  let seed = p.style.y;
  let intensity = p.style.z;
  let s_w = max(p.scene_rect.z, 1.0);
  let s_h = max(p.scene_rect.w, 1.0);
  let aspect = s_w / s_h;
  let s_uv = (pt - p.scene_rect.xy) / vec2f(s_w, s_h);
  let uv = vec2f((s_uv.x - 0.5) * aspect, s_uv.y - 0.5);

  // Domain-warped Protoss psionic plasma field
  let warp1 = vec2f(
    psi_fbm(uv * 2.3 + vec2f(t * 0.14 + seed, -t * 0.09)),
    psi_fbm(uv * 2.3 + vec2f(-t * 0.11, t * 0.13 + seed * 1.7))
  );
  let nebula = psi_fbm(uv * 2.8 + (warp1 - 0.5) * 1.45);
  let ridge = psi_ridge_fbm(uv * 3.6 + (warp1 - 0.5) * 1.35 + vec2f(t * 0.18, -t * 0.12));

  // Deep Protoss void navy -> cobalt -> electric Khala cyan palette
  let void_navy = vec3f(0.014, 0.032, 0.088);
  let deep_cobalt = vec3f(0.035, 0.135, 0.365);
  let psi_blue = vec3f(0.065, 0.365, 0.785);
  let psi_cyan = vec3f(0.240, 0.840, 1.000);
  let arc_white = vec3f(0.860, 0.975, 1.000);

  var col = mix(void_navy, deep_cobalt, smoothstep(0.18, 0.78, nebula));
  col = mix(col, psi_blue, smoothstep(0.45, 0.92, ridge) * 0.82);

  // Crackling web of Protoss plasma tendrils
  let web = pow(smoothstep(0.58, 0.97, ridge), 2.6);
  col = col + psi_cyan * web * 0.65 * intensity;

  // 4 animated high-voltage Protoss lightning arcs
  let b1 = psi_bolt(uv, t, seed + 1.1,  0.34,  0.14, 3.2, 0.0085);
  let b2 = psi_bolt(uv, t, seed + 2.7, -0.48, -0.18, 3.8, 0.0070);
  let b3 = psi_bolt(uv, t, seed + 4.3,  1.12,  0.04, 4.4, 0.0055);
  let b4 = psi_bolt(uv, t, seed + 6.9, -1.24,  0.22, 3.6, 0.0062);

  // Outer perimeter surge (keeps dramatic bolts visible around floating Desktop/iPhone frames)
  let edge_boost = 0.65 + 0.65 * smoothstep(0.18, 0.72, length(uv));
  let bolts = (b1 * 0.95 + b2 * 0.85 + b3 * 0.68 + b4 * 0.62) * intensity * edge_boost;

  col = col + psi_blue * bolts * 0.55;
  col = col + psi_cyan * pow(clamp(bolts, 0.0, 2.5), 1.35) * 0.72;
  col = col + arc_white * pow(clamp(bolts * 0.78, 0.0, 1.8), 3.2) * 0.95;

  // Subtle floating psionic sparks
  let cell = floor((uv + vec2f(0.0, t * 0.035)) * 26.0);
  let cf = fract((uv + vec2f(0.0, t * 0.035)) * 26.0) - 0.5;
  let sh = psi_hash(cell + vec2f(seed * 19.0, 3.7));
  if (sh > 0.935) {
    let sp = smoothstep(0.16, 0.02, length(cf)) * (0.5 + 0.5 * sin(t * 5.0 + sh * 40.0));
    col = col + arc_white * sp * 0.7;
  }

  // Subtle dark vignette at very center so hardware silhouettes glow with high contrast
  let vig = 1.0 - 0.16 * smoothstep(0.55, 0.0, length(uv));
  col = col * vig;

  // Crisp 1px electric cyan inner rim along panel border
  let inner_mask = 1.0 - smoothstep(-aa, aa, sd + 1.15);
  let border_cov = clamp(mask - inner_mask, 0.0, 1.0) * p.style.w;
  col = mix(col, psi_cyan * 0.92, border_cov);

  col = clamp(col, vec3f(0.0), vec3f(1.0));
  return vec4f(col * mask, mask);
}
` as const

export const ZERON_IMAGE_QUAD_WGSL = `
struct ImageQuadUniform {
  // (vw_px, vh_px, dpr, radius)
  viewport_and_radius: vec4f,
  // (x, y, w, h) in logical pt
  rect: vec4f,
  // (x0, y0, x1, y1) in logical pt
  clip_rect: vec4f,
  // (u0, v0, u1, v1)
  uv_rect: vec4f,
  // border rgba
  border_color: vec4f,
  // (border_w, opacity, 0, 0)
  params: vec4f,
}

struct ImageVaryings {
  @builtin(position) pos: vec4f,
  @location(0) pt: vec2f,
  @location(1) uv: vec2f,
}

@group(0) @binding(0) var<uniform> u: ImageQuadUniform;
@group(0) @binding(1) var img_sampler: sampler;
@group(0) @binding(2) var img_tex: texture_2d<f32>;

fn img_quad_corner(vid: u32) -> vec2f {
  if (vid == 0u) { return vec2f(0.0, 0.0); }
  if (vid == 1u) { return vec2f(1.0, 0.0); }
  if (vid == 2u) { return vec2f(1.0, 1.0); }
  if (vid == 3u) { return vec2f(0.0, 0.0); }
  if (vid == 4u) { return vec2f(1.0, 1.0); }
  return vec2f(0.0, 1.0);
}

fn img_sd_round_box(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r, r);
  return length(max(q, vec2f(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
}

@vertex
fn img_vs(@builtin(vertex_index) vid: u32) -> ImageVaryings {
  let dpr = clamp(u.viewport_and_radius.z, 1.0, 4.0);
  let vw_pt = max(u.viewport_and_radius.x / dpr, 1.0);
  let vh_pt = max(u.viewport_and_radius.y / dpr, 1.0);
  let c = img_quad_corner(vid);
  let px = u.rect.x + c.x * max(u.rect.z, 0.0);
  let py = u.rect.y + c.y * max(u.rect.w, 0.0);
  let ndc_x = (px / vw_pt) * 2.0 - 1.0;
  let ndc_y = 1.0 - (py / vh_pt) * 2.0;
  let su = mix(u.uv_rect.x, u.uv_rect.z, c.x);
  let sv = mix(u.uv_rect.y, u.uv_rect.w, c.y);
  return ImageVaryings(vec4f(ndc_x, ndc_y, 0.0, 1.0), vec2f(px, py), vec2f(su, sv));
}

@fragment
fn img_fs(vin: ImageVaryings) -> @location(0) vec4f {
  let pt = vin.pt;
  if (pt.x < u.clip_rect.x || pt.y < u.clip_rect.y || pt.x > u.clip_rect.z || pt.y > u.clip_rect.w) {
    discard;
  }
  let dpr = clamp(u.viewport_and_radius.z, 1.0, 4.0);
  let aa = 0.75 / dpr;
  let half_sz = u.rect.zw * 0.5;
  let center = u.rect.xy + half_sz;
  let lp = pt - center;
  let r = clamp(u.viewport_and_radius.w, 0.0, min(half_sz.x, half_sz.y));
  let sd = img_sd_round_box(lp, half_sz, r);
  let mask = 1.0 - smoothstep(-aa, aa, sd);
  if (mask <= 0.002) {
    discard;
  }

  let texel = textureSample(img_tex, img_sampler, vin.uv);
  let op = clamp(u.params.y, 0.0, 1.0);
  var out_a = texel.a * mask * op;
  var out_rgb = texel.rgb * out_a;

  let bw = u.params.x;
  if (bw > 0.05 && u.border_color.a > 0.002) {
    let inner_mask = 1.0 - smoothstep(-aa, aa, sd + bw);
    let b_cov = clamp(mask - inner_mask, 0.0, 1.0) * u.border_color.a * op;
    out_rgb = u.border_color.rgb * b_cov + out_rgb * (1.0 - b_cov);
    out_a = b_cov + out_a * (1.0 - b_cov);
  }
  return vec4f(out_rgb, out_a);
}
` as const
