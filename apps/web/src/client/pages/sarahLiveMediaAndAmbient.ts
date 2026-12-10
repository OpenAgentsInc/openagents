/**
 * Effect-native live screen capture (1 FPS JPEG frames over Gemini Live) and
 * ambient coding-session completion watcher for `/sarah` (#14633, #14634).
 */
import { Effect, Fiber, Layer, ManagedRuntime, Schedule } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

const sarahClientRuntime = ManagedRuntime.make(Layer.empty)

export class SarahLiveScreenShare {
  private stream: MediaStream | null = null
  private videoEl: HTMLVideoElement | null = null
  private canvasEl: HTMLCanvasElement | null = null
  private fiber: Fiber.Fiber<unknown, never> | null = null

  get active(): boolean {
    return this.stream !== null
  }

  async start(options: {
    readonly onFrame: (base64Jpeg: string) => void
    readonly onEnded: () => void
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string | null }> {
    if (typeof window === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
      return { ok: false, error: "Screen sharing is not supported in this browser." }
    }
    this.stop()
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 2 },
        audio: false
      })
      this.stream = stream
      const video = document.createElement("video")
      video.srcObject = stream
      video.muted = true
      video.playsInline = true
      await video.play().catch((err) => {
        recordNonFatalError("web/sarah-screen", err, "video-play")
      })
      this.videoEl = video
      this.canvasEl = document.createElement("canvas")

      const [track] = stream.getVideoTracks()
      if (track) {
        track.addEventListener("ended", () => {
          this.stop()
          options.onEnded()
        })
      }

      const captureOnce = Effect.sync(() => {
        if (!this.videoEl || !this.canvasEl) return
        const vw = this.videoEl.videoWidth
        const vh = this.videoEl.videoHeight
        if (!vw || !vh) return
        const scale = Math.min(1, 768 / Math.max(vw, vh))
        const cw = Math.max(1, Math.round(vw * scale))
        const ch = Math.max(1, Math.round(vh * scale))
        this.canvasEl.width = cw
        this.canvasEl.height = ch
        const ctx = this.canvasEl.getContext("2d")
        if (!ctx) return
        ctx.drawImage(this.videoEl, 0, 0, cw, ch)
        const dataUrl = this.canvasEl.toDataURL("image/jpeg", 0.72)
        const base64 = dataUrl.split(",")[1] ?? ""
        if (base64) options.onFrame(base64)
      })

      this.fiber = sarahClientRuntime.runFork(
        captureOnce.pipe(Effect.repeat(Schedule.spaced("1 second")))
      )
      return { ok: true }
    } catch (err) {
      this.stop()
      const msg = err instanceof Error ? err.message : "Could not start screen share."
      return { ok: false, error: /cancel|abort|denied/i.test(msg) ? null : msg }
    }
  }

  stop(): void {
    if (this.fiber) {
      void sarahClientRuntime.runPromise(Fiber.interrupt(this.fiber)).catch((err) => {
        recordNonFatalError("web/sarah-screen", err, "interrupt-fiber")
      })
      this.fiber = null
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop()
      }
      this.stream = null
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null
      this.videoEl = null
    }
    this.canvasEl = null
  }
}

export class SarahAmbientSessionWatcher {
  private fiber: Fiber.Fiber<unknown, never> | null = null
  private sessionId: string | null = null

  get activeSessionId(): string | null {
    return this.sessionId
  }

  start(sessionId: string, onTick: (sessionId: string) => Promise<void>): void {
    this.stop()
    this.sessionId = sessionId
    const tick = Effect.tryPromise({
      try: () => onTick(sessionId),
      catch: (err) => {
        recordNonFatalError("web/sarah-ambient", err, "watch-tick")
        return err
      }
    }).pipe(Effect.ignore)
    this.fiber = sarahClientRuntime.runFork(
      Effect.sleep("12 seconds").pipe(
        Effect.andThen(tick),
        Effect.repeat(Schedule.spaced("12 seconds"))
      )
    )
  }

  stop(): void {
    if (this.fiber) {
      void sarahClientRuntime.runPromise(Fiber.interrupt(this.fiber)).catch((err) => {
        recordNonFatalError("web/sarah-ambient", err, "interrupt-watch")
      })
      this.fiber = null
    }
    this.sessionId = null
  }
}
