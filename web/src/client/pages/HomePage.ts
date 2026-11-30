import { Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"

// Monday, November 30, 2026 at 1:00:00 PM CST (UTC-06:00)
export const LAUNCH_TARGET_MS = Date.parse("2026-11-30T13:00:00-06:00")

export interface CountdownParts {
  readonly days: string
  readonly hours: string
  readonly mins: string
  readonly secs: string
  readonly launched: boolean
}

const pad2 = (n: number): string => String(n).padStart(2, "0")

export const computeCountdown = (nowMs: number): CountdownParts => {
  const diff = Math.max(0, LAUNCH_TARGET_MS - nowMs)
  const totalSec = Math.floor(diff / 1000)
  return {
    days: pad2(Math.floor(totalSec / 86400)),
    hours: pad2(Math.floor((totalSec % 86400) / 3600)),
    mins: pad2(Math.floor((totalSec % 3600) / 60)),
    secs: pad2(totalSec % 60),
    launched: diff === 0
  }
}

/**
 * Mounts the OpenAgents infinite monochrome 3D perspective Grid floor on
 * `#oa-grid-bg` (WebGL2 -> WebGL1 + OES_standard_derivatives -> 2D fallback)
 * and returns a clean stop callback when the countdown page unmounts.
 */
const mountGridCanvas = (): (() => void) => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => undefined
  }
  const canvas = document.getElementById("oa-grid-bg") as HTMLCanvasElement | null
  if (!canvas) return () => undefined

  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches

  let stopped = false
  let rafId = 0
  let onResize: (() => void) | null = null

  const stop = () => {
    stopped = true
    if (rafId !== 0) cancelAnimationFrame(rafId)
    if (onResize) window.removeEventListener("resize", onResize)
  }

  const start2DFallback = () => {
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    let w = 0
    let h = 0
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = window.innerWidth
      h = window.innerHeight
      canvas.width = Math.max(1, Math.floor(w * dpr))
      canvas.height = Math.max(1, Math.floor(h * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    const start = performance.now()
    const draw = (now: number) => {
      if (stopped) return
      const t = reduced ? 0 : (now - start) * 0.001
      ctx.fillStyle = "#000000"
      ctx.fillRect(0, 0, w, h)
      const yaw = 0.785398 + 0.06 * Math.sin(t * 0.07)
      const pitch = 0.44
      const sp = 0.55 * t
      const rox = -0.70710678 * sp
      const roy = 4.6
      const roz = -0.70710678 * sp
      const fx = -Math.sin(yaw) * Math.cos(pitch)
      const fy = -Math.sin(pitch)
      const fz = -Math.cos(yaw) * Math.cos(pitch)
      const rx = -fz
      const rz = fx
      const rl = Math.hypot(rx, rz) || 1
      const R: [number, number, number] = [rx / rl, 0, rz / rl]
      const U: [number, number, number] = [
        R[1] * fz - R[2] * fy,
        R[2] * fx - R[0] * fz,
        R[0] * fy - R[1] * fx
      ]
      const focal = h * 1.45
      const cx = w * 0.5
      const cy = h * 0.5
      const proj = (x: number, z: number): [number, number, number] | null => {
        const vx = x - rox
        const vy = -roy
        const vz = z - roz
        const cz = vx * fx + vy * fy + vz * fz
        if (cz < 0.8) return null
        return [
          cx + ((vx * R[0] + vz * R[2]) / cz) * focal,
          cy - ((vx * U[0] + vy * U[1] + vz * U[2]) / cz) * focal,
          cz
        ]
      }
      const ox = Math.floor(rox - 10)
      const oz = Math.floor(roz - 10)
      const N = 30
      ctx.lineWidth = 1
      for (let i = -N; i <= N; i++) {
        const major = (ox + i) % 4 === 0
        for (let axis = 0; axis < 2; axis++) {
          const p0 = axis === 0 ? proj(ox + i, oz - N) : proj(ox - N, oz + i)
          const p1 = axis === 0 ? proj(ox + i, oz + N) : proj(ox + N, oz + i)
          if (!p0 || !p1) continue
          const d = 0.5 * (p0[2] + p1[2])
          const a = Math.min(0.4, (major ? 0.34 : 0.22) * Math.exp(-d * 0.032))
          if (a < 0.01) continue
          ctx.strokeStyle = `rgba(194,196,204,${a.toFixed(3)})`
          ctx.beginPath()
          ctx.moveTo(p0[0], p0[1])
          ctx.lineTo(p1[0], p1[1])
          ctx.stroke()
        }
      }
      if (!reduced && !stopped) rafId = requestAnimationFrame(draw)
    }
    onResize = () => {
      resize()
      if (reduced) draw(start)
    }
    window.addEventListener("resize", onResize)
    resize()
    rafId = requestAnimationFrame(draw)
  }

  let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null
  try {
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power"
    }
    gl =
      (canvas.getContext("webgl2", attrs) as WebGL2RenderingContext | null) ||
      (canvas.getContext("webgl", attrs) as WebGLRenderingContext | null)
  } catch {
    gl = null
  }

  if (!gl) {
    start2DFallback()
    return stop
  }

  const isGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext
  if (!isGL2 && !gl.getExtension("OES_standard_derivatives")) {
    start2DFallback()
    return stop
  }

  const vsSrc = isGL2
    ? `#version 300 es
       in vec2 p;
       void main(){ gl_Position = vec4(p, 0.0, 1.0); }`
    : `attribute vec2 p;
       void main(){ gl_Position = vec4(p, 0.0, 1.0); }`

  const fsSrc = isGL2
    ? `#version 300 es
       precision highp float;
       uniform vec2 u_res;
       uniform float u_time;
       out vec4 fragColor;
       float gridBand(vec2 p, float scale, float lineWidth) {
         vec2 c = p / scale;
         vec2 deriv = max(fwidth(c), vec2(0.0005));
         vec2 g = abs(fract(c - 0.5) - 0.5) / deriv;
         float d = min(g.x, g.y);
         return 1.0 - clamp((d - lineWidth) / 1.15, 0.0, 1.0);
       }
       void main() {
         vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
         float t = u_time;
         float yaw = 0.785398 + 0.06 * sin(t * 0.07);
         float pitch = 0.44;
         float speed = 0.55;
         vec3 fwd = normalize(vec3(-sin(yaw) * cos(pitch), -sin(pitch), -cos(yaw) * cos(pitch)));
         vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
         vec3 up = cross(right, fwd);
         vec3 ro = vec3(-0.70710678 * t * speed, 4.6, -0.70710678 * t * speed);
         vec3 rd = normalize(fwd * 1.45 + right * uv.x + up * uv.y);
         if (rd.y >= -0.002) { fragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
         float dist = -ro.y / rd.y;
         if (dist > 140.0) { fragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
         vec2 p = ro.xz + rd.xz * dist;
         float fine = gridBand(p, 1.0, 0.18);
         float major = gridBand(p, 4.0, 0.25);
         vec2 d1 = abs(fract(p - 0.5) - 0.5);
         float glow = exp(-min(d1.x, d1.y) * 26.0) * 0.14;
         float fog = exp(-dist * 0.040) * smoothstep(130.0, 22.0, dist);
         float nearFade = smoothstep(1.2, 5.0, dist);
         vec2 ndc = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
         float vig = clamp(1.08 - 0.38 * dot(ndc, ndc), 0.15, 1.0);
         float intensity = (fine * 0.34 + major * 0.18 + glow) * fog * nearFade * vig;
         vec3 col = vec3(0.76, 0.77, 0.80) * intensity;
         fragColor = vec4(col, 1.0);
       }`
    : `#extension GL_OES_standard_derivatives : enable
       precision highp float;
       uniform vec2 u_res;
       uniform float u_time;
       float gridBand(vec2 p, float scale, float lineWidth) {
         vec2 c = p / scale;
         vec2 deriv = max(fwidth(c), vec2(0.0005));
         vec2 g = abs(fract(c - 0.5) - 0.5) / deriv;
         float d = min(g.x, g.y);
         return 1.0 - clamp((d - lineWidth) / 1.15, 0.0, 1.0);
       }
       void main() {
         vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
         float t = u_time;
         float yaw = 0.785398 + 0.06 * sin(t * 0.07);
         float pitch = 0.44;
         float speed = 0.55;
         vec3 fwd = normalize(vec3(-sin(yaw) * cos(pitch), -sin(pitch), -cos(yaw) * cos(pitch)));
         vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
         vec3 up = cross(right, fwd);
         vec3 ro = vec3(-0.70710678 * t * speed, 4.6, -0.70710678 * t * speed);
         vec3 rd = normalize(fwd * 1.45 + right * uv.x + up * uv.y);
         if (rd.y >= -0.002) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
         float dist = -ro.y / rd.y;
         if (dist > 140.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
         vec2 p = ro.xz + rd.xz * dist;
         float fine = gridBand(p, 1.0, 0.18);
         float major = gridBand(p, 4.0, 0.25);
         vec2 d1 = abs(fract(p - 0.5) - 0.5);
         float glow = exp(-min(d1.x, d1.y) * 26.0) * 0.14;
         float fog = exp(-dist * 0.040) * smoothstep(130.0, 22.0, dist);
         float nearFade = smoothstep(1.2, 5.0, dist);
         vec2 ndc = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
         float vig = clamp(1.08 - 0.38 * dot(ndc, ndc), 0.15, 1.0);
         float intensity = (fine * 0.34 + major * 0.18 + glow) * fog * nearFade * vig;
         vec3 col = vec3(0.76, 0.77, 0.80) * intensity;
         gl_FragColor = vec4(col, 1.0);
       }`

  const compile = (type: number, src: string) => {
    const sh = gl!.createShader(type)
    if (!sh) return null
    gl!.shaderSource(sh, src)
    gl!.compileShader(sh)
    return gl!.getShaderParameter(sh, gl!.COMPILE_STATUS) ? sh : null
  }

  const vs = compile(gl.VERTEX_SHADER, vsSrc)
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc)
  const prog = vs && fs ? gl.createProgram() : null
  if (prog && vs && fs) {
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
  }
  if (!prog || !gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    start2DFallback()
    return stop
  }

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.useProgram(prog)
  const locP = gl.getAttribLocation(prog, "p")
  gl.enableVertexAttribArray(locP)
  gl.vertexAttribPointer(locP, 2, gl.FLOAT, false, 0, 0)
  const locRes = gl.getUniformLocation(prog, "u_res")
  const locTime = gl.getUniformLocation(prog, "u_time")

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.floor(window.innerWidth * dpr))
    const h = Math.max(1, Math.floor(window.innerHeight * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    gl!.viewport(0, 0, w, h)
  }

  const start = performance.now()
  const render = (now: number) => {
    if (stopped) return
    resize()
    gl!.uniform2f(locRes, canvas.width, canvas.height)
    gl!.uniform1f(locTime, reduced ? 0.0 : (now - start) * 0.001)
    gl!.drawArrays(gl!.TRIANGLES, 0, 3)
    if (!reduced && !stopped) rafId = requestAnimationFrame(render)
  }

  onResize = () => {
    resize()
    if (reduced) render(start)
  }
  window.addEventListener("resize", onResize)
  rafId = requestAnimationFrame(render)
  return stop
}

const HomePageModel = Schema.Struct({})

const HomePageMessage = UiSchema.TaggedEnum({
  Noop: {}
})

const gridSubscription = Subscription.make(
  "openagents/HomePageGrid",
  Stream.callback<typeof HomePageMessage.Type>(() =>
    Effect.gen(function*() {
      if (typeof window === "undefined") return
      const stopGrid = mountGridCanvas()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stopGrid()
        })
      )
    })
  )
)

const OpenAgentsMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({
      viewBox: "0 0 64 64",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "5.5",
      "stroke-linecap": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M21 17a19 19 0 1 0 22 0"),
      h.path.attr("d", "M32 8v24")
    )

const GoogleIcon = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", width: "16", height: "16", "aria-hidden": "true" })
    .children(
      h.path.attrs({
        fill: "#4285F4",
        d: "M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      }),
      h.path.attrs({
        fill: "#34A853",
        d: "M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
      }),
      h.path.attrs({
        fill: "#FBBC05",
        d: "M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09z"
      }),
      h.path.attrs({
        fill: "#EA4335",
        d: "M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      })
    )

const AppleIcon = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", width: "16", height: "16", fill: "currentColor", "aria-hidden": "true" })
    .children(
      h.path.attrs({
        d: "M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
      })
    )

/**
 * OpenAgents v1.0.0 Launch Homepage — Institute Noir #000000 + 3D Grid + direct sign-up.
 */
export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({}),
  model: HomePageModel,
  message: HomePageMessage
}).make({
  init: () => ({}),
  subscriptions: () => [gridSubscription],
  update: {
    Noop: ($) => $.model
  },
  view: (h) => {
    const claimNext = encodeURIComponent("/claim")

    return h.div
      .attrs({ "data-testid": "launch-homepage" })
      .class("oa-home-shell")
      .children(
        h.canvas.attrs({ id: "oa-grid-bg", "aria-hidden": "true" }).class("oa-grid-bg"),
        h.div.attrs({ "aria-hidden": "true" }).class("oa-grid-veil"),
        h.div.class("oa-launch-frame").children(
          h.main.class("oa-launch-hero").children(
            h.div.class("oa-launch-brand").children(
              OpenAgentsMark(h),
              h.h1.class("oa-launch-title").children("OpenAgents")
            ),
            h.p.class("oa-launch-subtitle").children(
              "One agent workspace for web, mobile & desktop"
            ),
            h.section
              .attrs({ "aria-label": "Get started with OpenAgents v1.0.0" })
              .class("oa-launch-card")
              .children(
                h.div.class("oa-launch-head").children(
                  h.span.attrs({ "aria-hidden": "true" }).class("oa-launch-sq"),
                  h.span.attrs({ "data-testid": "launch-status" }).children("v1.0.0 Now Live")
                ),
                h.div.class("oa-launch-auth").children(
                  h.a
                    .attrs({
                      href: `/api/auth/workos/oauth/start?provider=GoogleOAuth&next=${claimNext}`,
                      "data-native-nav": "true",
                      "data-testid": "home-signup-google"
                    })
                    .class("oa-launch-btn oa-launch-btn-primary")
                    .children(GoogleIcon(h), h.span("Continue with Google")),
                  h.a
                    .attrs({
                      href: `/api/auth/workos/oauth/start?provider=AppleOAuth&next=${claimNext}`,
                      "data-native-nav": "true",
                      "data-testid": "home-signup-apple"
                    })
                    .class("oa-launch-btn")
                    .children(AppleIcon(h), h.span("Continue with Apple")),
                  h.a
                    .attrs({
                      href: `/login?next=${claimNext}`,
                      "data-native-nav": "true",
                      "data-testid": "home-signup-email"
                    })
                    .class("oa-launch-btn")
                    .children("Continue with email")
                ),
                h.div.class("oa-launch-foot").children(
                  h.p.class("oa-launch-date").children(
                    "Connect GitHub after signing up to claim $50 in starter credits."
                  ),
                  h.p.class("oa-launch-signin-row").children(
                    "Already have an account? ",
                    h.a
                      .attrs({
                        href: "/login",
                        "data-native-nav": "true",
                        "data-testid": "home-signin-link"
                      })
                      .class("oa-launch-signin-link")
                      .children("Sign in")
                  )
                )
              ),
            h.p.class("oa-launch-summary").children(
              "Isolated Linux cloud sandboxes, multi-repo coordination, connected workstation delegation, and an MCP control plane in one workspace."
            )
          ),
          h.footer.class("oa-launch-bottombar").children(
            h.span.class("oa-launch-copy").children("© 2026 OpenAgents, Inc."),
            h.nav
              .attrs({ "aria-label": "OpenAgents links" })
              .class("oa-launch-links")
              .children(
                h.a.attrs({ href: "/docs", "data-native-nav": "true" }).class("oa-launch-link").children("Docs"),
                h.a.attrs({ href: "/docs/mcp", "data-native-nav": "true" }).class("oa-launch-link").children("MCP"),
                h.a.attrs({ href: "/docs/api", "data-native-nav": "true" }).class("oa-launch-link").children("API"),
                h.a.attrs({ href: "/pricing", "data-native-nav": "true" }).class("oa-launch-link").children("Pricing"),
                h.a.attrs({ href: "/about", "data-native-nav": "true" }).class("oa-launch-link").children("About"),
                h.a.attrs({ href: "/contact", "data-native-nav": "true" }).class("oa-launch-link").children("Contact"),
                h.a.attrs({ href: "/privacy", "data-native-nav": "true" }).class("oa-launch-link").children("Privacy"),
                h.a.attrs({ href: "/terms", "data-native-nav": "true" }).class("oa-launch-link").children("Terms"),
                h.a.attrs({ href: "/llms.txt", "data-native-nav": "true" }).class("oa-launch-link").children("llms.txt"),
                h.a
                  .attrs({ href: "https://github.com/OpenAgentsInc/openagents.com", rel: "noopener noreferrer" })
                  .class("oa-launch-link")
                  .children("GitHub")
              )
          )
        )
      )
  }
})
