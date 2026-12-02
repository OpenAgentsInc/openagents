// Firm reason: 6 (Out-of-process macOS Computer Use safety gate & 5 non-negotiable refusal invariants #14271).
/**
 * Out-of-Process Computer Use Helper & Five Non-Negotiable Refusal Invariants (`#14271`).
 *
 * Isolates OS GUI safety evaluation (`ScreenCaptureKit` / `CGWindowList` + `AXUIElement` + `Carbon`
 * Secure Event Input + HID typing idle window) in an out-of-process helper and deterministically
 * aborts synthetic mouse/keyboard actions whenever any of the 5 invariants fail:
 * 1. `secure_input_active` — `IsSecureEventInputEnabled()` / `kCGSSessionSecureInputPID` / `AXSecureTextField`
 * 2. `user_actively_typing` — Recent physical HID keyboard/pointer activity within safety window
 * 3. `hit_test_foreign_pid` — Target `(x, y)` belongs to or is occluded by an ungranted foreign PID
 * 4. `off_space_containment_unverifiable` — Target window is on an inactive macOS Space or lacks bounds
 * 5. `ungranted_target_pid` — Target PID lacks native consent OR click-through perimeter `sessionHalo` is inactive
 */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const DEFAULT_HUMAN_TYPING_SAFETY_WINDOW_MS = 800

export type ComputerUseRefusalCode =
  | "secure_input_active"
  | "user_actively_typing"
  | "hit_test_foreign_pid"
  | "off_space_containment_unverifiable"
  | "ungranted_target_pid"

export type ComputerUseActionKind = "click" | "double_click" | "move" | "drag" | "scroll" | "key" | "type"

export interface ComputerUseRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ComputerUseWindowLayer {
  readonly windowId: number
  readonly ownerPid: number
  readonly ownerName: string
  /** Front-to-back z-order index (`0` is frontmost on screen). */
  readonly zOrder: number
  readonly bounds: ComputerUseRect
  readonly onActiveSpace: boolean
}

export interface ComputerUseEnvironmentSnapshot {
  readonly secureEventInputEnabled: boolean
  readonly focusedElementRole?: string | null | undefined
  readonly secureInputPid?: number | null | undefined
  /** Elapsed milliseconds since the last physical human HID keyboard/mouse event. */
  readonly lastHumanHidAgeMs: number
  readonly windowsFrontToBack: ReadonlyArray<ComputerUseWindowLayer>
}

export interface ComputerUseActionProposal {
  readonly sessionId: string
  readonly action: ComputerUseActionKind
  readonly targetPid: number
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly text?: string | undefined
}

export type ComputerUseSafetyDecision =
  | {
      readonly allowed: true
      readonly targetPid: number
      readonly hitWindowId: number | null
    }
  | {
      readonly allowed: false
      readonly code: ComputerUseRefusalCode
      readonly detail: string
    }

const pointInsideRect = (x: number, y: number, r: ComputerUseRect): boolean =>
  x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height

/**
 * Isolated native consent + `sessionHalo` registry reachable ONLY in the Electron main process
 * (never exposed over untrusted `oa-artifact://` or `oa-mcp-app://` frames).
 */
export class NativeComputerUseConsentRegistry {
  private readonly grantedBySession = new Map<string, Set<number>>()
  private readonly haloActiveSessions = new Set<string>()

  grantTargetPid(sessionId: string, pid: number): void {
    if (!Number.isFinite(pid) || pid <= 1) return
    let set = this.grantedBySession.get(sessionId)
    if (!set) {
      set = new Set<number>()
      this.grantedBySession.set(sessionId, set)
    }
    set.add(Math.floor(pid))
  }

  revokeSession(sessionId: string): void {
    this.grantedBySession.delete(sessionId)
    this.haloActiveSessions.delete(sessionId)
  }

  setSessionHaloActive(sessionId: string, active: boolean): void {
    if (active) this.haloActiveSessions.add(sessionId)
    else this.haloActiveSessions.delete(sessionId)
  }

  isSessionHaloActive(sessionId: string): boolean {
    return this.haloActiveSessions.has(sessionId)
  }

  getGrantedPids(sessionId: string): ReadonlySet<number> {
    return this.grantedBySession.get(sessionId) ?? new Set<number>()
  }
}

export const buildSessionHaloWindowOptions = (displayBounds: ComputerUseRect) => ({
  x: displayBounds.x,
  y: displayBounds.y,
  width: displayBounds.width,
  height: displayBounds.height,
  transparent: true,
  frame: false,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  closable: false,
  focusable: false,
  skipTaskbar: true,
  hasShadow: false,
  alwaysOnTop: true,
  clickThrough: true as const
})

/**
 * Pure deterministic evaluator enforcing all 5 Computer Use refusal invariants.
 */
export const evaluateComputerUseSafety = (params: {
  readonly proposal: ComputerUseActionProposal
  readonly snapshot: ComputerUseEnvironmentSnapshot
  readonly grantedPids: ReadonlySet<number>
  readonly sessionHaloActive: boolean
  readonly minHumanIdleWindowMs?: number | undefined
}): ComputerUseSafetyDecision => {
  const { proposal, snapshot, grantedPids, sessionHaloActive } = params
  const idleWindowMs = Math.max(100, params.minHumanIdleWindowMs ?? DEFAULT_HUMAN_TYPING_SAFETY_WINDOW_MS)

  // Invariant 1: Secure Input Protection (`secure_input_active`)
  const roleLower = (snapshot.focusedElementRole ?? "").trim().toLowerCase()
  if (
    snapshot.secureEventInputEnabled ||
    roleLower === "axsecuretextfield" ||
    (typeof snapshot.secureInputPid === "number" && snapshot.secureInputPid > 0)
  ) {
    return {
      allowed: false,
      code: "secure_input_active",
      detail:
        "Refused: macOS Secure Event Input or AXSecureTextField password prompt is active; synthetic input aborted."
    }
  }

  // Invariant 2: Active Human Typing / HID Guard (`user_actively_typing`)
  if (snapshot.lastHumanHidAgeMs < idleWindowMs) {
    return {
      allowed: false,
      code: "user_actively_typing",
      detail: `Refused: physical human HID input detected ${Math.round(snapshot.lastHumanHidAgeMs)} ms ago (< ${idleWindowMs} ms safety window).`
    }
  }

  // Invariant 5: Isolated Native Consent Boundary + `sessionHalo` (`ungranted_target_pid`)
  if (!grantedPids.has(proposal.targetPid)) {
    return {
      allowed: false,
      code: "ungranted_target_pid",
      detail: `Refused: target PID ${proposal.targetPid} has not been granted native Computer Use consent for session "${proposal.sessionId}".`
    }
  }
  if (!sessionHaloActive) {
    return {
      allowed: false,
      code: "ungranted_target_pid",
      detail: `Refused: click-through perimeter sessionHalo indicator is not active for session "${proposal.sessionId}".`
    }
  }

  // Invariant 4: Off-Space Containment (`off_space_containment_unverifiable`)
  const targetWindows = snapshot.windowsFrontToBack.filter(
    (w) => w.ownerPid === proposal.targetPid
  )
  if (targetWindows.length === 0) {
    return {
      allowed: false,
      code: "off_space_containment_unverifiable",
      detail: `Refused: target PID ${proposal.targetPid} has no verifiable window bounds on screen.`
    }
  }
  const activeSpaceTargetWindows = targetWindows.filter(
    (w) => w.onActiveSpace && w.bounds.width > 0 && w.bounds.height > 0
  )
  if (activeSpaceTargetWindows.length === 0) {
    return {
      allowed: false,
      code: "off_space_containment_unverifiable",
      detail: `Refused: target PID ${proposal.targetPid} windows are on an inactive macOS Space or off-screen.`
    }
  }

  // Invariant 3: Foreign-PID & Occlusion Hit-Test (`hit_test_foreign_pid`)
  const sortedLayers = [...snapshot.windowsFrontToBack]
    .filter((w) => w.onActiveSpace && w.bounds.width > 0 && w.bounds.height > 0)
    .sort((a, b) => a.zOrder - b.zOrder)

  const isPointerAction =
    proposal.action === "click" ||
    proposal.action === "double_click" ||
    proposal.action === "move" ||
    proposal.action === "drag" ||
    proposal.action === "scroll"

  if (isPointerAction) {
    if (
      typeof proposal.x !== "number" ||
      typeof proposal.y !== "number" ||
      !Number.isFinite(proposal.x) ||
      !Number.isFinite(proposal.y)
    ) {
      return {
        allowed: false,
        code: "off_space_containment_unverifiable",
        detail: "Refused: pointer action requires finite (x, y) screen coordinates."
      }
    }
    const topmostHit = sortedLayers.find((w) => pointInsideRect(proposal.x!, proposal.y!, w.bounds))
    if (!topmostHit) {
      return {
        allowed: false,
        code: "hit_test_foreign_pid",
        detail: `Refused: coordinates (${proposal.x}, ${proposal.y}) do not land inside any granted window for PID ${proposal.targetPid}.`
      }
    }
    if (topmostHit.ownerPid !== proposal.targetPid || !grantedPids.has(topmostHit.ownerPid)) {
      const underlyingGranted = sortedLayers.some(
        (w) =>
          w.ownerPid === proposal.targetPid &&
          w.zOrder > topmostHit.zOrder &&
          pointInsideRect(proposal.x!, proposal.y!, w.bounds)
      )
      return {
        allowed: false,
        code: "hit_test_foreign_pid",
        detail: underlyingGranted
          ? `Refused (foreign_overlay_above_granted): target PID ${proposal.targetPid} at (${proposal.x}, ${proposal.y}) is occluded by foreign window "${topmostHit.ownerName}" (PID ${topmostHit.ownerPid}).`
          : `Refused: coordinates (${proposal.x}, ${proposal.y}) hit foreign window "${topmostHit.ownerName}" (PID ${topmostHit.ownerPid}), expected PID ${proposal.targetPid}.`
      }
    }
    return {
      allowed: true,
      targetPid: proposal.targetPid,
      hitWindowId: topmostHit.windowId
    }
  }

  // Keyboard actions (`key` / `type`): verify frontmost active window belongs to granted targetPid!
  const frontmost = sortedLayers[0]
  if (!frontmost || frontmost.ownerPid !== proposal.targetPid) {
    return {
      allowed: false,
      code: "hit_test_foreign_pid",
      detail: `Refused: keyboard input targets PID ${proposal.targetPid}, but frontmost active window belongs to PID ${String(frontmost?.ownerPid ?? "none")} ("${frontmost?.ownerName ?? "unknown"}").`
    }
  }

  return {
    allowed: true,
    targetPid: proposal.targetPid,
    hitWindowId: frontmost.windowId
  }
}

export const ensureCompiledComputerUseProbe = (binDir?: string | undefined): string => {
  const outDir = binDir ? path.resolve(binDir) : path.join(os.homedir(), ".openagents", "bin")
  fs.mkdirSync(outDir, { recursive: true })
  const swiftSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "oa-cu-probe.swift")
  const binPath = path.join(outDir, "oa-cu-probe")
  const needsBuild =
    !fs.existsSync(binPath) ||
    fs.statSync(swiftSrc).mtimeMs > fs.statSync(binPath).mtimeMs
  if (needsBuild) {
    execFileSync("xcrun", ["swiftc", "-parse-as-library", "-O", swiftSrc, "-o", binPath], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000
    })
  }
  return binPath
}

const CU_HELPER_WORKER_SOURCE = `
const { execFileSync } = require("node:child_process");
const readline = require("node:readline");

function pointInsideRect(x, y, r) {
  return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
}

function evaluate(params) {
  const { proposal, snapshot, grantedPids, sessionHaloActive, minHumanIdleWindowMs } = params;
  const grantedSet = new Set(Array.isArray(grantedPids) ? grantedPids : []);
  const idleWindowMs = Math.max(100, Number(minHumanIdleWindowMs) || 800);
  const roleLower = String(snapshot.focusedElementRole || "").trim().toLowerCase();

  if (snapshot.secureEventInputEnabled || roleLower === "axsecuretextfield" || (typeof snapshot.secureInputPid === "number" && snapshot.secureInputPid > 0)) {
    return { allowed: false, code: "secure_input_active", detail: "Secure Event Input or AXSecureTextField active." };
  }
  if (snapshot.lastHumanHidAgeMs < idleWindowMs) {
    return { allowed: false, code: "user_actively_typing", detail: "Recent physical human HID input within safety window." };
  }
  if (!grantedSet.has(proposal.targetPid) || !sessionHaloActive) {
    return { allowed: false, code: "ungranted_target_pid", detail: "Target PID lacks native consent or sessionHalo is inactive." };
  }
  const targetWindows = (snapshot.windowsFrontToBack || []).filter((w) => w.ownerPid === proposal.targetPid);
  const activeSpaceTargets = targetWindows.filter((w) => w.onActiveSpace && w.bounds && w.bounds.width > 0 && w.bounds.height > 0);
  if (targetWindows.length === 0 || activeSpaceTargets.length === 0) {
    return { allowed: false, code: "off_space_containment_unverifiable", detail: "Target window is off-Space or bounds unverifiable." };
  }
  const sortedLayers = (snapshot.windowsFrontToBack || [])
    .filter((w) => w.onActiveSpace && w.bounds && w.bounds.width > 0 && w.bounds.height > 0)
    .sort((a, b) => a.zOrder - b.zOrder);
  const isPointer = ["click", "double_click", "move", "drag", "scroll"].includes(proposal.action);
  if (isPointer) {
    if (typeof proposal.x !== "number" || typeof proposal.y !== "number") {
      return { allowed: false, code: "off_space_containment_unverifiable", detail: "Missing pointer coordinates." };
    }
    const top = sortedLayers.find((w) => pointInsideRect(proposal.x, proposal.y, w.bounds));
    if (!top || top.ownerPid !== proposal.targetPid || !grantedSet.has(top.ownerPid)) {
      return { allowed: false, code: "hit_test_foreign_pid", detail: "Target coordinates hit or are occluded by a foreign PID." };
    }
    return { allowed: true, targetPid: proposal.targetPid, hitWindowId: top.windowId };
  }
  const frontmost = sortedLayers[0];
  if (!frontmost || frontmost.ownerPid !== proposal.targetPid) {
    return { allowed: false, code: "hit_test_foreign_pid", detail: "Frontmost keyboard focus belongs to a foreign PID." };
  }
  return { allowed: true, targetPid: proposal.targetPid, hitWindowId: frontmost.windowId };
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch (_) { return; }
  try {
    let snapshot = req.snapshot;
    if (!snapshot && req.probeBin) {
      const out = execFileSync(req.probeBin, [], { encoding: "utf8", timeout: 3000 });
      snapshot = JSON.parse(out);
    }
    const decision = evaluate({
      proposal: req.proposal,
      snapshot,
      grantedPids: req.grantedPids,
      sessionHaloActive: req.sessionHaloActive,
      minHumanIdleWindowMs: req.minHumanIdleWindowMs
    });
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, decision }) + "\\n");
  } catch (err) {
    process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: err && err.message ? err.message : String(err) }) + "\\n");
  }
});
`

/**
 * Out-of-process Computer Use helper daemon (`ELECTRON_RUN_AS_NODE=1` child process + native Swift
 * `oa-cu-probe` binary) evaluating OS safety state outside the Electron main event loop.
 */
export class OutOfProcessComputerUseHelper {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buf = ""
  private nextId = 1
  private readonly consent: NativeComputerUseConsentRegistry
  private readonly probeBinPath?: string | undefined
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (d: ComputerUseSafetyDecision) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(options?: {
    readonly consent?: NativeComputerUseConsentRegistry | undefined
    readonly probeBinPath?: string | undefined
  }) {
    this.consent = options?.consent ?? new NativeComputerUseConsentRegistry()
    this.probeBinPath = options?.probeBinPath
  }

  getConsentRegistry(): NativeComputerUseConsentRegistry {
    return this.consent
  }

  private ensureHelper(): ChildProcessWithoutNullStreams {
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
      return this.proc
    }
    const child = spawn(process.execPath, ["-e", CU_HELPER_WORKER_SOURCE], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })
    child.unref()
    this.proc = child
    this.buf = ""
    child.stdout.on("data", (c: Buffer) => {
      this.buf += c.toString("utf8")
      let nl = this.buf.indexOf("\n")
      while (nl >= 0) {
        const line = this.buf.slice(0, nl).trim()
        this.buf = this.buf.slice(nl + 1)
        if (line) {
          try {
            const parsed = JSON.parse(line) as {
              readonly id: number
              readonly ok: boolean
              readonly decision?: ComputerUseSafetyDecision
              readonly error?: string
            }
            const waiter = this.pending.get(parsed.id)
            if (waiter) {
              this.pending.delete(parsed.id)
              clearTimeout(waiter.timer)
              if (parsed.ok && parsed.decision) waiter.resolve(parsed.decision)
              else waiter.reject(new Error(parsed.error ?? "Computer Use helper failed"))
            }
          } catch {
            // ignore
          }
        }
        nl = this.buf.indexOf("\n")
      }
    })
    child.on("close", () => {
      if (this.proc === child) this.proc = null
      for (const [, w] of this.pending.entries()) {
        clearTimeout(w.timer)
        w.reject(new Error("Out-of-process Computer Use helper exited unexpectedly."))
      }
      this.pending.clear()
    })
    return child
  }

  async evaluateProposal(params: {
    readonly proposal: ComputerUseActionProposal
    readonly snapshotOverride?: ComputerUseEnvironmentSnapshot | undefined
    readonly minHumanIdleWindowMs?: number | undefined
    readonly timeoutMs?: number | undefined
  }): Promise<ComputerUseSafetyDecision> {
    const child = this.ensureHelper()
    const id = this.nextId++
    const grantedPids = [...this.consent.getGrantedPids(params.proposal.sessionId)]
    const sessionHaloActive = this.consent.isSessionHaloActive(params.proposal.sessionId)
    const probeBin =
      params.snapshotOverride === undefined && process.platform === "darwin"
        ? (this.probeBinPath ?? ensureCompiledComputerUseProbe())
        : undefined
    const timeoutMs = Math.max(250, params.timeoutMs ?? 5_000)

    return await new Promise<ComputerUseSafetyDecision>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Computer Use helper timed out after ${timeoutMs} ms.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(
        `${JSON.stringify({
          id,
          proposal: params.proposal,
          snapshot: params.snapshotOverride,
          probeBin,
          grantedPids,
          sessionHaloActive,
          minHumanIdleWindowMs: params.minHumanIdleWindowMs
        })}\n`,
        (err) => {
          if (err) {
            this.pending.delete(id)
            clearTimeout(timer)
            reject(err)
          }
        }
      )
    })
  }

  dispose(): void {
    const child = this.proc
    this.proc = null
    for (const [, w] of this.pending.entries()) {
      clearTimeout(w.timer)
      w.reject(new Error("OutOfProcessComputerUseHelper disposed."))
    }
    this.pending.clear()
    if (child) {
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
    }
  }
}
