// Standard WGSL compute shaders for `zealot-gate-96m-q8-v1` (`ZQ8V0001`).
// Uses core WebGPU WGSL only (no `shader-f16` or `subgroups` required) so it runs on
// 100% of WebGPU-capable browsers (Chrome, Safari, Firefox, Edge).
// All int8 weight matrices are uploaded as packed `array<u32>` (4 signed bytes per u32)
// and unpacked via `extractBits(i32(w), shift, 8u)`.

export const ZEALOT_WGSL_SOURCE = /* wgsl */ `
struct EmbedParams {
  T: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

struct NormQuantParams {
  T: u32,
  dim: u32,
  eps: f32,
  doNorm: u32,
};

struct GemmI8Params {
  T: u32,
  N: u32,
  K: u32,
  addRes: u32,
};

struct QkvRopeParams {
  T: u32,
  eps: f32,
  x0Alpha: f32,
  _pad: u32,
};

struct AttnParams {
  T: u32,
  stateLen: u32,
  window: u32,
  isGlobal: u32,
};

struct SwigluParams {
  T: u32,
  ffnDim: u32,
  _pad0: u32,
  _pad1: u32,
};

struct HeadsParams {
  T: u32,
  headRows: u32,
  eps: f32,
  _pad: u32,
};

fn unpack_i8(word: u32, lane: u32) -> f32 {
  return f32(extractBits(i32(word), lane * 8u, 8u));
}

fn dot4_i8(a: u32, b: u32) -> i32 {
  let a0 = extractBits(i32(a), 0u, 8u);
  let a1 = extractBits(i32(a), 8u, 8u);
  let a2 = extractBits(i32(a), 16u, 8u);
  let a3 = extractBits(i32(a), 24u, 8u);
  let b0 = extractBits(i32(b), 0u, 8u);
  let b1 = extractBits(i32(b), 8u, 8u);
  let b2 = extractBits(i32(b), 16u, 8u);
  let b3 = extractBits(i32(b), 24u, 8u);
  return a0 * b0 + a1 * b1 + a2 * b2 + a3 * b3;
}

// 1. Gather FeZealotQ8 embedding [T, 768] + x0_kv [T, 128]
@group(0) @binding(0) var<storage, read> emb_codes: array<u32>;
@group(0) @binding(1) var<storage, read> emb_scales: array<f32>;
@group(0) @binding(2) var<storage, read> tok_ids: array<i32>;
@group(0) @binding(3) var<storage, read_write> x_buf: array<f32>;
@group(0) @binding(4) var<storage, read_write> x0_kv_buf: array<f32>;
@group(0) @binding(5) var<uniform> p_emb: EmbedParams;

@compute @workgroup_size(192)
fn zg_embed(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let t = wg.x;
  let q = lid.x; // 0..191 -> 4 dims each (768)
  if (t >= p_emb.T || q >= 192u) { return; }
  let tid = tok_ids[t];
  var v0 = 0.0;
  var v1 = 0.0;
  var v2 = 0.0;
  var v3 = 0.0;
  if (tid >= 0 && tid < 32768) {
    let sc = emb_scales[u32(tid)];
    let word = emb_codes[u32(tid) * 192u + q];
    v0 = unpack_i8(word, 0u) * sc;
    v1 = unpack_i8(word, 1u) * sc;
    v2 = unpack_i8(word, 2u) * sc;
    v3 = unpack_i8(word, 3u) * sc;
  }
  let base = t * 768u + q * 4u;
  x_buf[base + 0u] = v0;
  x_buf[base + 1u] = v1;
  x_buf[base + 2u] = v2;
  x_buf[base + 3u] = v3;
  if (q < 32u) {
    let kvBase = t * 128u + q * 4u;
    x0_kv_buf[kvBase + 0u] = v0;
    x0_kv_buf[kvBase + 1u] = v1;
    x0_kv_buf[kvBase + 2u] = v2;
    x0_kv_buf[kvBase + 3u] = v3;
  }
}

// 2. RMSNorm (optional) + symmetric dynamic int8 quantization -> packed u32 [T, dim/4] + scales [T]
@group(0) @binding(0) var<storage, read> nq_in: array<f32>;
@group(0) @binding(1) var<storage, read> nq_gain: array<f32>;
@group(0) @binding(2) var<storage, read_write> nq_out_u32: array<u32>;
@group(0) @binding(3) var<storage, read_write> nq_out_sc: array<f32>;
@group(0) @binding(4) var<uniform> p_nq: NormQuantParams;

var<workgroup> wg_sq: array<f32, 256>;
var<workgroup> wg_mx: array<f32, 256>;

@compute @workgroup_size(256)
fn zg_norm_quant_i8(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let t = wg.x;
  let tid = lid.x;
  if (t >= p_nq.T) { return; }
  let dim = p_nq.dim;
  let qCount = dim >> 2u;
  let rowBase = t * dim;

  var sq = 0.0;
  if (p_nq.doNorm != 0u) {
    var i = tid;
    while (i < dim) {
      let v = nq_in[rowBase + i];
      sq += v * v;
      i += 256u;
    }
  }
  wg_sq[tid] = sq;
  workgroupBarrier();
  var s = 128u;
  while (s > 0u) {
    if (tid < s) { wg_sq[tid] += wg_sq[tid + s]; }
    workgroupBarrier();
    s >>= 1u;
  }
  let inv = select(1.0, inverseSqrt(wg_sq[0] / f32(dim) + p_nq.eps), p_nq.doNorm != 0u);

  var amax = 0.0;
  var j = tid;
  while (j < dim) {
    let g = select(1.0, nq_gain[j], p_nq.doNorm != 0u);
    let nv = abs(nq_in[rowBase + j] * inv * g);
    amax = max(amax, nv);
    j += 256u;
  }
  wg_mx[tid] = amax;
  workgroupBarrier();
  s = 128u;
  while (s > 0u) {
    if (tid < s) { wg_mx[tid] = max(wg_mx[tid], wg_mx[tid + s]); }
    workgroupBarrier();
    s >>= 1u;
  }
  let sc = wg_mx[0] / 127.0;
  if (tid == 0u) { nq_out_sc[t] = sc; }
  let invSc = select(0.0, 1.0 / sc, sc > 0.0);

  var q = tid;
  while (q < qCount) {
    let d0 = q * 4u;
    let g0 = select(1.0, nq_gain[d0 + 0u], p_nq.doNorm != 0u);
    let g1 = select(1.0, nq_gain[d0 + 1u], p_nq.doNorm != 0u);
    let g2 = select(1.0, nq_gain[d0 + 2u], p_nq.doNorm != 0u);
    let g3 = select(1.0, nq_gain[d0 + 3u], p_nq.doNorm != 0u);
    let q0 = u32(i32(clamp(round(nq_in[rowBase + d0 + 0u] * inv * g0 * invSc), -127.0, 127.0))) & 0xffu;
    let q1 = u32(i32(clamp(round(nq_in[rowBase + d0 + 1u] * inv * g1 * invSc), -127.0, 127.0))) & 0xffu;
    let q2 = u32(i32(clamp(round(nq_in[rowBase + d0 + 2u] * inv * g2 * invSc), -127.0, 127.0))) & 0xffu;
    let q3 = u32(i32(clamp(round(nq_in[rowBase + d0 + 3u] * inv * g3 * invSc), -127.0, 127.0))) & 0xffu;
    nq_out_u32[t * qCount + q] = q0 | (q1 << 8u) | (q2 << 16u) | (q3 << 24u);
    q += 256u;
  }
}

// 3. W8A8 int8 GEMM: out[t, n] (+)= sum_k (act[t, k] * w[n, k]) * act_sc[t] * w_sc[n]
// Dispatch: workgroups (ceil(N / 64), T, 1), workgroup_size(64)
@group(0) @binding(0) var<storage, read> gm_act: array<u32>;
@group(0) @binding(1) var<storage, read> gm_act_sc: array<f32>;
@group(0) @binding(2) var<storage, read> gm_w: array<u32>;
@group(0) @binding(3) var<storage, read> gm_w_sc: array<f32>;
@group(0) @binding(4) var<storage, read_write> gm_out: array<f32>;
@group(0) @binding(5) var<uniform> p_gm: GemmI8Params;

@compute @workgroup_size(64)
fn zg_gemm_i8(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = gid.x;
  let t = gid.y;
  if (n >= p_gm.N || t >= p_gm.T) { return; }
  let kWords = p_gm.K >> 2u;
  let aBase = t * kWords;
  let wBase = n * kWords;
  var acc: i32 = 0;
  var k = 0u;
  while (k < kWords) {
    acc += dot4_i8(gm_act[aBase + k], gm_w[wBase + k]);
    k += 1u;
  }
  let val = f32(acc) * gm_act_sc[t] * gm_w_sc[n];
  let outIdx = t * p_gm.N + n;
  if (p_gm.addRes != 0u) {
    gm_out[outIdx] += val;
  } else {
    gm_out[outIdx] = val;
  }
}

// 4. Q/K RMSNorm + adjacent-pair 1D RoPE + x0_alpha value skip
// Dispatch: workgroups (T, 1, 1), workgroup_size(14) — 1 thread per Q/K head (12 Q + 2 K) + V skip on tid < 2
@group(0) @binding(0) var<storage, read_write> qr_qkv: array<f32>;
@group(0) @binding(1) var<storage, read> qr_norms: array<f32>; // [1666]: rms_q @ 1536, rms_k @ 1600
@group(0) @binding(2) var<storage, read> qr_inv_freq: array<f32>; // [32]
@group(0) @binding(3) var<storage, read> qr_pos: array<i32>;
@group(0) @binding(4) var<storage, read> qr_x0_kv: array<f32>;
@group(0) @binding(5) var<uniform> p_qr: QkvRopeParams;

@compute @workgroup_size(16)
fn zg_qkv_rope(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let t = wg.x;
  let h = lid.x;
  if (t >= p_qr.T) { return; }
  let rowBase = t * 1024u;
  if (h < 14u) {
    let hBase = rowBase + h * 64u;
    let gnBase = select(1600u, 1536u, h < 12u);
    var sq = 0.0;
    for (var d = 0u; d < 64u; d++) {
      let v = qr_qkv[hBase + d];
      sq += v * v;
    }
    let inv = inverseSqrt(sq / 64.0 + p_qr.eps);
    let posF = f32(qr_pos[t]);
    for (var k = 0u; k < 32u; k++) {
      let ang = posF * qr_inv_freq[k];
      let c = cos(ang);
      let s = sin(ang);
      let v0 = qr_qkv[hBase + 2u * k] * inv * qr_norms[gnBase + 2u * k];
      let v1 = qr_qkv[hBase + 2u * k + 1u] * inv * qr_norms[gnBase + 2u * k + 1u];
      qr_qkv[hBase + 2u * k] = v0 * c - v1 * s;
      qr_qkv[hBase + 2u * k + 1u] = v0 * s + v1 * c;
    }
  } else {
    let vh = h - 14u; // 0 or 1 -> 64 dims each of 128-dim V
    let vBase = rowBase + 896u + vh * 64u;
    let x0Base = t * 128u + vh * 64u;
    for (var d = 0u; d < 64u; d++) {
      qr_qkv[vBase + d] += p_qr.x0Alpha * qr_x0_kv[x0Base + d];
    }
  }
}

// 5. Bidirectional GQA Attention (12 Q / 2 KV heads, head_dim=64) + <|cand|> isolation + sigmoid gate
// Dispatch: workgroups (T, 12, 1), workgroup_size(64)
@group(0) @binding(0) var<storage, read> at_qkv: array<f32>;
@group(0) @binding(1) var<storage, read> at_gate12: array<f32>;
@group(0) @binding(2) var<storage, read> at_docs: array<i32>;
@group(0) @binding(3) var<storage, read> at_cnds: array<i32>;
@group(0) @binding(4) var<storage, read> at_pos: array<i32>;
@group(0) @binding(5) var<storage, read_write> at_out: array<f32>;
@group(0) @binding(6) var<uniform> p_at: AttnParams;

var<workgroup> at_red: array<f32, 64>;

@compute @workgroup_size(64)
fn zg_attn(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let ti = wg.x;
  let h = wg.y;
  let d = lid.x;
  if (ti >= p_at.T || h >= 12u) { return; }
  let kvh = h / 6u;
  let docI = at_docs[ti];
  let cndI = at_cnds[ti];
  let posI = at_pos[ti];
  let jLim = select(p_at.T, p_at.stateLen, cndI == 0 && p_at.stateLen > 0u);
  let qVal = at_qkv[ti * 1024u + h * 64u + d] * 0.125;

  var m_i = -1e30;
  var l_i = 0.0;
  var acc = 0.0;

  for (var tj = 0u; tj < jLim; tj++) {
    var allow = (ti == tj);
    if (!allow) {
      let docJ = at_docs[tj];
      let cndJ = at_cnds[tj];
      let posJ = at_pos[tj];
      if (docI == docJ && docI > 0 && (cndJ == 0 || cndJ == cndI)) {
        if (p_at.isGlobal != 0u || (cndI > 0 && cndJ == 0 && posJ < 5)) {
          allow = true;
        } else {
          let df = abs(posI - posJ);
          if (u32(df) <= p_at.window) { allow = true; }
        }
      }
    }
    let kVal = select(0.0, at_qkv[tj * 1024u + 768u + kvh * 64u + d], allow);
    at_red[d] = select(0.0, qVal * kVal, allow);
    workgroupBarrier();
    var s = 32u;
    while (s > 0u) {
      if (d < s) { at_red[d] += at_red[d + s]; }
      workgroupBarrier();
      s >>= 1u;
    }
    if (allow) {
      let sc = at_red[0];
      let nm = max(m_i, sc);
      let al = select(0.0, exp(m_i - nm), l_i > 0.0);
      let bt = exp(sc - nm);
      l_i = l_i * al + bt;
      m_i = nm;
      let vVal = at_qkv[tj * 1024u + 896u + kvh * 64u + d];
      acc = acc * al + bt * vVal;
    }
    workgroupBarrier();
  }

  let g = 1.0 / (1.0 + exp(-at_gate12[ti * 12u + h]));
  let invL = select(0.0, g / l_i, l_i > 0.0);
  at_out[ti * 768u + h * 64u + d] = acc * invL;
}

// 6. SwiGLU: ff_act[t, i] = silu(ffgu[t, i]) * ffgu[t, ffnDim + i]
@group(0) @binding(0) var<storage, read> sw_ffgu: array<f32>;
@group(0) @binding(1) var<storage, read_write> sw_out: array<f32>;
@group(0) @binding(2) var<uniform> p_sw: SwigluParams;

@compute @workgroup_size(128)
fn zg_swiglu(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let t = gid.y;
  if (t >= p_sw.T || i >= p_sw.ffnDim) { return; }
  let base = t * (p_sw.ffnDim * 2u);
  let g = sw_ffgu[base + i];
  let u = sw_ffgu[base + p_sw.ffnDim + i];
  sw_out[t * p_sw.ffnDim + i] = (g / (1.0 + exp(-g))) * u;
}

// 7. Final RMSNorm(768) + 26-row readout projection -> logits [T, 26]
@group(0) @binding(0) var<storage, read> hd_x: array<f32>;
@group(0) @binding(1) var<storage, read> hd_fnorm: array<f32>;
@group(0) @binding(2) var<storage, read> hd_w: array<f32>;
@group(0) @binding(3) var<storage, read> hd_b: array<f32>;
@group(0) @binding(4) var<storage, read_write> hd_logits: array<f32>;
@group(0) @binding(5) var<uniform> p_hd: HeadsParams;

var<workgroup> hd_norm: array<f32, 768>;
var<workgroup> hd_sq: array<f32, 256>;

@compute @workgroup_size(256)
fn zg_heads26(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let t = wg.x;
  let tid = lid.x;
  if (t >= p_hd.T) { return; }
  let rowBase = t * 768u;
  var sq = 0.0;
  var i = tid;
  while (i < 768u) {
    let v = hd_x[rowBase + i];
    sq += v * v;
    i += 256u;
  }
  hd_sq[tid] = sq;
  workgroupBarrier();
  var s = 128u;
  while (s > 0u) {
    if (tid < s) { hd_sq[tid] += hd_sq[tid + s]; }
    workgroupBarrier();
    s >>= 1u;
  }
  let inv = inverseSqrt(hd_sq[0] / 768.0 + p_hd.eps);
  i = tid;
  while (i < 768u) {
    hd_norm[i] = hd_x[rowBase + i] * inv * hd_fnorm[i];
    i += 256u;
  }
  workgroupBarrier();
  if (tid < p_hd.headRows) {
    var acc = hd_b[tid];
    let wBase = tid * 768u;
    for (var d = 0u; d < 768u; d++) {
      acc += hd_norm[d] * hd_w[wBase + d];
    }
    hd_logits[t * p_hd.headRows + tid] = acc;
  }
}
`
