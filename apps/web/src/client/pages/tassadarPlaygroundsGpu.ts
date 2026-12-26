// Hardware-accelerated WebGL2 GLSL ES 3.00 GPU renderer for the three
// interactive Tassadar / Zeratul / Coalesce 3D blog playgrounds.
//
// All colors use normalized linear/sRGB vec3 floats (zero hex literals).

export interface GlProgramHandle {
  readonly gl: WebGL2RenderingContext
  readonly program: WebGLProgram
  readonly vao: WebGLVertexArrayObject
  readonly uniform: (name: string) => WebGLUniformLocation | null
  readonly resize: (cssW: number, cssH: number) => void
  readonly draw: () => void
  readonly dispose: () => void
}

const FULLSCREEN_VS = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = 0.5 * (p + 1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}
`

export const createFullscreenGl = (
  canvas: HTMLCanvasElement,
  fragmentSource: string
): GlProgramHandle | null => {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance"
  })
  if (gl === null) return null

  const compile = (type: number, src: string): WebGLShader | null => {
    const sh = gl.createShader(type)
    if (sh === null) return null
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh)
      return null
    }
    return sh
  }

  const vs = compile(gl.VERTEX_SHADER, FULLSCREEN_VS)
  const fs = compile(gl.FRAGMENT_SHADER, fragmentSource)
  if (vs === null || fs === null) {
    if (vs !== null) gl.deleteShader(vs)
    if (fs !== null) gl.deleteShader(fs)
    return null
  }

  const program = gl.createProgram()
  if (program === null) return null
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }

  const vao = gl.createVertexArray()
  if (vao === null) {
    gl.deleteProgram(program)
    return null
  }

  const uCache = new Map<string, WebGLUniformLocation | null>()
  const uniform = (name: string): WebGLUniformLocation | null => {
    const hit = uCache.get(name)
    if (hit !== undefined) return hit
    const loc = gl.getUniformLocation(program, name)
    uCache.set(name, loc)
    return loc
  }

  const resize = (cssW: number, cssH: number) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const pw = Math.max(1, Math.round(cssW * dpr))
    const ph = Math.max(1, Math.round(cssH * dpr))
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
    }
    gl.viewport(0, 0, pw, ph)
  }

  const draw = () => {
    gl.useProgram(program)
    gl.bindVertexArray(vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  const dispose = () => {
    gl.deleteVertexArray(vao)
    gl.deleteProgram(program)
  }

  return { gl, program, vao, uniform, resize, draw, dispose }
}

// ---------------------------------------------------------------------------
// Shader 1: Parabolic Attention (2k, -k^2) Manifold & Ch. 233 Softmax Field
// ---------------------------------------------------------------------------
export const PARABOLIC_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2  uRes;
uniform float uTime;
uniform float uQueryX;     // normalized query key in [-1, 1]
uniform float uExact;      // 1.0 = exact, 0.0 = collapsed/wrong
uniform float uBetaNorm;   // beta / 14.0
uniform float uWriteX[16]; // normalized write key positions in [-1, 1]
uniform float uWriteW[16]; // live Coax-WASM softmax weights [0, 1]
uniform float uWriteVal[16]; // +1.0 for target (+V), -1.0 for stale (-V)

const vec3 C_VOID  = vec3(0.0, 0.0, 0.0);
const vec3 C_ICE   = vec3(0.420, 0.765, 0.847);
const vec3 C_OK    = vec3(0.290, 0.871, 0.502);
const vec3 C_ALERT = vec3(0.941, 0.392, 0.345);
const vec3 C_INK   = vec3(0.961, 0.961, 0.969);

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

void main() {
  vec2 uv = vUv;
  vec3 col = C_VOID;

  // Split viewport: top 76% = parabolic manifold (2k, -k^2), bottom 24% = softmax weight bars
  float splitY = 0.24;
  float px = 1.0 / max(uRes.y, 1.0);

  if (uv.y >= splitY) {
    float subY = (uv.y - splitY) / (1.0 - splitY);
    vec2 p = vec2((uv.x - 0.5) * 2.35, subY * 1.32 - 1.12);

    // Subtle hairline grid
    vec2 g = abs(fract(p * 4.0 + 0.5) - 0.5) / max(fwidth(p * 4.0), vec2(1e-4));
    float grid = 1.0 - min(min(g.x, g.y), 1.0);
    col += vec3(0.055) * grid;

    // Axis hairlines
    float axX = smoothstep(0.008, 0.0, abs(p.y));
    float axY = smoothstep(0.008, 0.0, abs(p.x));
    col += vec3(0.11) * max(axX, axY);

    // Exact parabola y = -x^2
    float py = -p.x * p.x;
    float dPara = abs(p.y - py) / sqrt(1.0 + 4.0 * p.x * p.x);
    float curve = smoothstep(0.014, 0.002, dPara);
    float aura  = exp(-dPara * 22.0) * 0.16;
    vec3 accent = mix(C_ALERT, C_ICE, uExact);
    col += accent * (curve * 0.85 + aura);

    // Query tangent hyperplane: y = 2*q*x - q^2 (touches parabola at x = q!)
    float qx = uQueryX;
    float ty = 2.0 * qx * p.x - qx * qx;
    float dTan = abs(p.y - ty) / sqrt(1.0 + 4.0 * qx * qx);
    float tanLine = smoothstep(0.011, 0.0018, dTan);
    float dash = smoothstep(0.35, 0.55, sin(p.x * 42.0 - uTime * 3.0) * 0.5 + 0.5);
    col += mix(C_ALERT, C_OK, uExact) * tanLine * (0.45 + 0.45 * dash);

    // Tangent contact point (q, -q^2)
    vec2 qPt = vec2(qx, -qx * qx);
    float qDist = length(p - qPt);
    float qRing = smoothstep(0.012, 0.002, abs(qDist - 0.052));
    col += mix(C_ALERT, C_OK, uExact) * (qRing * 0.95 + exp(-qDist * 18.0) * 0.35);

    // Vertical projection ray from query down to bottom softmax strip
    float qRay = smoothstep(0.009, 0.0, abs(p.x - qx)) * step(p.y, qPt.y);
    col += accent * qRay * 0.22;

    // 16 memory writes on the parabola, sized & lit by live WASM softmax weight
    for (int i = 0; i < 16; i++) {
      float wx = uWriteX[i];
      float w  = uWriteW[i];
      float isPos = step(0.0, uWriteVal[i]);
      vec2 wPt = vec2(wx, -wx * wx);
      float d = length(p - wPt);
      float r = 0.022 + 0.036 * sqrt(clamp(w, 0.0, 1.0));
      vec3 nodeCol = isPos > 0.5 ? mix(C_ICE, C_OK, uExact) : C_ALERT;
      float core = smoothstep(r, r * 0.45, d);
      float glow = exp(-d * (18.0 - 9.0 * w)) * (0.14 + 0.65 * w);
      col += nodeCol * (core * (0.35 + 0.65 * w) + glow);

      // Draw faint attention chord from active write to query point when weight > 0.04
      if (w > 0.04) {
        float cd = segDist(p, wPt, qPt);
        col += nodeCol * smoothstep(0.009, 0.001, cd) * w * 0.55;
      }
    }
  } else {
    // Bottom 24%: live WASM softmax probability distribution bars
    float sy = uv.y / splitY;
    // Separator hairline
    float sep = smoothstep(px * 3.0, 0.0, abs(uv.y - splitY));
    col += vec3(0.18) * sep;

    float slotF = uv.x * 16.0;
    int idx = clamp(int(floor(slotF)), 0, 15);
    float localX = fract(slotF);
    float w = 0.0;
    float isPos = 0.0;
    for (int i = 0; i < 16; i++) {
      if (i == idx) {
        w = uWriteW[i];
        isPos = step(0.0, uWriteVal[i]);
      }
    }
    float inBarX = smoothstep(0.12, 0.16, localX) * (1.0 - smoothstep(0.84, 0.88, localX));
    float barH = max(0.06, clamp(w, 0.0, 1.0) * 0.82);
    float inBarY = smoothstep(0.08, 0.11, sy) * (1.0 - smoothstep(0.08 + barH, 0.11 + barH, sy));
    vec3 barCol = isPos > 0.5 ? mix(C_ICE, C_OK, uExact) : C_ALERT;

    // Subtle track
    float trackY = smoothstep(0.08, 0.11, sy) * (1.0 - smoothstep(0.90, 0.93, sy));
    col += vec3(0.055) * inBarX * trackY;
    col += barCol * inBarX * inBarY * (0.45 + 0.55 * w);

    // Beta threshold indicator glow on right edge
    float betaY = clamp(uBetaNorm, 0.05, 0.95);
    float bLine = smoothstep(0.025, 0.0, abs(sy - betaY));
    col += C_INK * bLine * 0.12;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`

// ---------------------------------------------------------------------------
// Shader 2: Transformer Residual Stream & ReLU ALU Activation Matrix
// ---------------------------------------------------------------------------
export const RESIDUAL_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2  uRes;
uniform float uTime;
uniform float uModeExact;   // 1.0 = Frozen Exact Core, 0.0 = Pure Neural Guess
uniform float uStatus;      // 0=ready, 1=ok, 2=refused_range, 3=trap_fuel
uniform float uFuel;        // current VM step count
uniform float uLanes[8];    // live activations for 8 residual lanes driven by WASM VM

const vec3 C_VOID  = vec3(0.0, 0.0, 0.0);
const vec3 C_ICE   = vec3(0.420, 0.765, 0.847);
const vec3 C_OK    = vec3(0.290, 0.871, 0.502);
const vec3 C_WARN  = vec3(0.961, 0.620, 0.043);
const vec3 C_ALERT = vec3(0.941, 0.392, 0.345);

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = vUv;
  vec3 col = C_VOID;

  // 12 Transformer layers (left->right) x 8 residual lanes (top->bottom)
  float cols = 12.0;
  float rows = 8.0;
  vec2 cell = vec2(uv.x * cols, (1.0 - uv.y) * rows);
  vec2 id   = floor(cell);
  vec2 f    = fract(cell);

  int laneIdx = clamp(int(id.y), 0, 7);
  float laneAct = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i == laneIdx) laneAct = uLanes[i];
  }

  // Forward signal pulse sweeping left-to-right across the 12 compiled layers
  float wavePos = fract(uTime * 0.55 + uFuel * 0.17) * cols;
  float distW = abs(id.x - wavePos);
  float pulse = exp(-distW * 0.85);

  // Determine exactness & status tint
  vec3 baseCol = C_ICE;
  if (uModeExact < 0.5) {
    // Ch. 235 pure gradient descent student: entropy noise smears across layers
    float n = hash21(id + floor(uTime * 7.0));
    float drift = smoothstep(0.15, 0.95, id.x / cols);
    laneAct = mix(laneAct, n, 0.35 + 0.55 * drift);
    baseCol = mix(C_WARN, C_ALERT, drift);
  } else {
    if (uStatus > 1.5 && uStatus < 2.5) {
      baseCol = C_WARN; // 2^26 clean refusal
    } else if (uStatus >= 2.5) {
      baseCol = C_ALERT; // fuel / stack trap
    } else if (uStatus > 0.5) {
      baseCol = C_OK; // exact Ch. 234 halt
    }
  }

  // Rounded cell SDF
  vec2 q = abs(f - 0.5) - vec2(0.36, 0.30);
  float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.06;
  float inside = smoothstep(0.03, -0.02, sdf);
  float border = smoothstep(0.035, 0.0, abs(sdf));

  float energy = clamp(laneAct * (0.55 + 0.65 * pulse), 0.0, 1.0);
  col += vec3(0.045) * inside;
  col += baseCol * inside * energy * 0.78;
  col += mix(vec3(0.12), baseCol, 0.35 + 0.65 * energy) * border * 0.65;

  // Horizontal residual stream bus lines connecting layers
  float bus = smoothstep(0.06, 0.0, abs(f.y - 0.5)) * (1.0 - inside);
  col += baseCol * bus * (0.08 + 0.32 * laneAct * pulse);

  // Subtle vertical attention routing arcs between lanes 2 (KV) and 5 (ALU)
  if (uModeExact > 0.5 && (id.x == 3.0 || id.x == 7.0 || id.x == 10.0)) {
    float vBus = smoothstep(0.05, 0.0, abs(f.x - 0.5)) * (1.0 - inside);
    col += C_ICE * vBus * 0.25 * pulse;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`

// ---------------------------------------------------------------------------
// Shader 3: Coalesce 3D Pure-GPU Spatial Workspace + Raymarched Floor Dog SDF
// ---------------------------------------------------------------------------
export const COALESCE3D_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2  uRes;
uniform float uTime;
uniform float uYaw;
uniform float uPitch;
uniform vec3  uAccent;         // ice-blue or pink accent rim
uniform float uHandTrack;      // 0.0 or 1.0
uniform float uDogVisible;     // 0.0 -> 1.0 spring-animated 3D floor dog
uniform float uFocusedIdx;     // 0..5 focused pane
uniform float uAlertFlash;     // >0 triggers coral lock-refusal pulse on rim
uniform float uTuiMode;        // 1.0 shows crisp terminal grid fallback overlay
uniform vec4  uPanePos[6];     // xyz = 3D center, w = scale (animated by Coax WASM spring_step!)
uniform vec4  uPaneMeta[6];    // x = minimized [0..1], y = highlighted, z = deleted, w = kind

const vec3 C_VOID  = vec3(0.0, 0.0, 0.0);
const vec3 C_OK    = vec3(0.290, 0.871, 0.502);
const vec3 C_ALERT = vec3(0.941, 0.392, 0.345);
const vec3 C_INK   = vec3(0.961, 0.961, 0.969);

float sdRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a;
  vec3 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

float sdBox3(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

// Procedural 3D Dog Totem SDF resting on the floor grid (y = -1.15)
float sdDog(vec3 p) {
  // Subtle idle breathing lift
  p -= vec3(0.95, -0.88 + 0.02 * sin(uTime * 3.0), 0.85);
  float c = cos(0.45 + 0.15 * sin(uTime * 0.8));
  float s = sin(0.45 + 0.15 * sin(uTime * 0.8));
  p.xz = mat2(c, -s, s, c) * p.xz;

  // Torso
  float d = sdCapsule(p, vec3(-0.22, 0.04, 0.0), vec3(0.20, 0.06, 0.0), 0.13);
  // Head & snout
  d = min(d, length(p - vec3(0.30, 0.22, 0.0)) - 0.125);
  d = min(d, sdCapsule(p, vec3(0.34, 0.20, 0.0), vec3(0.45, 0.18, 0.0), 0.065));
  // Ears
  d = min(d, sdCapsule(p, vec3(0.26, 0.30,  0.08), vec3(0.24, 0.40,  0.10), 0.032));
  d = min(d, sdCapsule(p, vec3(0.26, 0.30, -0.08), vec3(0.24, 0.40, -0.10), 0.032));
  // 4 legs
  d = min(d, sdCapsule(p, vec3( 0.16, 0.0,  0.08), vec3( 0.16, -0.25,  0.08), 0.038));
  d = min(d, sdCapsule(p, vec3( 0.16, 0.0, -0.08), vec3( 0.16, -0.25, -0.08), 0.038));
  d = min(d, sdCapsule(p, vec3(-0.18, 0.0,  0.08), vec3(-0.18, -0.25,  0.08), 0.038));
  d = min(d, sdCapsule(p, vec3(-0.18, 0.0, -0.08), vec3(-0.18, -0.25, -0.08), 0.038));
  // Wagging tail!
  float wag = 0.07 * sin(uTime * 8.0);
  d = min(d, sdCapsule(p, vec3(-0.26, 0.09, 0.0), vec3(-0.40, 0.22, wag), 0.028));
  // Tiny floating mini-screen pedestal beneath the dog
  d = min(d, sdBox3(p - vec3(0.0, -0.27, 0.0), vec3(0.36, 0.02, 0.24)) - 0.01);
  return d;
}

vec3 dogNormal(vec3 p) {
  vec2 e = vec2(0.004, 0.0);
  return normalize(vec3(
    sdDog(p + e.xyy) - sdDog(p - e.xyy),
    sdDog(p + e.yxy) - sdDog(p - e.yxy),
    sdDog(p + e.yyx) - sdDog(p - e.yyx)
  ));
}

void main() {
  vec2 ndc = (gl_FragCoord.xy / uRes) * 2.0 - 1.0;
  ndc.x *= uRes.x / max(uRes.y, 1.0);

  // Orbit camera
  float cy = cos(uYaw);
  float sy = sin(uYaw);
  float cp = cos(uPitch);
  float sp = sin(uPitch);
  vec3 ro = vec3(sy * cp * 4.6, 0.45 + sp * 2.6, cy * cp * 4.6);
  vec3 ta = vec3(0.0, -0.08, 0.0);
  vec3 ww = normalize(ta - ro);
  vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
  vec3 vv = cross(uu, ww);
  vec3 rd = normalize(ndc.x * uu + ndc.y * vv + 1.85 * ww);

  vec3 col = C_VOID;
  vec3 rimTint = mix(uAccent, C_ALERT, clamp(uAlertFlash, 0.0, 1.0));
  float depth = 1e6;

  // 1. Infinite perspective floor grid at y = -1.15
  if (rd.y < -0.002) {
    float tFloor = (-1.15 - ro.y) / rd.y;
    if (tFloor > 0.0 && tFloor < 45.0) {
      depth = tFloor;
      vec3 fp = ro + rd * tFloor;
      vec2 gp = fp.xz * 1.4;
      vec2 grid = abs(fract(gp - 0.5) - 0.5) / max(fwidth(gp), vec2(0.002));
      float line = 1.0 - min(min(grid.x, grid.y), 1.0);
      float fade = exp(-tFloor * 0.14);
      col += mix(vec3(0.16), rimTint, 0.45) * line * fade * 0.42;

      // Subtle radial dock ring under the 3D dog floor slot
      if (uDogVisible > 0.05) {
        float dr = length(fp.xz - vec2(0.95, 0.85));
        float ring = smoothstep(0.035, 0.004, abs(dr - 0.48 * uDogVisible));
        col += rimTint * (ring * 0.9 + exp(-dr * 2.5) * 0.18) * uDogVisible;
      }
    }
  }

  // 2. Raymarch 3D Floor Dog Totem when minimized browser pane is docked on floor
  if (uDogVisible > 0.05) {
    float t = 0.0;
    bool hit = false;
    for (int stepIdx = 0; stepIdx < 48; stepIdx++) {
      vec3 p = ro + rd * t;
      float d = sdDog(p);
      if (d < 0.003) {
        hit = true;
        break;
      }
      t += d;
      if (t > depth || t > 14.0) break;
    }
    if (hit && t < depth) {
      depth = t;
      vec3 hp = ro + rd * t;
      vec3 n = dogNormal(hp);
      float fres = pow(1.0 - max(dot(n, -rd), 0.0), 2.4);
      float diff = max(dot(n, normalize(vec3(0.5, 0.9, 0.6))), 0.0);
      vec3 dogCol = vec3(0.04, 0.05, 0.065) + rimTint * (0.28 * diff + 1.05 * fres);
      col = mix(col, dogCol, clamp(uDogVisible, 0.0, 1.0));
    }
  }

  // 3. Analytical ray-intersected 6 sculpted bevelled obsidian-glass 3D panes
  for (int i = 0; i < 6; i++) {
    vec4 pos = uPanePos[i];
    vec4 meta = uPaneMeta[i];
    if (pos.w < 0.04 || meta.z > 0.5) continue;

    // Pane plane at z = pos.z
    if (abs(rd.z) < 1e-4) continue;
    float t = (pos.z - ro.z) / rd.z;
    if (t <= 0.0 || t >= depth) continue;

    vec3 hp = ro + rd * t;
    vec2 local = (hp.xy - pos.xy) / max(pos.w, 0.05);
    vec2 halfExt = vec2(0.58, 0.36);
    float dBox = sdRoundBox2D(local, halfExt, 0.06);

    if (dBox < 0.06) {
      float focused = 1.0 - step(0.5, abs(float(i) - uFocusedIdx));
      float rimGlow = exp(-max(dBox, 0.0) * 44.0) * (0.35 + 0.45 * focused);
      if (dBox < 0.0) {
        depth = t;
        // Obsidian glass interior with subtle top specular & simulated UI code lines
        vec3 glass = vec3(0.032, 0.036, 0.044);
        float topBar = smoothstep(0.24, 0.26, local.y);
        glass += vec3(0.03) * topBar;

        // Crisp procedural content bars inside pane (code/diff/model/browser glyph feel)
        float rowY = fract((local.y + 0.30) * 8.0);
        float inContent = step(local.y, 0.20) * step(-0.28, local.y) * step(-0.46, local.x);
        float lineMask = smoothstep(0.32, 0.42, rowY) * (1.0 - smoothstep(0.58, 0.68, rowY));
        float lineLen = 0.22 + 0.55 * fract(sin(floor((local.y + 0.30) * 8.0) * 19.3 + float(i) * 7.1) * 437.5);
        float inLen = step(local.x, -0.46 + lineLen);
        glass += mix(vec3(0.18), rimTint, 0.35 + 0.35 * focused) * inContent * lineMask * inLen * 0.55;

        // Status ring glyph top-left of pane
        float rDist = length(local - vec2(-0.46, 0.285));
        float rStroke = smoothstep(0.013, 0.003, abs(rDist - 0.032));
        glass += mix(rimTint, C_OK, focused) * rStroke * 0.95;

        // Bevel Fresnel inner border
        float innerRim = smoothstep(0.024, 0.0, abs(dBox));
        float fres = pow(1.0 - abs(rd.z), 2.0);
        glass += rimTint * (innerRim * (0.65 + 0.55 * focused) + fres * 0.22);
        col = mix(col, glass, 0.94);
      } else {
        col += rimTint * rimGlow * 0.45;
      }
    }
  }

  // 4. Live 3D Hand-Tracking spatial rays when toggled on
  if (uHandTrack > 0.05) {
    vec2 lh = vec2(-0.75 + 0.14 * sin(uTime * 1.7), -0.45 + 0.10 * cos(uTime * 2.1));
    vec2 rh = vec2( 0.75 + 0.14 * cos(uTime * 1.5), -0.42 + 0.10 * sin(uTime * 1.9));
    vec2 tgt = vec2(0.0 + 0.28 * sin(uTime * 0.9), 0.05);
    vec2 paL = ndc - lh, baL = tgt - lh;
    float hL = clamp(dot(paL, baL) / max(dot(baL, baL), 1e-5), 0.0, 1.0);
    float dL = length(paL - baL * hL);
    vec2 paR = ndc - rh, baR = tgt - rh;
    float hR = clamp(dot(paR, baR) / max(dot(baR, baR), 1e-5), 0.0, 1.0);
    float dR = length(paR - baR * hR);
    col += rimTint * (smoothstep(0.012, 0.002, dL) + smoothstep(0.012, 0.002, dR)) * 0.65 * uHandTrack;
    col += C_INK * (smoothstep(0.04, 0.01, length(ndc - lh)) + smoothstep(0.04, 0.01, length(ndc - rh))) * 0.8 * uHandTrack;
    col += rimTint * smoothstep(0.025, 0.004, abs(length(ndc - tgt) - 0.055)) * 0.9 * uHandTrack;
  }

  // 5. Subtle TUI scanline tint when user switches host surface to Psionic Code TUI
  if (uTuiMode > 0.5) {
    float scan = 0.86 + 0.14 * sin(gl_FragCoord.y * 1.5);
    col = mix(col, vec3(dot(col, vec3(0.3, 0.5, 0.2))) * vec3(0.75, 0.95, 0.88), 0.45) * scan;
  }

  // Outer vignette into #000000 OLED void
  float vig = smoothstep(1.65, 0.55, length(ndc * vec2(0.72, 0.95)));
  col *= (0.45 + 0.55 * vig);

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`
