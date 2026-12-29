// Core WebGPU WGSL Compute Kernels for Qwen3 (`Q8_0`, `Q4_0`, `Q6_K`, `F32`)
// Ported directly from `apps/psionic-mobile/native-qwen3/pmc_qwen3_metal.m` to portable
// WebGPU WGSL (zero `shader-f16` required; uses `unpack2x16float` + byte-addressed `u32` arrays
// so every storage buffer stays strictly `<= 64 MiB`).

export const QWEN3_WGSL_SOURCE = /* wgsl */ `
struct RmsParams {
  dim: u32,
  eps: f32,
  _pad0: u32,
  _pad1: u32,
};

struct MatvecParams {
  inDim: u32,
  outDim: u32,
  addRes: u32,
  byteOff: u32,
};

struct QkRopeParams {
  nHeads: u32,
  nKvHeads: u32,
  headDim: u32,
  pos: u32,
  layerIdx: u32,
  maxCtx: u32,
  eps: f32,
  ropeTheta: f32,
};

struct AttnParams {
  nHeads: u32,
  nKvHeads: u32,
  headDim: u32,
  seqLen: u32,
  layerIdx: u32,
  maxCtx: u32,
  _pad0: u32,
  _pad1: u32,
};

struct SwigluParams {
  dim: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

// Byte-level helpers over packed u32 storage arrays (little-endian)
fn read_u8(buf: ptr<storage, array<u32>, read>, byteIdx: u32) -> u32 {
  let w = (*buf)[byteIdx >> 2u];
  let shift = (byteIdx & 3u) * 8u;
  return (w >> shift) & 0xffu;
}

fn read_i8(buf: ptr<storage, array<u32>, read>, byteIdx: u32) -> f32 {
  let w = (*buf)[byteIdx >> 2u];
  let shift = (byteIdx & 3u) * 8u;
  return f32(extractBits(i32(w), shift, 8u));
}

fn read_f16(buf: ptr<storage, array<u32>, read>, byteIdx: u32) -> f32 {
  let lo = read_u8(buf, byteIdx);
  let hi = read_u8(buf, byteIdx + 1u);
  let packed = lo | (hi << 8u);
  return unpack2x16float(packed).x;
}

// 1. RMSNorm: y[i] = x[i] * rsqrt(mean(x^2) + eps) * w[i]
@group(0) @binding(0) var<storage, read> rn_x: array<f32>;
@group(0) @binding(1) var<storage, read> rn_w: array<f32>;
@group(0) @binding(2) var<storage, read_write> rn_y: array<f32>;
@group(0) @binding(3) var<uniform> p_rn: RmsParams;

var<workgroup> rn_red: array<f32, 256>;

@compute @workgroup_size(256)
fn q3_rmsnorm(@builtin(local_invocation_id) lid: vec3<u32>) {
  let tid = lid.x;
  var ss = 0.0;
  var i = tid;
  while (i < p_rn.dim) {
    let v = rn_x[i];
    ss += v * v;
    i += 256u;
  }
  rn_red[tid] = ss;
  workgroupBarrier();
  var s = 128u;
  while (s > 0u) {
    if (tid < s) { rn_red[tid] += rn_red[tid + s]; }
    workgroupBarrier();
    s >>= 1u;
  }
  let inv = inverseSqrt(rn_red[0] / f32(p_rn.dim) + p_rn.eps);
  i = tid;
  while (i < p_rn.dim) {
    rn_y[i] = rn_x[i] * inv * rn_w[i];
    i += 256u;
  }
}

// 2a. Fast Q8_0 GEMV (34 bytes per 32 elems: f16 d + 32x int8 qs)
// Dispatch: workgroups (outDim, 1, 1), workgroup_size(32) — 1 thread per 32-elem block (for d=1024, 1 iter!)
@group(0) @binding(0) var<storage, read> mv_w: array<u32>;
@group(0) @binding(1) var<storage, read> mv_x: array<f32>;
@group(0) @binding(2) var<storage, read_write> mv_y: array<f32>;
@group(0) @binding(3) var<uniform> p_mv: MatvecParams;

var<workgroup> mv_red: array<f32, 32>;

@compute @workgroup_size(32)
fn q3_matvec_q8_0(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let row = wg.x;
  let tid = lid.x;
  if (row >= p_mv.outDim) { return; }
  let blocksPerRow = p_mv.inDim >> 5u;
  let rowBytes = blocksPerRow * 34u;
  let rowBase = p_mv.byteOff + row * rowBytes;

  var sum = 0.0;
  var b = tid;
  while (b < blocksPerRow) {
    let blkOff = rowBase + b * 34u;
    let d = read_f16(&mv_w, blkOff);
    let xBase = b * 32u;
    var acc = 0.0;
    for (var j = 0u; j < 32u; j++) {
      acc += read_i8(&mv_w, blkOff + 2u + j) * mv_x[xBase + j];
    }
    sum += d * acc;
    b += 32u;
  }
  mv_red[tid] = sum;
  workgroupBarrier();
  if (tid < 16u) { mv_red[tid] += mv_red[tid + 16u]; }
  workgroupBarrier();
  if (tid < 8u) { mv_red[tid] += mv_red[tid + 8u]; }
  workgroupBarrier();
  if (tid < 4u) { mv_red[tid] += mv_red[tid + 4u]; }
  workgroupBarrier();
  if (tid < 2u) { mv_red[tid] += mv_red[tid + 2u]; }
  workgroupBarrier();
  if (tid == 0u) {
    let tot = mv_red[0] + mv_red[1];
    let dst = p_mv.addRes >> 1u;
    if ((p_mv.addRes & 1u) != 0u) { mv_y[dst + row] += tot; }
    else { mv_y[dst + row] = tot; }
  }
}

// 2b. Q4_0 GEMV (18 bytes per 32 elems: f16 d + 16x split-half nibbles)
@compute @workgroup_size(32)
fn q3_matvec_q4_0(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let row = wg.x;
  let tid = lid.x;
  if (row >= p_mv.outDim) { return; }
  let blocksPerRow = p_mv.inDim >> 5u;
  let rowBytes = blocksPerRow * 18u;
  let rowBase = p_mv.byteOff + row * rowBytes;

  var sum = 0.0;
  var b = tid;
  while (b < blocksPerRow) {
    let blkOff = rowBase + b * 18u;
    let d = read_f16(&mv_w, blkOff);
    let xBase = b * 32u;
    var acc = 0.0;
    for (var j = 0u; j < 16u; j++) {
      let qb = read_u8(&mv_w, blkOff + 2u + j);
      let q0 = f32(i32(qb & 0x0fu) - 8);
      let q1 = f32(i32(qb >> 4u) - 8);
      acc += q0 * mv_x[xBase + j] + q1 * mv_x[xBase + 16u + j];
    }
    sum += d * acc;
    b += 32u;
  }
  mv_red[tid] = sum;
  workgroupBarrier();
  if (tid < 16u) { mv_red[tid] += mv_red[tid + 16u]; }
  workgroupBarrier();
  if (tid < 8u) { mv_red[tid] += mv_red[tid + 8u]; }
  workgroupBarrier();
  if (tid < 4u) { mv_red[tid] += mv_red[tid + 4u]; }
  workgroupBarrier();
  if (tid < 2u) { mv_red[tid] += mv_red[tid + 2u]; }
  workgroupBarrier();
  if (tid == 0u) {
    let tot = mv_red[0] + mv_red[1];
    let dst = p_mv.addRes >> 1u;
    if ((p_mv.addRes & 1u) != 0u) { mv_y[dst + row] += tot; }
    else { mv_y[dst + row] = tot; }
  }
}

// 2b2. Q4_1 GEMV (20 bytes per 32 elems: f16 d, f16 m, 16x split-half unsigned nibbles)
@compute @workgroup_size(32)
fn q3_matvec_q4_1(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let row = wg.x;
  let tid = lid.x;
  if (row >= p_mv.outDim) { return; }
  let blocksPerRow = p_mv.inDim >> 5u;
  let rowBytes = blocksPerRow * 20u;
  let rowBase = p_mv.byteOff + row * rowBytes;

  var sum = 0.0;
  var b = tid;
  while (b < blocksPerRow) {
    let blkOff = rowBase + b * 20u;
    let d = read_f16(&mv_w, blkOff);
    let m = read_f16(&mv_w, blkOff + 2u);
    let xBase = b * 32u;
    var accQ = 0.0;
    var accX = 0.0;
    for (var j = 0u; j < 16u; j++) {
      let qb = read_u8(&mv_w, blkOff + 4u + j);
      let x0 = mv_x[xBase + j];
      let x1 = mv_x[xBase + 16u + j];
      accQ += f32(qb & 0x0fu) * x0 + f32(qb >> 4u) * x1;
      accX += x0 + x1;
    }
    sum += d * accQ + m * accX;
    b += 32u;
  }
  mv_red[tid] = sum;
  workgroupBarrier();
  if (tid < 16u) { mv_red[tid] += mv_red[tid + 16u]; }
  workgroupBarrier();
  if (tid < 8u) { mv_red[tid] += mv_red[tid + 8u]; }
  workgroupBarrier();
  if (tid < 4u) { mv_red[tid] += mv_red[tid + 4u]; }
  workgroupBarrier();
  if (tid < 2u) { mv_red[tid] += mv_red[tid + 2u]; }
  workgroupBarrier();
  if (tid == 0u) {
    let tot = mv_red[0] + mv_red[1];
    let dst = p_mv.addRes >> 1u;
    if ((p_mv.addRes & 1u) != 0u) { mv_y[dst + row] += tot; }
    else { mv_y[dst + row] = tot; }
  }
}

// 2c. Q6_K GEMV (210 bytes per 256 elems: ql[128], qh[64], sc[16], f16 d)
@compute @workgroup_size(32)
fn q3_matvec_q6_k(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let row = wg.x;
  let tid = lid.x;
  if (row >= p_mv.outDim) { return; }
  let blocksPerRow = p_mv.inDim >> 8u;
  let rowBytes = blocksPerRow * 210u;
  let rowBase = p_mv.byteOff + row * rowBytes;

  var sum = 0.0;
  for (var b = 0u; b < blocksPerRow; b++) {
    let blk = rowBase + b * 210u;
    let d = read_f16(&mv_w, blk + 208u);
    var idx = tid;
    while (idx < 256u) {
      let halfIdx = idx >> 7u;
      let inHalf = idx & 127u;
      let quad = inHalf >> 5u;
      let l = inHalf & 31u;
      let isIdx = l >> 4u;
      let qlByte = read_u8(&mv_w, blk + halfIdx * 64u + l + select(0u, 32u, (quad & 1u) != 0u));
      let ql4 = select(qlByte & 0x0fu, qlByte >> 4u, quad >= 2u);
      let qh2 = (read_u8(&mv_w, blk + 128u + halfIdx * 32u + l) >> (quad * 2u)) & 3u;
      let q = f32(i32(ql4 | (qh2 << 4u)) - 32);
      let sc = read_i8(&mv_w, blk + 192u + halfIdx * 8u + isIdx + quad * 2u);
      sum += d * sc * q * mv_x[b * 256u + idx];
      idx += 32u;
    }
  }
  mv_red[tid] = sum;
  workgroupBarrier();
  if (tid < 16u) { mv_red[tid] += mv_red[tid + 16u]; }
  workgroupBarrier();
  if (tid < 8u) { mv_red[tid] += mv_red[tid + 8u]; }
  workgroupBarrier();
  if (tid < 4u) { mv_red[tid] += mv_red[tid + 4u]; }
  workgroupBarrier();
  if (tid < 2u) { mv_red[tid] += mv_red[tid + 2u]; }
  workgroupBarrier();
  if (tid == 0u) {
    let tot = mv_red[0] + mv_red[1];
    let dst = p_mv.addRes >> 1u;
    if ((p_mv.addRes & 1u) != 0u) { mv_y[dst + row] += tot; }
    else { mv_y[dst + row] = tot; }
  }
}

// 3. Fused Qwen3 per-head Q/K RMSNorm + NeoX split-half RoPE + F32 KV Cache Store
// Dispatch: workgroups (nHeads + nKvHeads, 1, 1), workgroup_size(128)
@group(0) @binding(0) var<storage, read_write> qr_q: array<f32>;
@group(0) @binding(1) var<storage, read_write> qr_k: array<f32>;
@group(0) @binding(2) var<storage, read> qr_v: array<f32>;
@group(0) @binding(3) var<storage, read> qr_qn: array<f32>;
@group(0) @binding(4) var<storage, read> qr_kn: array<f32>;
@group(0) @binding(5) var<storage, read_write> qr_kv_k: array<f32>;
@group(0) @binding(6) var<storage, read_write> qr_kv_v: array<f32>;
@group(0) @binding(7) var<uniform> p_qr: QkRopeParams;

var<workgroup> qr_buf: array<f32, 128>;
var<workgroup> qr_sq: array<f32, 128>;

@compute @workgroup_size(128)
fn q3_qk_norm_rope_store(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let isQ = wg.x < p_qr.nHeads;
  let h = select(wg.x - p_qr.nHeads, wg.x, isQ);
  let tid = lid.x;
  if (!isQ && h >= p_qr.nKvHeads) { return; }

  let inDim = tid < p_qr.headDim;
  var v = 0.0;
  if (inDim) {
    v = select(qr_k[h * p_qr.headDim + tid], qr_q[h * p_qr.headDim + tid], isQ);
  }
  qr_buf[tid] = v;
  qr_sq[tid] = v * v;
  workgroupBarrier();
  var s = 64u;
  while (s > 0u) {
    if (tid < s) { qr_sq[tid] += qr_sq[tid + s]; }
    workgroupBarrier();
    s >>= 1u;
  }
  let inv = inverseSqrt(qr_sq[0] / f32(p_qr.headDim) + p_qr.eps);
  if (inDim) {
    let nw = select(qr_kn[tid], qr_qn[tid], isQ);
    qr_buf[tid] = qr_buf[tid] * inv * nw;
  }
  workgroupBarrier();

  if (inDim) {
    let halfD = p_qr.headDim >> 1u;
    let pairI = select(tid - halfD, tid, tid < halfD);
    let freq = pow(p_qr.ropeTheta, -f32(2u * pairI) / f32(p_qr.headDim));
    let angle = f32(p_qr.pos) * freq;
    let c = cos(angle);
    let sn = sin(angle);
    let x0 = qr_buf[pairI];
    let x1 = qr_buf[pairI + halfD];
    let rot = select(x1 * c + x0 * sn, x0 * c - x1 * sn, tid < halfD);

    if (isQ) {
      qr_q[h * p_qr.headDim + tid] = rot;
    } else {
      qr_k[h * p_qr.headDim + tid] = rot;
      let kvDim = p_qr.nKvHeads * p_qr.headDim;
      let kvBase = (p_qr.layerIdx * p_qr.maxCtx + p_qr.pos) * kvDim + h * p_qr.headDim;
      qr_kv_k[kvBase + tid] = rot;
      qr_kv_v[kvBase + tid] = qr_v[h * p_qr.headDim + tid];
    }
  }
}

// 4. Online-softmax Causal GQA Attention
// Dispatch: workgroups (nHeads, 1, 1), workgroup_size(128)
@group(0) @binding(0) var<storage, read> at_q: array<f32>;
@group(0) @binding(1) var<storage, read> at_kv_k: array<f32>;
@group(0) @binding(2) var<storage, read> at_kv_v: array<f32>;
@group(0) @binding(3) var<storage, read_write> at_out: array<f32>;
@group(0) @binding(4) var<uniform> p_at: AttnParams;

var<workgroup> at_red: array<f32, 128>;

@compute @workgroup_size(128)
fn q3_gqa_attention(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let h = wg.x;
  let tid = lid.x;
  if (h >= p_at.nHeads) { return; }
  let inDim = tid < p_at.headDim;
  let kvMul = p_at.nHeads / p_at.nKvHeads;
  let kvh = h / kvMul;
  let kvDim = p_at.nKvHeads * p_at.headDim;
  let scale = inverseSqrt(f32(p_at.headDim));
  var qVal = 0.0;
  if (inDim) {
    qVal = at_q[h * p_at.headDim + tid] * scale;
  }
  let layerBase = p_at.layerIdx * p_at.maxCtx * kvDim + kvh * p_at.headDim;

  var mMax = -1e30;
  var lSum = 0.0;
  var acc = 0.0;

  for (var t = 0u; t < p_at.seqLen; t++) {
    let off = layerBase + t * kvDim + tid;
    var prod = 0.0;
    if (inDim) {
      prod = qVal * at_kv_k[off];
    }
    at_red[tid] = prod;
    workgroupBarrier();
    var s = 64u;
    while (s > 0u) {
      if (tid < s) { at_red[tid] += at_red[tid + s]; }
      workgroupBarrier();
      s >>= 1u;
    }
    let score = at_red[0];
    let newMax = max(mMax, score);
    let corr = exp(mMax - newMax);
    let w = exp(score - newMax);
    lSum = lSum * corr + w;
    if (inDim) {
      acc = acc * corr + w * at_kv_v[off];
    }
    mMax = newMax;
    workgroupBarrier();
  }
  if (inDim) {
    at_out[h * p_at.headDim + tid] = select(0.0, acc / lSum, lSum > 0.0);
  }
}

// 5. SwiGLU: gate[i] = silu(gate[i]) * up[i]
@group(0) @binding(0) var<storage, read_write> sw_gate: array<f32>;
@group(0) @binding(1) var<storage, read> sw_up: array<f32>;
@group(0) @binding(2) var<uniform> p_sw: SwigluParams;

@compute @workgroup_size(128)
fn q3_swiglu(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= p_sw.dim) { return; }
  let g = sw_gate[i];
  sw_gate[i] = (g / (1.0 + exp(-g))) * sw_up[i];
}
`
