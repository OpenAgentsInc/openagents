/**
 * Unified cross-device controls (Desktop Keyboard/Mouse + Mobile Touch thumbstick)
 * emitting deterministic `InputFrame` vectors and camera orbit deltas.
 */

export interface LiveInputState {
  moveX: number
  moveZ: number
  jump: boolean
  yaw: number
  pitch: number
  touchStickX: number
  touchStickZ: number
  touchJump: boolean
}

export interface ControlsCallbacks {
  readonly onPlace: () => void
  readonly onBreak: () => void
  readonly onOpenChest: () => void
  readonly onInspect: () => void
  readonly onSelectSlot: (slotIndex: number) => void
}

export class UnifiedControls {
  readonly state: LiveInputState = {
    moveX: 0,
    moveZ: 0,
    jump: false,
    yaw: 0,
    pitch: 0.42,
    touchStickX: 0,
    touchStickZ: 0,
    touchJump: false
  }

  private readonly keys = new Set<string>()
  private dragging = false
  private lastPointerX = 0
  private lastPointerY = 0
  private readonly cleanups: Array<() => void> = []

  attach(canvas: HTMLCanvasElement, callbacks: ControlsCallbacks): void {
    const isTyping = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null
      if (!el) return false
      const tag = el.tagName
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return
      const k = e.key.toLowerCase()
      this.keys.add(k)
      if (k === " ") {
        e.preventDefault()
      } else if (k === "e" || k === "b") {
        callbacks.onPlace()
      } else if (k === "x" || k === "backspace") {
        callbacks.onBreak()
      } else if (k === "f") {
        callbacks.onOpenChest()
      } else if (k === "i") {
        callbacks.onInspect()
      } else if (k >= "1" && k <= "6") {
        callbacks.onSelectSlot(Number(k) - 1)
      }
      this.recompute()
    }

    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.key.toLowerCase())
      this.recompute()
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 2) {
        callbacks.onBreak()
        return
      }
      this.dragging = true
      this.lastPointerX = e.clientX
      this.lastPointerY = e.clientY
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!this.dragging) return
      const dx = e.clientX - this.lastPointerX
      const dy = e.clientY - this.lastPointerY
      this.lastPointerX = e.clientX
      this.lastPointerY = e.clientY
      this.state.yaw -= dx * 0.0065
      this.state.pitch = Math.max(0.18, Math.min(1.15, this.state.pitch + dy * 0.0045))
    }

    const onPointerUp = () => {
      this.dragging = false
    }

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
    }

    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    canvas.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
    canvas.addEventListener("contextmenu", onContextMenu)

    this.cleanups.push(
      () => window.removeEventListener("keydown", onKeyDown),
      () => window.removeEventListener("keyup", onKeyUp),
      () => canvas.removeEventListener("pointerdown", onPointerDown),
      () => window.removeEventListener("pointermove", onPointerMove),
      () => window.removeEventListener("pointerup", onPointerUp),
      () => canvas.removeEventListener("contextmenu", onContextMenu)
    )
  }

  setTouchStick(x: number, z: number): void {
    this.state.touchStickX = Math.max(-1, Math.min(1, x))
    this.state.touchStickZ = Math.max(-1, Math.min(1, z))
    this.recompute()
  }

  setTouchJump(pressed: boolean): void {
    this.state.touchJump = pressed
    this.recompute()
  }

  private recompute(): void {
    let mx = this.state.touchStickX
    let mz = this.state.touchStickZ
    if (this.keys.has("a") || this.keys.has("arrowleft")) mx -= 1
    if (this.keys.has("d") || this.keys.has("arrowright")) mx += 1
    if (this.keys.has("w") || this.keys.has("arrowup")) mz -= 1
    if (this.keys.has("s") || this.keys.has("arrowdown")) mz += 1
    this.state.moveX = Math.max(-1, Math.min(1, mx))
    this.state.moveZ = Math.max(-1, Math.min(1, mz))
    this.state.jump = this.keys.has(" ") || this.state.touchJump
  }

  dispose(): void {
    for (const fn of this.cleanups) fn()
    this.cleanups.length = 0
  }
}
