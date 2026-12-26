import { Effect, Stream } from "effect"
import { Mount } from "effect/ui"
import {
  COALESCE3D_FS,
  createFullscreenGl,
  PARABOLIC_FS,
  RESIDUAL_FS
} from "./tassadarPlaygroundsGpu.ts"
import {
  loadTassadarWasm,
  sha256Hex,
  TASSADAR_COAX_WASM_BYTES,
  type TassadarWasmExports
} from "./tassadarPlaygroundsWasm.ts"

const STYLE_ID = "oa-tassadar-playgrounds-css"

const PLAYGROUND_CSS = `
.oa-pg {
  margin: 24px 0 28px;
  border: 1px solid var(--oa-hairline);
  border-radius: 12px;
  background: var(--oa-surface-0, var(--oa-surface-1));
  overflow: hidden;
  font-family: var(--font-sans);
}
.oa-pg-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--oa-hairline-subtle);
}
.oa-pg-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--oa-ink-primary);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 18px;
}
.oa-pg-ring {
  width: 9px;
  height: 9px;
  border-radius: 9999px;
  border: 1.5px solid var(--oa-sem-info);
  box-sizing: border-box;
  flex: none;
}
.oa-pg-ring[data-tone="ok"] { border-color: var(--oa-sem-ok); }
.oa-pg-ring[data-tone="warn"] { border-color: var(--oa-sem-warn); }
.oa-pg-ring[data-tone="alert"] { border-color: var(--oa-sem-alert); }
.oa-pg-meta {
  color: var(--oa-ink-muted);
  font-size: 12px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.oa-pg-canvas-wrap {
  position: relative;
  width: 100%;
  background: var(--oa-void);
  border-bottom: 1px solid var(--oa-hairline-subtle);
  overflow: hidden;
  touch-action: none;
}
.oa-pg-canvas {
  display: block;
  width: 100%;
  cursor: crosshair;
}
.oa-pg-hud {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 14px;
  padding: 7px 14px;
  background: var(--oa-void);
  border-bottom: 1px solid var(--oa-hairline-subtle);
  font-size: 12px;
  line-height: 16px;
  color: var(--oa-ink-muted);
  font-variant-numeric: tabular-nums;
}
.oa-pg-hud strong {
  color: var(--oa-ink-primary);
  font-weight: 500;
}
.oa-pg-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
}
.oa-pg-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.oa-pg-label {
  color: var(--oa-ink-muted);
  font-size: 12px;
  line-height: 16px;
  margin-right: 4px;
  min-width: 58px;
}
.oa-pg-btn {
  appearance: none;
  border: 1px solid var(--oa-hairline);
  border-radius: 8px;
  background: var(--oa-surface-1);
  color: var(--oa-ink-body);
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 450;
  line-height: 16px;
  padding: 6px 10px;
  cursor: pointer;
  transition: color 140ms ease, border-color 140ms ease, background-color 140ms ease;
}
.oa-pg-btn:hover {
  color: var(--oa-ink-primary);
  border-color: var(--oa-hairline-strong);
}
.oa-pg-btn[data-active="true"] {
  background: var(--oa-ink-primary);
  border-color: var(--oa-ink-primary);
  color: var(--oa-void);
  font-weight: 500;
}
.oa-pg-btn[data-tone="alert"] {
  border-color: var(--oa-sem-alert);
  color: var(--oa-ink-primary);
}
.oa-pg-btn[data-tone="ok"] {
  border-color: var(--oa-sem-ok);
  color: var(--oa-ink-primary);
}
.oa-pg-slider {
  flex: 1 1 140px;
  accent-color: var(--oa-ink-primary);
  cursor: pointer;
}
.oa-pg-input,
.oa-pg-textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--oa-hairline);
  border-radius: 8px;
  background: var(--oa-void);
  color: var(--oa-ink-primary);
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 18px;
  padding: 8px 10px;
  outline: none;
}
.oa-pg-input:focus,
.oa-pg-textarea:focus {
  border-color: var(--oa-hairline-strong);
}
.oa-pg-textarea {
  min-height: 76px;
  resize: vertical;
}
.oa-pg-out {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--oa-hairline-subtle);
  border-radius: 8px;
  background: var(--oa-void);
  color: var(--oa-ink-body);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}
.oa-pg-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--oa-ink-muted);
  font-variant-numeric: tabular-nums;
}
.oa-pg-stats strong {
  color: var(--oa-ink-primary);
  font-weight: 500;
}
.oa-pg-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--oa-sem-warn);
  border-radius: 8px;
  background: var(--oa-surface-1);
  color: var(--oa-ink-primary);
  font-size: 12.5px;
}
.oa-pg-hint {
  color: var(--oa-ink-muted);
  font-size: 12px;
  line-height: 17px;
  margin: 0;
}
`

const ensureStyles = () => {
  if (typeof document === "undefined") return
  if (document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = PLAYGROUND_CSS
  document.head.appendChild(style)
}

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className !== undefined && className.length > 0) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const mkBtn = (label: string, onClick: () => void, active = false): HTMLButtonElement => {
  const b = el("button", "oa-pg-btn", label)
  b.type = "button"
  if (active) b.dataset["active"] = "true"
  b.addEventListener("click", onClick)
  return b
}

// ===========================================================================
// PLAYGROUND 1: Parabolic Attention (2k, -k^2) & Ch. 233 Precision Lab
// ===========================================================================
const mountParabolicPlayground = (hostEl: HTMLElement): (() => void) => {
  ensureStyles()
  let disposed = false
  let rafId = 0

  let fmt = 0 // 0=BF16, 1=FP32, 2=HullV2, 3=F64
  let traceLen = 65536
  let beta = 9.0
  let queryKey = 256
  let attackMode: "same" | "near" = "same"
  let wasm: TassadarWasmExports | null = null

  const root = el("div", "oa-pg")
  root.dataset["testid"] = "playground-parabolic-hull"

  const head = el("div", "oa-pg-head")
  const titleWrap = el("span", "oa-pg-title")
  const ring = el("span", "oa-pg-ring")
  const titleText = el("span", "", "Parabolic memory (2k, -k²) precision lab")
  titleWrap.append(ring, titleText)
  const meta = el("span", "oa-pg-meta", `Coax WASM (${TASSADAR_COAX_WASM_BYTES} B) · WebGL2`)
  head.append(titleWrap, meta)

  const canvasWrap = el("div", "oa-pg-canvas-wrap")
  const canvas = el("canvas", "oa-pg-canvas")
  canvas.style.height = "250px"
  const hud = el("div", "oa-pg-hud")
  const hudStatus = el("span", "")
  const hudLogit = el("span", "")
  hud.append(hudStatus, hudLogit)
  canvasWrap.append(hud, canvas)

  const body = el("div", "oa-pg-body")

  // Format row
  const fmtRow = el("div", "oa-pg-row")
  fmtRow.append(el("span", "oa-pg-label", "Format"))
  const fmtSpecs = [
    { id: 0, label: "BF16" },
    { id: 1, label: "FP32" },
    { id: 2, label: "Hull v2 (FP32)" },
    { id: 3, label: "F64" }
  ] as const
  const fmtButtons: Array<HTMLButtonElement> = []

  // Trace length row
  const lenRow = el("div", "oa-pg-row")
  lenRow.append(el("span", "oa-pg-label", "Steps T"))
  const lenSpecs = [64, 1024, 4096, 65536] as const
  const lenButtons: Array<HTMLButtonElement> = []

  // Beta slider row
  const betaRow = el("div", "oa-pg-row")
  const betaLabel = el("span", "oa-pg-label", "Beta β")
  const betaSlider = el("input", "oa-pg-slider")
  betaSlider.type = "range"
  betaSlider.min = "1.0"
  betaSlider.max = "14.0"
  betaSlider.step = "0.1"
  betaSlider.value = String(beta)
  const betaVal = el("span", "oa-pg-meta", "9.0 (bound 8.29)")
  betaRow.append(betaLabel, betaSlider, betaVal)

  // Attack mode + Query key row
  const modeRow = el("div", "oa-pg-row")
  modeRow.append(el("span", "oa-pg-label", "Stream"))
  const sameBtn = mkBtn("Same-key overwrite", () => {
    attackMode = "same"
    syncUi()
  }, true)
  const nearBtn = mkBtn("Neighbor k - 1", () => {
    attackMode = "near"
    syncUi()
  }, false)
  modeRow.append(sameBtn, nearBtn)

  const stats = el("div", "oa-pg-stats")
  const hint = el(
    "p",
    "oa-pg-hint",
    "Drag horizontally across the parabola to sweep query key q. Switch BF16 → Hull v2 at T = 65,536 to watch the Coax WASM kernel snap recall from 0% to 100.00%."
  )

  // State arrays uploaded directly to WebGL2 uniforms
  const writeX = new Float32Array(16)
  const writeW = new Float32Array(16)
  const writeVal = new Float32Array(16)
  let exactNow = false
  let predNow = 0
  let maxWeightNow = 0
  let topLogitNow = 0
  let secondLogitNow = 0

  const recompute = () => {
    const V = 1000
    const logits = new Float64Array(16)
    const vals = new Float64Array(16)
    const keys = new Int32Array(16)
    const times = new Int32Array(16)

    for (let i = 0; i < 16; i += 1) {
      if (attackMode === "same") {
        // 15 stale writes of -V at key q, plus 1 latest write of +V at t = T - 1
        keys[i] = queryKey
        times[i] = i === 15 ? traceLen - 1 : Math.floor((i * (traceLen - 2)) / 15)
        vals[i] = i === 15 ? V : -V
        writeX[i] = ((queryKey / 512) * 1.6 - 0.8) + (i - 15) * 0.028
      } else {
        // Ch. 233 adversarial neighbor stream: 1 write of +V to k, 15 writes of -V to k - 1
        keys[i] = i === 0 ? queryKey : Math.max(1, queryKey - 1)
        times[i] = i === 0 ? 0 : Math.floor(((i) * (traceLen - 1)) / 15)
        vals[i] = i === 0 ? V : -V
        writeX[i] = ((keys[i]! / 512) * 1.6 - 0.8) + (i - 7.5) * 0.032
      }
      writeVal[i] = vals[i]! > 0 ? 1.0 : -1.0
      logits[i] =
        wasm !== null
          ? wasm.ch233_logit(keys[i]!, queryKey, times[i]!, traceLen, beta, fmt)
          : 0
    }

    let maxL = -Infinity
    for (let i = 0; i < 16; i += 1) {
      if (logits[i]! > maxL) maxL = logits[i]!
    }
    let sumExp = 0
    const exps = new Float64Array(16)
    for (let i = 0; i < 16; i += 1) {
      const d = logits[i]! - maxL
      const e = d < -700 ? 0 : Math.exp(d)
      exps[i] = e
      sumExp += e
    }
    let mixed = 0
    let maxW = 0
    const targetIdx = attackMode === "same" ? 15 : 0
    const runnerIdx = attackMode === "same" ? 14 : 15
    topLogitNow = logits[targetIdx] ?? 0
    secondLogitNow = logits[runnerIdx] ?? 0

    for (let i = 0; i < 16; i += 1) {
      const w = sumExp > 0 ? exps[i]! / sumExp : 0
      writeW[i] = w
      if (w > maxW) maxW = w
      mixed += w * vals[i]!
    }
    predNow = Math.round(mixed)
    exactNow = predNow === V
    maxWeightNow = writeW[targetIdx] ?? maxW

    ring.dataset["tone"] = exactNow ? "ok" : "alert"
    betaVal.textContent = `${beta.toFixed(1)} (bound 8.29)`
    hudStatus.innerHTML = `Target <strong>+${V}</strong>, read <strong>${predNow}</strong> (${
      exactNow ? "exact" : "collapsed"
    })`
    hudLogit.innerHTML = `q = <strong>${queryKey}</strong> · w* = <strong>${maxWeightNow.toFixed(4)}</strong>`
    stats.innerHTML = `<span>WASM winner logit <strong>${topLogitNow.toFixed(
      1
    )}</strong></span><span>Runner-up <strong>${secondLogitNow.toFixed(
      1
    )}</strong></span><span>Margin <strong>${(topLogitNow - secondLogitNow).toFixed(
      2
    )}</strong></span><span>Max abs err <strong>${Math.abs(predNow - V)}</strong></span>`
  }

  const syncUi = () => {
    fmtButtons.forEach((b, idx) => {
      b.dataset["active"] = fmtSpecs[idx]?.id === fmt ? "true" : "false"
    })
    lenButtons.forEach((b, idx) => {
      b.dataset["active"] = lenSpecs[idx] === traceLen ? "true" : "false"
    })
    sameBtn.dataset["active"] = attackMode === "same" ? "true" : "false"
    nearBtn.dataset["active"] = attackMode === "near" ? "true" : "false"
    recompute()
  }

  for (const spec of fmtSpecs) {
    const b = mkBtn(spec.label, () => {
      fmt = spec.id
      syncUi()
    }, spec.id === fmt)
    fmtButtons.push(b)
    fmtRow.append(b)
  }

  for (const tl of lenSpecs) {
    const b = mkBtn(tl >= 1024 ? `${tl / 1024}K` : String(tl), () => {
      traceLen = tl
      syncUi()
    }, tl === traceLen)
    lenButtons.push(b)
    lenRow.append(b)
  }

  betaSlider.addEventListener("input", () => {
    beta = Number.parseFloat(betaSlider.value)
    recompute()
  })

  // Drag on GPU canvas to sweep query key q in [16, 512]
  let dragging = false
  const updateQueryFromClientX = (clientX: number) => {
    const rect = canvas.getBoundingClientRect()
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(rect.width, 1)))
    queryKey = Math.max(16, Math.min(512, Math.round(16 + frac * 496)))
    recompute()
  }
  canvas.addEventListener("pointerdown", (ev) => {
    dragging = true
    canvas.setPointerCapture(ev.pointerId)
    updateQueryFromClientX(ev.clientX)
  })
  canvas.addEventListener("pointermove", (ev) => {
    if (!dragging) return
    updateQueryFromClientX(ev.clientX)
  })
  canvas.addEventListener("pointerup", () => {
    dragging = false
  })

  body.append(fmtRow, lenRow, betaRow, modeRow, stats, hint)
  root.append(head, canvasWrap, body)
  hostEl.replaceChildren(root)

  const gpu = createFullscreenGl(canvas, PARABOLIC_FS)
  if (gpu === null) {
    meta.textContent = `Coax WASM (${TASSADAR_COAX_WASM_BYTES} B) · Canvas fallback`
  }

  void loadTassadarWasm().then((exports) => {
    if (disposed) return
    wasm = exports
    syncUi()
  })

  const t0 = performance.now()
  const frame = (now: number) => {
    if (disposed) return
    if (gpu !== null) {
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        gpu.resize(rect.width, rect.height)
        const { gl } = gpu
        gl.useProgram(gpu.program)
        gl.uniform2f(gpu.uniform("uRes"), canvas.width, canvas.height)
        gl.uniform1f(gpu.uniform("uTime"), (now - t0) * 0.001)
        gl.uniform1f(gpu.uniform("uQueryX"), (queryKey / 512) * 1.6 - 0.8)
        gl.uniform1f(gpu.uniform("uExact"), exactNow ? 1.0 : 0.0)
        gl.uniform1f(gpu.uniform("uBetaNorm"), beta / 14.0)
        gl.uniform1fv(gpu.uniform("uWriteX"), writeX)
        gl.uniform1fv(gpu.uniform("uWriteW"), writeW)
        gl.uniform1fv(gpu.uniform("uWriteVal"), writeVal)
        gpu.draw()
      }
    }
    rafId = requestAnimationFrame(frame)
  }
  syncUi()
  rafId = requestAnimationFrame(frame)

  return () => {
    disposed = true
    cancelAnimationFrame(rafId)
    gpu?.dispose()
    hostEl.replaceChildren()
  }
}

// ===========================================================================
// PLAYGROUND 2: Live Coax-WASM exec-vm-v1 + GPU Residual-Stream Matrix
// ===========================================================================
const OPCODE_MAP: Record<string, number> = {
  push: 0,
  get: 1,
  set: 2,
  add: 3,
  sub: 4,
  mul: 5,
  load: 6,
  store: 7,
  brif: 8,
  out: 9,
  ret: 10
}

interface ExecPreset {
  readonly id: string
  readonly label: string
  readonly code: string
  readonly neuralGuess: string
}

const EXEC_PRESETS: ReadonlyArray<ExecPreset> = [
  {
    id: "sum42",
    label: "12 + 30",
    code: "push 12; push 30; add; out; ret",
    neuralGuess: "42 (easy 2-digit mental math)"
  },
  {
    id: "sum10",
    label: "Sum 1..10",
    code: "push 10; set 0; push 0; set 1; get 1; get 0; add; set 1; get 0; push 1; sub; set 0; get 0; brif 4; get 1; out; ret",
    neuralGuess: "54 (off-by-one loop drift at step 39)"
  },
  {
    id: "fact10",
    label: "Fact 10",
    code: "push 10; set 0; push 1; set 1; get 1; get 0; mul; set 1; get 0; push 1; sub; set 0; get 0; brif 4; get 1; out; ret",
    neuralGuess: "3,628,400 (hallucinated middle digits)"
  },
  {
    id: "diff",
    label: "Diff hunk",
    code: "push 142; push 18; add; push 5; sub; push 12; add; out; ret",
    neuralGuess: "165 (miscounted hunk offset → broken patch)"
  },
  {
    id: "fact12",
    label: "Fact 12 (2^26)",
    code: "push 12; set 0; push 1; set 1; get 1; get 0; mul; set 1; get 0; push 1; sub; set 0; get 0; brif 4; get 1; out; ret",
    neuralGuess: "479,001,200 (silent wrong guess instead of clean refusal)"
  },
  {
    id: "trap",
    label: "Loop trap",
    code: "push 1; brif 0; ret",
    neuralGuess: "Loops indefinitely without fuel enforcement"
  }
]

const parseAssembly = (text: string): Array<[number, number]> | { readonly error: string } => {
  const tokens = text
    .split(/[;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("//"))
  if (tokens.length === 0) return { error: "Empty program" }
  const out: Array<[number, number]> = []
  for (let i = 0; i < tokens.length; i += 1) {
    const parts = tokens[i]!.split(/\s+/)
    const opName = (parts[0] ?? "").toLowerCase()
    const code = OPCODE_MAP[opName]
    if (code === undefined) return { error: `Unknown opcode "${opName}" at instr ${i}` }
    const arg = parts[1] !== undefined ? Number.parseInt(parts[1], 10) : 0
    if (!Number.isFinite(arg)) return { error: `Invalid integer arg at instr ${i}` }
    out.push([code, arg])
  }
  return out
}

const STATUS_LABELS: Record<number, { readonly label: string; readonly tone: "info" | "ok" | "warn" | "alert" }> = {
  0: { label: "running", tone: "info" },
  1: { label: "ok", tone: "ok" },
  2: { label: "refused:range_2p26", tone: "warn" },
  3: { label: "trap:out_of_fuel", tone: "alert" },
  4: { label: "trap:stack", tone: "alert" },
  5: { label: "trap:mem", tone: "alert" },
  6: { label: "trap:ip", tone: "alert" }
}

const mountExecVmPlayground = (hostEl: HTMLElement): (() => void) => {
  ensureStyles()
  let disposed = false
  let rafId = 0
  let animTimer: ReturnType<typeof setInterval> | null = null
  let wasm: TassadarWasmExports | null = null
  let modeExact = true
  let activePreset = EXEC_PRESETS[2]! // Fact 10 by default — impressive multi-step loop!
  let lastStatus = 0
  let lastFuel = 0
  const lanes = new Float32Array([0.3, 0.2, 0.2, 0.2, 0.1, 0.1, 0.1, 0.1])

  const root = el("div", "oa-pg")
  root.dataset["testid"] = "playground-exec-vm"

  const head = el("div", "oa-pg-head")
  const titleWrap = el("span", "oa-pg-title")
  const ring = el("span", "oa-pg-ring")
  titleWrap.append(ring, el("span", "", "Live exec-vm-v1 WebAssembly core + residual stream"))
  const meta = el("span", "oa-pg-meta", `Coax WASM (${TASSADAR_COAX_WASM_BYTES} B) · WebGL2`)
  head.append(titleWrap, meta)

  const canvasWrap = el("div", "oa-pg-canvas-wrap")
  const canvas = el("canvas", "oa-pg-canvas")
  canvas.style.height = "190px"
  const hud = el("div", "oa-pg-hud")
  const hudL = el("span", "")
  const hudR = el("span", "")
  hud.append(hudL, hudR)
  canvasWrap.append(hud, canvas)

  const body = el("div", "oa-pg-body")

  // Mode toggle row
  const modeRow = el("div", "oa-pg-row")
  modeRow.append(el("span", "oa-pg-label", "Mode"))
  const exactBtn = mkBtn("Frozen exact core", () => {
    modeExact = true
    syncMode()
    void runProgram(true)
  }, true)
  const neuralBtn = mkBtn("Pure neural guess", () => {
    modeExact = false
    syncMode()
    void runProgram(true)
  }, false)
  modeRow.append(exactBtn, neuralBtn)

  // Presets row
  const presetRow = el("div", "oa-pg-row")
  presetRow.append(el("span", "oa-pg-label", "Program"))
  const presetBtns: Array<HTMLButtonElement> = []

  // Editable assembly input
  const textarea = el("textarea", "oa-pg-textarea")
  textarea.spellcheck = false
  textarea.value = activePreset.code
  textarea.setAttribute("aria-label", "exec-vm-v1 assembly")

  // Action buttons
  const actRow = el("div", "oa-pg-row")
  const runBtn = mkBtn("Run exact", () => void runProgram(true), true)
  const stepBtn = mkBtn("Step 1", () => void stepOnce(), false)
  const animBtn = mkBtn("Animate", () => toggleAnimate(), false)
  const resetBtn = mkBtn("Reset", () => loadProgramIntoWasm(), false)
  actRow.append(runBtn, stepBtn, animBtn, resetBtn)

  const outPre = el("pre", "oa-pg-out", "Initializing Coax WebAssembly kernel...")
  const hint = el(
    "p",
    "oa-pg-hint",
    "Edit any exec-vm-v1 instruction (push, get, set, add, sub, mul, load, store, brif, out, ret) and click Run or Step 1 to watch the 8 residual lanes fire live."
  )

  const stopAnim = () => {
    if (animTimer !== null) {
      clearInterval(animTimer)
      animTimer = null
      animBtn.dataset["active"] = "false"
      animBtn.textContent = "Animate"
    }
  }

  const syncMode = () => {
    exactBtn.dataset["active"] = modeExact ? "true" : "false"
    neuralBtn.dataset["active"] = !modeExact ? "true" : "false"
  }

  const updateLaneActivations = () => {
    if (wasm === null) return
    const ip = wasm.ev_get(0)
    const sp = wasm.ev_get(1)
    const outLen = wasm.ev_get(2)
    const fuel = wasm.ev_get(3)
    const status = wasm.ev_get(5)
    const lastOp = wasm.ev_get(6)
    lastStatus = status
    lastFuel = fuel

    lanes[0] = Math.min(1, 0.35 + (ip % 8) * 0.08) // IP / Fetch
    lanes[1] = lastOp >= 0 ? 0.92 : 0.2 // Opcode Decode
    lanes[2] = lastOp === 1 || lastOp === 2 || lastOp === 6 || lastOp === 7 ? 0.98 : 0.24 // Parabolic KV
    lanes[3] = sp >= 1 ? 0.88 : 0.18 // Stack Top
    lanes[4] = sp >= 2 ? 0.82 : 0.15 // Stack 2nd
    lanes[5] = lastOp === 3 || lastOp === 4 || lastOp === 5 ? 1.0 : 0.22 // ReLU ALU
    lanes[6] = lastOp === 8 ? 1.0 : 0.18 // Branch Gate
    lanes[7] = outLen > 0 || status === 1 ? 0.98 : 0.18 // Output / Ch.234
  }

  const renderVmReadout = async (elapsedMs: number) => {
    if (wasm === null) return
    updateLaneActivations()
    const ip = wasm.ev_get(0)
    const sp = wasm.ev_get(1)
    const outLen = wasm.ev_get(2)
    const fuel = wasm.ev_get(3)
    const status = wasm.ev_get(5)

    const outs: Array<number> = []
    for (let i = 0; i < Math.min(outLen, 8); i += 1) outs.push(wasm.ev_get(128 + i))
    const stack: Array<number> = []
    for (let i = 0; i < Math.min(sp, 6); i += 1) stack.push(wasm.ev_get(16 + i))
    const locals: Array<number> = []
    for (let i = 0; i < 4; i += 1) locals.push(wasm.ev_get(48 + i))

    const stMeta = STATUS_LABELS[status] ?? { label: "unknown", tone: "alert" as const }
    const stdout = outs.join(",")
    const exitCode = status === 1 ? 0 : status === 0 ? -1 : status

    if (!modeExact) {
      ring.dataset["tone"] = "alert"
      hudL.innerHTML = `Mode <strong>Ch. 235 pure neural guess</strong> · No exact core`
      hudR.innerHTML = `Rollout exactness <strong>0.0</strong>`
      outPre.textContent =
        `[Pure next-token student · Ch. 235]\n` +
        `Prompt:  ${textarea.value.trim()}\n` +
        `Guess:   ${activePreset.neuralGuess}\n` +
        `Receipt: none (unverified autoregressive tokens — silent drift)`
      return
    }

    ring.dataset["tone"] = stMeta.tone
    const digest = await sha256Hex(`${textarea.value.trim()}||${stdout}||${exitCode}||${fuel}`)
    if (disposed) return

    hudL.innerHTML = `Status <strong>${stMeta.label}</strong>, fuel <strong>${fuel}</strong>, IP <strong>${ip}</strong>`
    hudR.innerHTML = `WASM <strong>${elapsedMs.toFixed(2)} ms</strong> · loss_mask = <strong>0</strong>`

    outPre.textContent =
      `<exec_call>${textarea.value.trim()}</exec_call>\n` +
      `<exec_result status="${stMeta.label}" fuel="${fuel}" exit_code="${exitCode}">${stdout}</exec_result>\n` +
      `stack=[${stack.join(", ")}]  locals=[${locals.join(", ")}]\n` +
      `span_sha256=${digest.slice(0, 32)}...`
  }

  let loaded = false
  const loadProgramIntoWasm = (): boolean => {
    stopAnim()
    if (wasm === null) return false
    const parsed = parseAssembly(textarea.value)
    if (!Array.isArray(parsed)) {
      ring.dataset["tone"] = "alert"
      outPre.textContent = `Parse error: ${parsed.error}`
      loaded = false
      return false
    }
    wasm.ev_reset(256)
    for (const [code, arg] of parsed) {
      wasm.ev_push(code, arg)
    }
    loaded = true
    void renderVmReadout(0)
    return true
  }

  const runProgram = async (reload: boolean) => {
    stopAnim()
    if (wasm === null) return
    if (reload || !loaded) {
      if (!loadProgramIntoWasm()) return
    }
    const tStart = performance.now()
    wasm.ev_run()
    const elapsed = performance.now() - tStart
    await renderVmReadout(elapsed)
  }

  const stepOnce = async () => {
    if (wasm === null) return
    if (!loaded || wasm.ev_get(5) !== 0) {
      if (!loadProgramIntoWasm()) return
    }
    const tStart = performance.now()
    wasm.ev_step()
    const elapsed = performance.now() - tStart
    await renderVmReadout(elapsed)
  }

  const toggleAnimate = () => {
    if (animTimer !== null) {
      stopAnim()
      return
    }
    if (!loadProgramIntoWasm()) return
    animBtn.dataset["active"] = "true"
    animBtn.textContent = "Pause"
    animTimer = setInterval(() => {
      if (disposed || wasm === null) {
        stopAnim()
        return
      }
      const st = wasm.ev_step()
      void renderVmReadout(0.01)
      if (st !== 0) stopAnim()
    }, 95)
  }

  for (const p of EXEC_PRESETS) {
    const b = mkBtn(p.label, () => {
      activePreset = p
      textarea.value = p.code
      presetBtns.forEach((btn, idx) => {
        btn.dataset["active"] = EXEC_PRESETS[idx]?.id === p.id ? "true" : "false"
      })
      void runProgram(true)
    }, p.id === activePreset.id)
    presetBtns.push(b)
    presetRow.append(b)
  }

  body.append(modeRow, presetRow, textarea, actRow, outPre, hint)
  root.append(head, canvasWrap, body)
  hostEl.replaceChildren(root)

  const gpu = createFullscreenGl(canvas, RESIDUAL_FS)
  if (gpu === null) {
    meta.textContent = `Coax WASM (${TASSADAR_COAX_WASM_BYTES} B) · Canvas fallback`
  }

  void loadTassadarWasm().then((exports) => {
    if (disposed) return
    wasm = exports
    void runProgram(true)
  })

  const t0 = performance.now()
  const frame = (now: number) => {
    if (disposed) return
    if (gpu !== null) {
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        gpu.resize(rect.width, rect.height)
        const { gl } = gpu
        gl.useProgram(gpu.program)
        gl.uniform2f(gpu.uniform("uRes"), canvas.width, canvas.height)
        gl.uniform1f(gpu.uniform("uTime"), (now - t0) * 0.001)
        gl.uniform1f(gpu.uniform("uModeExact"), modeExact ? 1.0 : 0.0)
        gl.uniform1f(gpu.uniform("uStatus"), lastStatus)
        gl.uniform1f(gpu.uniform("uFuel"), lastFuel)
        gl.uniform1fv(gpu.uniform("uLanes"), lanes)
        gpu.draw()
      }
    }
    rafId = requestAnimationFrame(frame)
  }
  rafId = requestAnimationFrame(frame)

  return () => {
    disposed = true
    stopAnim()
    cancelAnimationFrame(rafId)
    gpu?.dispose()
    hostEl.replaceChildren()
  }
}

// ===========================================================================
// PLAYGROUND 3: Coalesce 3D Pure-GPU Spatial Workspace + #authority JARVIS
// ===========================================================================
interface PaneState {
  readonly id: string
  readonly title: string
  x: number
  y: number
  z: number
  s: number
  vx: number
  vy: number
  vz: number
  vs: number
  tx: number
  ty: number
  tz: number
  ts: number
  minimized: number
  deleted: number
}

interface SceneSnapshot {
  readonly panes: ReadonlyArray<{ tx: number; ty: number; tz: number; ts: number; minimized: number; deleted: number }>
  readonly accentPink: boolean
  readonly handTrack: boolean
  readonly dogTarget: number
  readonly focused: number
}

const makeInitialPanes = (): Array<PaneState> => {
  const specs: ReadonlyArray<readonly [string, string, number, number, number]> = [
    ["p_model", "Model", -1.35, 0.36, -0.35],
    ["p_browser", "Browser", 0.0, 0.36, 0.0],
    ["p_diff", "Diff", 1.35, 0.36, -0.35],
    ["p_term", "Terminal", -1.35, -0.46, -0.2],
    ["p_notes", "Document", 0.0, -0.46, 0.12],
    ["p_metrics", "Metrics", 1.35, -0.46, -0.2]
  ]
  return specs.map(([id, title, x, y, z]) => ({
    id,
    title,
    x,
    y,
    z,
    s: 0.92,
    vx: 0,
    vy: 0,
    vz: 0,
    vs: 0,
    tx: x,
    ty: y,
    tz: z,
    ts: 0.92,
    minimized: 0,
    deleted: 0
  }))
}

const mountCoalesce3dPlayground = (hostEl: HTMLElement): (() => void) => {
  ensureStyles()
  let disposed = false
  let rafId = 0
  let wasm: TassadarWasmExports | null = null

  let surface: 0 | 1 | 2 = 0 // 0=desktop_3d, 1=mobile_3d, 2=tui
  let accentPink = false
  let handTrack = false
  let dogVis = 0
  let dogVel = 0
  let dogTarget = 0
  let focused = 1
  let yaw = 0.08
  let pitch = 0.14
  let alertFlash = 0
  let pendingDeleteConfirm = false
  let panes = makeInitialPanes()
  const undoStack: Array<SceneSnapshot> = []

  const snapshot = (): SceneSnapshot => ({
    panes: panes.map((p) => ({
      tx: p.tx,
      ty: p.ty,
      tz: p.tz,
      ts: p.ts,
      minimized: p.minimized,
      deleted: p.deleted
    })),
    accentPink,
    handTrack,
    dogTarget,
    focused
  })

  const pushUndo = () => {
    undoStack.push(snapshot())
    if (undoStack.length > 16) undoStack.shift()
  }

  const root = el("div", "oa-pg")
  root.dataset["testid"] = "playground-coalesce-3d"

  const head = el("div", "oa-pg-head")
  const titleWrap = el("span", "oa-pg-title")
  const ring = el("span", "oa-pg-ring")
  ring.dataset["tone"] = "ok"
  titleWrap.append(ring, el("span", "", "Coalesce 3D Pure-GPU workspace + #authority JARVIS"))
  const meta = el("span", "oa-pg-meta", `Coax WASM springs · WebGL2 3D`)
  head.append(titleWrap, meta)

  const canvasWrap = el("div", "oa-pg-canvas-wrap")
  const canvas = el("canvas", "oa-pg-canvas")
  canvas.style.height = "310px"
  canvas.style.cursor = "grab"
  const hud = el("div", "oa-pg-hud")
  const hudL = el("span", "")
  const hudR = el("span", "")
  hud.append(hudL, hudR)
  canvasWrap.append(hud, canvas)

  const body = el("div", "oa-pg-body")

  // Surface selector row
  const surfRow = el("div", "oa-pg-row")
  surfRow.append(el("span", "oa-pg-label", "Surface"))
  const surfSpecs = [
    { id: 0 as const, label: "Desktop 3D", wire: "desktop_3d" },
    { id: 1 as const, label: "Mobile 3D", wire: "mobile_3d" },
    { id: 2 as const, label: "Psionic TUI", wire: "tui" }
  ]
  const surfBtns: Array<HTMLButtonElement> = []

  // JARVIS preset commands
  const cmdRow = el("div", "oa-pg-row")
  cmdRow.append(el("span", "oa-pg-label", "JARVIS"))

  // Natural command input row
  const inputRow = el("div", "oa-pg-row")
  const cmdInput = el("input", "oa-pg-input")
  cmdInput.type = "text"
  cmdInput.style.flex = "1 1 200px"
  cmdInput.placeholder = "Try: make it pink, every 3rd pane left, dog, delete doc..."
  cmdInput.setAttribute("aria-label", "JARVIS command input")
  const sendBtn = mkBtn("Run command", () => {
    const q = cmdInput.value.trim()
    if (q.length > 0) dispatchNaturalUtterance(q)
  }, true)
  inputRow.append(cmdInput, sendBtn)

  const confirmBox = el("div", "oa-pg-confirm")
  confirmBox.style.display = "none"
  const confirmMsg = el("span", "", "Destructive op doc.delete requires 1-tap confirmation.")
  const confirmActions = el("span", "oa-pg-row")
  const confirmYes = mkBtn("Confirm delete", () => {
    pendingDeleteConfirm = false
    confirmBox.style.display = "none"
    runPolicyAction("delete_doc", true)
  })
  confirmYes.dataset["tone"] = "alert"
  const confirmNo = mkBtn("Cancel", () => {
    pendingDeleteConfirm = false
    confirmBox.style.display = "none"
    setVerdict("info", "Cancelled destructive op doc.delete (0 state mutated).", {
      schema: "oa.ui.cmd.v1",
      surface: surfSpecs[surface]!.wire,
      verdict: "CANCELLED_BY_USER"
    })
  })
  confirmActions.append(confirmYes, confirmNo)
  confirmBox.append(confirmMsg, confirmActions)

  const outPre = el("pre", "oa-pg-out", "")
  const hint = el(
    "p",
    "oa-pg-hint",
    "Drag to orbit the 3D camera, click the floor-docked 3D dog to restore the browser pane, or switch to Psionic TUI to watch #authority refuse unsupported 3D ops cleanly."
  )

  const setVerdict = (tone: "ok" | "info" | "warn" | "alert", summary: string, payload: unknown) => {
    ring.dataset["tone"] = tone
    hudL.innerHTML = summary
    outPre.textContent = JSON.stringify(payload, null, 2)
  }

  const runPolicyAction = (
    kind: "pink_hands" | "cyan" | "batch_3" | "dog" | "locked" | "delete_doc" | "undo" | "reset",
    confirmed = false
  ) => {
    const surfaceWire = surfSpecs[surface]!.wire
    const admit = (opKind: number, keyLocked: number, everyNth: number, isConf: number): number =>
      wasm !== null ? wasm.ui_cmd_admit(opKind, surface, keyLocked, everyNth, isConf) : 0

    if (kind === "undo") {
      const prev = undoStack.pop()
      if (prev === undefined) {
        setVerdict("info", "Undo stack empty.", { schema: "oa.ui.cmd.v1", op: "undo", status: "empty" })
        return
      }
      prev.panes.forEach((sp, i) => {
        const p = panes[i]
        if (!p) return
        p.tx = sp.tx
        p.ty = sp.ty
        p.tz = sp.tz
        p.ts = sp.ts
        p.minimized = sp.minimized
        p.deleted = sp.deleted
      })
      accentPink = prev.accentPink
      handTrack = prev.handTrack
      dogTarget = prev.dogTarget
      focused = prev.focused
      setVerdict("ok", "Restored prior 3D scene snapshot via #authority undo.", {
        schema: "oa.ui.cmd.v1",
        surface: surfaceWire,
        verdict: "ADMITTED_UNDO"
      })
      return
    }

    if (kind === "reset") {
      pushUndo()
      panes = makeInitialPanes()
      accentPink = false
      handTrack = false
      dogTarget = 0
      focused = 1
      pendingDeleteConfirm = false
      confirmBox.style.display = "none"
      setVerdict("ok", "Reset 6 panes to resting 3D layout.", {
        schema: "oa.ui.cmd.v1",
        surface: surfaceWire,
        verdict: "ADMITTED_RESET"
      })
      return
    }

    if (kind === "locked") {
      const code = admit(0, 1, 1, 0)
      alertFlash = 1.0
      setVerdict(
        "alert",
        `#authority refused write to <strong>locked: true</strong> key (code ${code})`,
        {
          schema: "oa.ui.cmd.v1",
          surface: surfaceWire,
          requested: { op: "config.set", key: "engine.safety_lock", value: false },
          verdict: "UiCmdRefusal::LockedConfig",
          locked_keys: ["engine.safety_lock", "runtime.sandbox_mode", "authority.mutate_gate"],
          configurable_keys: ["theme.accent", "input.hand_tracking", "voice.mode"]
        }
      )
      return
    }

    if (kind === "pink_hands") {
      const handVerdict = admit(4, 0, 1, 0)
      if (handVerdict === 2) {
        alertFlash = 0.85
        setVerdict("warn", "#authority refused hand_tracking on Psionic TUI", {
          schema: "oa.ui.cmd.v1",
          surface: surfaceWire,
          verdict: "UiCmdRefusal::UnsupportedOnSurface",
          op: "config.set(input.hand_tracking, true)",
          hint: "Switch surface to Desktop 3D or Mobile 3D to enable spatial hand tracking."
        })
        return
      }
      pushUndo()
      accentPink = true
      handTrack = true
      setVerdict("ok", "Admitted theme.accent = pink + hand_tracking = true", {
        schema: "oa.ui.cmd.v1",
        surface: surfaceWire,
        verdict: "ADMITTED",
        ops: [
          { op: "config.set", key: "theme.accent", value: "pink" },
          { op: "config.set", key: "input.hand_tracking", value: true }
        ]
      })
      return
    }

    if (kind === "cyan") {
      pushUndo()
      accentPink = false
      handTrack = false
      setVerdict("ok", "Admitted theme.accent = ice-blue + hand_tracking = false", {
        schema: "oa.ui.cmd.v1",
        surface: surfaceWire,
        verdict: "ADMITTED",
        ops: [
          { op: "config.set", key: "theme.accent", value: "psionic-ice" },
          { op: "config.set", key: "input.hand_tracking", value: false }
        ]
      })
      return
    }

    if (kind === "batch_3") {
      const code = admit(1, 0, 3, 0)
      if (code !== 0) return
      pushUndo()
      panes.forEach((p, idx) => {
        if (idx % 3 === 0) {
          p.tx = -1.95
          p.ty = 0.42 - idx * 0.24
          p.tz = -0.75
          p.ts = 0.56
          p.minimized = 1
        }
      })
      setVerdict("ok", "Admitted modulo selector every_nth = 3 → left dock", {
        schema: "oa.ui.cmd.v1",
        surface: surfaceWire,
        verdict: "ADMITTED",
        ops: [
          {
            op: "pane.batch",
            select: { every_nth: 3, offset: 0 },
            actions: [
              { op: "pane.move", zone: "left" },
              { op: "pane.minimize", style: { mode: "icon" } }
            ]
          }
        ]
      })
      return
    }

    if (kind === "dog") {
      const code = admit(2, 0, 1, 0)
      if (code === 2) {
        alertFlash = 0.85
        setVerdict("warn", "#authority degraded floor_3d_object cleanly on TUI", {
          schema: "oa.ui.cmd.v1",
          surface: surfaceWire,
          verdict: "UiCmdRefusal::UnsupportedOnSurface",
          op: "pane.minimize(p_browser, floor_3d_object: dog.glb)",
          fallback: "Degraded to TUI tab dock icon (0 crash, 0 lying UI)."
        })
        return
      }
      pushUndo()
      const browser = panes[1]
      if (browser) {
        const restoring = dogTarget > 0.5
        if (restoring) {
          browser.tx = 0.0
          browser.ty = 0.36
          browser.tz = 0.0
          browser.ts = 0.92
          browser.minimized = 0
          dogTarget = 0
          focused = 1
          setVerdict("ok", "Restored Browser pane from floor-grid 3D dog totem", {
            schema: "oa.ui.cmd.v1",
            surface: surfaceWire,
            verdict: "ADMITTED",
            ops: [{ op: "pane.restore", target: "p_browser" }]
          })
        } else {
          browser.tx = 0.95
          browser.ty = -0.95
          browser.tz = 0.85
          browser.ts = 0.02
          browser.minimized = 1
          dogTarget = 1
          setVerdict("ok", "Minimized Browser pane as 3D dog on floor grid (click dog to restore)", {
            schema: "oa.ui.cmd.v1",
            surface: surfaceWire,
            verdict: "ADMITTED",
            ops: [
              {
                op: "pane.minimize",
                target: "p_browser",
                style: { mode: "floor_3d_object", mesh_id: "dog.glb" }
              }
            ]
          })
        }
      }
      return
    }

    if (kind === "delete_doc") {
      const code = admit(3, 0, 1, confirmed ? 1 : 0)
      if (code === 3) {
        pendingDeleteConfirm = true
        confirmBox.style.display = "flex"
        setVerdict("warn", "#authority paused doc.delete → RequiresConfirmation", {
          schema: "oa.ui.cmd.v1",
          surface: surfaceWire,
          verdict: "RequiresConfirmation",
          op: { op: "doc.delete", target: "p_notes", confirm: false }
        })
        return
      }
      pushUndo()
      const docPane = panes[4]
      if (docPane) {
        docPane.deleted = 1
        docPane.ts = 0.01
      }
      setVerdict("ok", "Executed confirmed doc.delete on Document pane (Undo available)", {
        schema: "oa.ui.cmd.v1",
        surface: surfaceWire,
        verdict: "ADMITTED_WITH_CONFIRMATION",
        ops: [{ op: "doc.delete", target: "p_notes", confirm: true }]
      })
    }
  }

  const dispatchNaturalUtterance = (raw: string) => {
    const q = raw.toLowerCase()
    if (q.includes("lock") || q.includes("safety") || q.includes("sandbox")) {
      runPolicyAction("locked")
    } else if (q.includes("dog") || q.includes("browser") || q.includes("floor")) {
      runPolicyAction("dog")
    } else if (q.includes("third") || q.includes("3rd") || q.includes("left") || q.includes("batch")) {
      runPolicyAction("batch_3")
    } else if (q.includes("delete") || q.includes("remove")) {
      runPolicyAction("delete_doc", false)
    } else if (q.includes("pink") || q.includes("hand")) {
      runPolicyAction("pink_hands")
    } else if (q.includes("cyan") || q.includes("ice") || q.includes("blue")) {
      runPolicyAction("cyan")
    } else if (q.includes("undo")) {
      runPolicyAction("undo")
    } else if (q.includes("reset")) {
      runPolicyAction("reset")
    } else {
      setVerdict("info", "Zealot-UI-Nav classified utterance as PASSTHROUGH_CODING", {
        schema: "oa.ui.cmd.v1",
        surface: surfSpecs[surface]!.wire,
        router: "oa.zealot.ui-nav.v1.zct1 (< 2 ms)",
        op: { op: "passthrough_to_agent", reason: "Non-UI coding prompt handed cleanly to Zeratul loop" }
      })
    }
  }

  for (const s of surfSpecs) {
    const b = mkBtn(s.label, () => {
      surface = s.id
      surfBtns.forEach((btn, idx) => {
        btn.dataset["active"] = surfSpecs[idx]?.id === surface ? "true" : "false"
      })
      setVerdict("info", `Host surface switched to <strong>${s.wire}</strong>`, {
        schema: "oa.ui.cmd.v1",
        surface: s.wire,
        capabilities:
          surface === 2
            ? ["panes", "doc_crud", "config"]
            : ["panes", "voice", "hand_tracking", "theme_color", "floor_dock_3d", "3d_mesh_spawn"]
      })
    }, s.id === surface)
    surfBtns.push(b)
    surfRow.append(b)
  }

  cmdRow.append(
    mkBtn("Pink + hands", () => runPolicyAction("pink_hands")),
    mkBtn("Every 3rd left", () => runPolicyAction("batch_3")),
    mkBtn("Dog floor dock", () => runPolicyAction("dog")),
    mkBtn("Edit locked key", () => runPolicyAction("locked")),
    mkBtn("Delete doc", () => runPolicyAction("delete_doc", false)),
    mkBtn("Undo", () => runPolicyAction("undo")),
    mkBtn("Reset", () => runPolicyAction("reset"))
  )

  cmdInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault()
      const q = cmdInput.value.trim()
      if (q.length > 0) dispatchNaturalUtterance(q)
    }
  })

  // Orbit camera drag + click-to-bounce / click-dog-to-restore
  let dragging = false
  let downX = 0
  let downY = 0
  let moved = false
  canvas.addEventListener("pointerdown", (ev) => {
    dragging = true
    moved = false
    downX = ev.clientX
    downY = ev.clientY
    canvas.style.cursor = "grabbing"
    canvas.setPointerCapture(ev.pointerId)
  })
  canvas.addEventListener("pointermove", (ev) => {
    if (!dragging) return
    const dx = ev.clientX - downX
    const dy = ev.clientY - downY
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true
    yaw = Math.max(-0.85, Math.min(0.85, yaw + dx * 0.005))
    pitch = Math.max(-0.2, Math.min(0.55, pitch + dy * 0.004))
    downX = ev.clientX
    downY = ev.clientY
  })
  canvas.addEventListener("pointerup", (ev) => {
    dragging = false
    canvas.style.cursor = "grab"
    if (!moved) {
      const rect = canvas.getBoundingClientRect()
      const nx = (ev.clientX - rect.left) / Math.max(rect.width, 1)
      const ny = (ev.clientY - rect.top) / Math.max(rect.height, 1)
      if (dogTarget > 0.5 && nx > 0.55 && ny > 0.58) {
        runPolicyAction("dog")
        return
      }
      // Focus nearest pane with tactile Z-press spring impulse
      const colIdx = nx < 0.36 ? 0 : nx < 0.64 ? 1 : 2
      const rowIdx = ny < 0.5 ? 0 : 1
      const idx = rowIdx * 3 + colIdx
      const pane = panes[idx]
      if (pane && pane.deleted < 0.5) {
        focused = idx
        pane.vz = -2.4
      }
    }
  })

  body.append(surfRow, cmdRow, inputRow, confirmBox, outPre, hint)
  root.append(head, canvasWrap, body)
  hostEl.replaceChildren(root)

  const gpu = createFullscreenGl(canvas, COALESCE3D_FS)
  if (gpu === null) {
    meta.textContent = `Coax WASM (${TASSADAR_COAX_WASM_BYTES} B) · Canvas fallback`
  }

  void loadTassadarWasm().then((exports) => {
    if (disposed) return
    wasm = exports
    setVerdict("ok", "Ready: 6 panes active, Coax WASM springs and #authority gate live", {
      schema: "oa.ui.cmd.v1",
      surface: "desktop_3d",
      wasm_bytes: TASSADAR_COAX_WASM_BYTES,
      verdict: "READY"
    })
  })

  const panePosArr = new Float32Array(24)
  const paneMetaArr = new Float32Array(24)
  const t0 = performance.now()
  let lastT = t0
  let fpsSmooth = 60

  const stepSpring = (
    pos: number,
    vel: number,
    target: number,
    dt: number
  ): readonly [number, number] => {
    if (wasm !== null) {
      const np = wasm.spring_step(pos, vel, target, 175.0, 21.0, dt)
      return [np, wasm.spring_vel()]
    }
    const nv = vel + (-175.0 * (pos - target) - 21.0 * vel) * dt
    return [pos + nv * dt, nv]
  }

  const frame = (now: number) => {
    if (disposed) return
    const dt = Math.max(0.004, Math.min(0.032, (now - lastT) * 0.001))
    lastT = now
    fpsSmooth = fpsSmooth * 0.92 + (1 / dt) * 0.08
    if (alertFlash > 0) alertFlash = Math.max(0, alertFlash - dt * 2.2)

    const tWasm0 = performance.now()
    for (let i = 0; i < 6; i += 1) {
      const p = panes[i]!
      const [nx, vx] = stepSpring(p.x, p.vx, p.tx, dt)
      const [ny, vy] = stepSpring(p.y, p.vy, p.ty, dt)
      const [nz, vz] = stepSpring(p.z, p.vz, p.tz, dt)
      const [ns, vs] = stepSpring(p.s, p.vs, p.ts, dt)
      p.x = nx; p.vx = vx
      p.y = ny; p.vy = vy
      p.z = nz; p.vz = vz
      p.s = ns; p.vs = vs
      panePosArr[i * 4 + 0] = p.x
      panePosArr[i * 4 + 1] = p.y
      panePosArr[i * 4 + 2] = p.z
      panePosArr[i * 4 + 3] = p.s
      paneMetaArr[i * 4 + 0] = p.minimized
      paneMetaArr[i * 4 + 1] = i === focused ? 1.0 : 0.0
      paneMetaArr[i * 4 + 2] = p.deleted
      paneMetaArr[i * 4 + 3] = i
    }
    const [nd, dv] = stepSpring(dogVis, dogVel, dogTarget, dt)
    dogVis = nd
    dogVel = dv
    const wasmMs = performance.now() - tWasm0

    hudR.innerHTML = `<strong>${Math.round(fpsSmooth)} fps</strong> / WASM <strong>${wasmMs.toFixed(
      2
    )} ms</strong>${pendingDeleteConfirm ? " (awaiting confirm)" : ""}`

    if (gpu !== null) {
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        gpu.resize(rect.width, rect.height)
        const { gl } = gpu
        gl.useProgram(gpu.program)
        gl.uniform2f(gpu.uniform("uRes"), canvas.width, canvas.height)
        gl.uniform1f(gpu.uniform("uTime"), (now - t0) * 0.001)
        gl.uniform1f(gpu.uniform("uYaw"), yaw)
        gl.uniform1f(gpu.uniform("uPitch"), pitch)
        gl.uniform3f(
          gpu.uniform("uAccent"),
          accentPink ? 0.957 : 0.420,
          accentPink ? 0.447 : 0.765,
          accentPink ? 0.714 : 0.847
        )
        gl.uniform1f(gpu.uniform("uHandTrack"), handTrack ? 1.0 : 0.0)
        gl.uniform1f(gpu.uniform("uDogVisible"), dogVis)
        gl.uniform1f(gpu.uniform("uFocusedIdx"), focused)
        gl.uniform1f(gpu.uniform("uAlertFlash"), alertFlash)
        gl.uniform1f(gpu.uniform("uTuiMode"), surface === 2 ? 1.0 : 0.0)
        gl.uniform4fv(gpu.uniform("uPanePos"), panePosArr)
        gl.uniform4fv(gpu.uniform("uPaneMeta"), paneMetaArr)
        gpu.draw()
      }
    }
    rafId = requestAnimationFrame(frame)
  }
  rafId = requestAnimationFrame(frame)

  return () => {
    disposed = true
    cancelAnimationFrame(rafId)
    gpu?.dispose()
    hostEl.replaceChildren()
  }
}

// ===========================================================================
// Effect UI Mount.makeStream bindings (SSR-safe, auto-disposing on unmount)
// ===========================================================================
const makePlaygroundMount = (name: string, mountFn: (el: HTMLElement) => () => void) =>
  Mount.makeStream(name, {}, (hostEl: HTMLElement) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }
          return mountFn(hostEl)
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const AttachParabolicPlayground = makePlaygroundMount(
  "openagents/blog/AttachParabolicPlayground",
  mountParabolicPlayground
)

export const AttachExecVmPlayground = makePlaygroundMount(
  "openagents/blog/AttachExecVmPlayground",
  mountExecVmPlayground
)

export const AttachCoalesce3dPlayground = makePlaygroundMount(
  "openagents/blog/AttachCoalesce3dPlayground",
  mountCoalesce3dPlayground
)
