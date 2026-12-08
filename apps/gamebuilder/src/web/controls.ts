/**
 * Unified cross-device controls (Desktop Keyboard/Mouse + Mobile Touch thumbstick +
 * W3C Standard Gamepad API) emitting deterministic `InputFrame` vectors and camera orbit deltas.
 */

export const GAMEPAD_DEADZONE = 0.15
export const GAMEPAD_TRIGGER_THRESHOLD = 0.5
export const GAMEPAD_LOOK_YAW_SPEED = 2.6
export const GAMEPAD_LOOK_PITCH_SPEED = 1.8
export const CAMERA_PITCH_MIN = 0.18
export const CAMERA_PITCH_MAX = 1.15
export const DEFAULT_HOTBAR_SLOTS = 6

/** Minimal W3C Gamepad button shape for browser + deterministic test polling. */
export interface GamepadButtonLike {
  readonly pressed: boolean
  readonly value: number
}

/** Minimal W3C Gamepad shape for browser + deterministic test polling. */
export interface GamepadLike {
  readonly id: string
  readonly connected: boolean
  readonly axes: ReadonlyArray<number>
  readonly buttons: ReadonlyArray<GamepadButtonLike>
}

export interface GamepadPollSnapshot {
  readonly connected: boolean
  readonly id: string | null
  readonly leftX: number
  readonly leftZ: number
  readonly rightX: number
  readonly rightY: number
  readonly jump: boolean
}

export interface LiveInputState {
  moveX: number
  moveZ: number
  jump: boolean
  yaw: number
  pitch: number
  touchStickX: number
  touchStickZ: number
  touchJump: boolean
  gamepadStickX: number
  gamepadStickZ: number
  gamepadJump: boolean
  gamepadConnected: boolean
  gamepadId: string | null
}

export interface ControlsCallbacks {
  readonly onPlace: () => void
  readonly onBreak: () => void
  readonly onOpenChest: () => void
  readonly onInspect: () => void
  readonly onSelectSlot: (slotIndex: number) => void
  readonly onCycleSlot?: (delta: -1 | 1) => void
  readonly hotbarSlots?: number
}

/** Applies a deadzone to a raw gamepad axis value in [-1, 1], rescaling smoothly to [-1, 1]. */
export const applyGamepadDeadzone = (raw: number, deadzone = GAMEPAD_DEADZONE): number => {
  if (!Number.isFinite(raw)) return 0
  const clamped = Math.max(-1, Math.min(1, raw))
  const mag = Math.abs(clamped)
  if (mag <= deadzone) return 0
  const scaled = (mag - deadzone) / (1 - deadzone)
  return clamped < 0 ? -scaled : scaled
}

const isButtonActive = (
  buttons: ReadonlyArray<GamepadButtonLike>,
  index: number,
  threshold = GAMEPAD_TRIGGER_THRESHOLD
): boolean => {
  const btn = buttons[index]
  if (!btn) return false
  return Boolean(btn.pressed) || btn.value >= threshold
}

/** Standard W3C Gamepad button indices (Xbox / PlayStation / Nintendo Pro layout). */
export const GAMEPAD_BUTTON = {
  JUMP: 0, // A / Cross
  OPEN_CHEST: 2, // X / Square
  INSPECT: 3, // Y / Triangle
  HOTBAR_PREV: 4, // LB / L1
  HOTBAR_NEXT: 5, // RB / R1
  BREAK: 6, // LT / L2
  PLACE: 7 // RT / R2
} as const

export class UnifiedControls {
  readonly state: LiveInputState = {
    moveX: 0,
    moveZ: 0,
    jump: false,
    yaw: 0,
    pitch: 0.42,
    touchStickX: 0,
    touchStickZ: 0,
    touchJump: false,
    gamepadStickX: 0,
    gamepadStickZ: 0,
    gamepadJump: false,
    gamepadConnected: false,
    gamepadId: null
  }

  private readonly keys = new Set<string>()
  private dragging = false
  private lastPointerX = 0
  private lastPointerY = 0
  private callbacks: ControlsCallbacks | null = null
  private selectedSlot = 0
  private readonly prevGamepadButtons = new Map<number, boolean>()
  private readonly cleanups: Array<() => void> = []

  attach(canvas: HTMLCanvasElement, callbacks: ControlsCallbacks): void {
    this.callbacks = callbacks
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
        this.selectedSlot = Number(k) - 1
        callbacks.onSelectSlot(this.selectedSlot)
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
      this.state.pitch = Math.max(
        CAMERA_PITCH_MIN,
        Math.min(CAMERA_PITCH_MAX, this.state.pitch + dy * 0.0045)
      )
    }

    const onPointerUp = () => {
      this.dragging = false
    }

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
    }

    const onGamepadDisconnected = () => {
      this.clearGamepadState()
    }

    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    canvas.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
    canvas.addEventListener("contextmenu", onContextMenu)
    window.addEventListener("gamepaddisconnected", onGamepadDisconnected)

    this.cleanups.push(
      () => window.removeEventListener("keydown", onKeyDown),
      () => window.removeEventListener("keyup", onKeyUp),
      () => canvas.removeEventListener("pointerdown", onPointerDown),
      () => window.removeEventListener("pointermove", onPointerMove),
      () => window.removeEventListener("pointerup", onPointerUp),
      () => canvas.removeEventListener("contextmenu", onContextMenu),
      () => window.removeEventListener("gamepaddisconnected", onGamepadDisconnected)
    )
  }

  /** Attach callbacks without DOM listeners (useful for headless / gamepad-only unit tests). */
  setCallbacks(callbacks: ControlsCallbacks): void {
    this.callbacks = callbacks
  }

  /** Sync current selected hotbar slot so LB/RB cycling stays aligned with HUD clicks. */
  setSelectedSlot(slotIndex: number): void {
    const total = Math.max(1, this.callbacks?.hotbarSlots ?? DEFAULT_HOTBAR_SLOTS)
    this.selectedSlot = ((slotIndex % total) + total) % total
  }

  /** Inject synthetic key state cleanly alongside touch/gamepad (also used by tests). */
  setKeyState(key: string, pressed: boolean): void {
    const normalized = key.toLowerCase()
    if (pressed) {
      this.keys.add(normalized)
    } else {
      this.keys.delete(normalized)
    }
    this.recompute()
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

  /**
   * Polls the W3C Gamepad API (`navigator.getGamepads()` or injected array) for one frame.
   * Updates stick movement, camera look orbit, jump hold, and edge-triggered build/interact buttons.
   */
  pollGamepad(
    dtSec: number,
    injectedGamepads?: ReadonlyArray<GamepadLike | null>
  ): GamepadPollSnapshot {
    const rawList: ReadonlyArray<GamepadLike | null> =
      injectedGamepads ??
      (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function"
        ? (Array.from(navigator.getGamepads()) as ReadonlyArray<GamepadLike | null>)
        : [])

    const pad = rawList.find((g): g is GamepadLike => Boolean(g && g.connected)) ?? null
    if (!pad) {
      if (this.state.gamepadConnected) {
        this.clearGamepadState()
      }
      return {
        connected: false,
        id: null,
        leftX: 0,
        leftZ: 0,
        rightX: 0,
        rightY: 0,
        jump: false
      }
    }

    const leftX = applyGamepadDeadzone(pad.axes[0] ?? 0)
    const leftZ = applyGamepadDeadzone(pad.axes[1] ?? 0)
    const rightX = applyGamepadDeadzone(pad.axes[2] ?? 0)
    const rightY = applyGamepadDeadzone(pad.axes[3] ?? 0)

    const safeDt = Math.max(0, Math.min(0.25, dtSec))
    if (rightX !== 0) {
      this.state.yaw -= rightX * GAMEPAD_LOOK_YAW_SPEED * safeDt
    }
    if (rightY !== 0) {
      this.state.pitch = Math.max(
        CAMERA_PITCH_MIN,
        Math.min(CAMERA_PITCH_MAX, this.state.pitch + rightY * GAMEPAD_LOOK_PITCH_SPEED * safeDt)
      )
    }

    const jump = isButtonActive(pad.buttons, GAMEPAD_BUTTON.JUMP, 0.5)
    this.state.gamepadConnected = true
    this.state.gamepadId = pad.id
    this.state.gamepadStickX = leftX
    this.state.gamepadStickZ = leftZ
    this.state.gamepadJump = jump

    const onEdgePress = (btnIndex: number, handler: () => void) => {
      const pressed = isButtonActive(pad.buttons, btnIndex)
      const wasPressed = this.prevGamepadButtons.get(btnIndex) ?? false
      this.prevGamepadButtons.set(btnIndex, pressed)
      if (pressed && !wasPressed) {
        handler()
      }
    }

    const cb = this.callbacks
    if (cb) {
      onEdgePress(GAMEPAD_BUTTON.PLACE, () => cb.onPlace())
      onEdgePress(GAMEPAD_BUTTON.BREAK, () => cb.onBreak())
      onEdgePress(GAMEPAD_BUTTON.OPEN_CHEST, () => cb.onOpenChest())
      onEdgePress(GAMEPAD_BUTTON.INSPECT, () => cb.onInspect())
      onEdgePress(GAMEPAD_BUTTON.HOTBAR_PREV, () => this.cycleHotbar(-1))
      onEdgePress(GAMEPAD_BUTTON.HOTBAR_NEXT, () => this.cycleHotbar(1))
    }

    this.recompute()
    return {
      connected: true,
      id: pad.id,
      leftX,
      leftZ,
      rightX,
      rightY,
      jump
    }
  }

  private cycleHotbar(delta: -1 | 1): void {
    const cb = this.callbacks
    if (!cb) return
    const total = Math.max(1, cb.hotbarSlots ?? DEFAULT_HOTBAR_SLOTS)
    this.selectedSlot = (this.selectedSlot + delta + total) % total
    if (cb.onCycleSlot) {
      cb.onCycleSlot(delta)
    } else {
      cb.onSelectSlot(this.selectedSlot)
    }
  }

  private clearGamepadState(): void {
    this.state.gamepadConnected = false
    this.state.gamepadId = null
    this.state.gamepadStickX = 0
    this.state.gamepadStickZ = 0
    this.state.gamepadJump = false
    this.prevGamepadButtons.clear()
    this.recompute()
  }

  private recompute(): void {
    let mx = this.state.touchStickX + this.state.gamepadStickX
    let mz = this.state.touchStickZ + this.state.gamepadStickZ
    if (this.keys.has("a") || this.keys.has("arrowleft")) mx -= 1
    if (this.keys.has("d") || this.keys.has("arrowright")) mx += 1
    if (this.keys.has("w") || this.keys.has("arrowup")) mz -= 1
    if (this.keys.has("s") || this.keys.has("arrowdown")) mz += 1
    this.state.moveX = Math.max(-1, Math.min(1, mx))
    this.state.moveZ = Math.max(-1, Math.min(1, mz))
    this.state.jump = this.keys.has(" ") || this.state.touchJump || this.state.gamepadJump
  }

  dispose(): void {
    for (const fn of this.cleanups) fn()
    this.cleanups.length = 0
    this.prevGamepadButtons.clear()
    this.callbacks = null
  }
}
