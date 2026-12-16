import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import {
  DA1_QUERY,
  KITTY_KEYBOARD_ALLOWLIST,
  MODIFY_OTHER_KEYS_DISABLE,
  MODIFY_OTHER_KEYS_ENABLE,
  TERMINAL_CAPABILITY_PROBE_SEQUENCE,
  TERMINAL_RESTORE_SEQUENCE,
  XTVERSION_QUERY,
  DesktopNotifier,
  TabProgressController,
  TerminalTitleController,
  buildDesktopNotificationSequence,
  buildOsc0ResetSequence,
  buildOsc0TitleSequence,
  buildOsc94ProgressSequence,
  copyToClipboardUnified,
  detectIncompatibleFullscreenReason,
  detectNotificationChannel,
  drainTtyInputSync,
  formatDynamicTerminalTitle,
  formatOsc8Link,
  isSshSession,
  legacyScreenModeToTuiScreenMode,
  maybeGetTmuxMouseHint,
  parseDa1Response,
  parseXtVersionResponse,
  probeTerminalCapabilities,
  probeTmuxControlModeSync,
  probeTmuxMouseOptionSync,
  readStoredPreferences,
  resolveKeyboardProtocolConfig,
  resolvePreferenceTuiScreenMode,
  resolveTuiScreenMode,
  restoreTerminalSync,
  saveStoredPreferences,
  supportsKittyKeyboardProtocol,
  supportsOsc8Hyperlinks,
  supportsOsc94Progress,
  tuiScreenModeToLegacyScreenMode,
  wrapForMultiplexer
} from "../src/index.ts"

describe("Wave 1F — Screen Mode Consolidation & Sync tmux Probe", () => {
  it("consolidates legacy screenMode onto canonical tuiScreenMode while keeping backward read/write compat", () => {
    expect(legacyScreenModeToTuiScreenMode("inline")).toBe("classic")
    expect(legacyScreenModeToTuiScreenMode("alternate-screen")).toBe("fullscreen")
    expect(tuiScreenModeToLegacyScreenMode("classic")).toBe("inline")
    expect(tuiScreenModeToLegacyScreenMode("fullscreen")).toBe("alternate-screen")

    expect(resolvePreferenceTuiScreenMode({ screenMode: "inline" })).toBe("classic")
    expect(resolvePreferenceTuiScreenMode({ screenMode: "alternate-screen" })).toBe("fullscreen")
    expect(
      resolvePreferenceTuiScreenMode({ screenMode: "inline", tuiScreenMode: "fullscreen" })
    ).toBe("fullscreen")

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1f-prefs-"))
    try {
      // Legacy preferences.json containing only `screenMode` auto-populates canonical `tuiScreenMode` on read.
      const prefsPath = path.join(tmpHome, ".openagents", "psionic-code", "preferences.json")
      fs.mkdirSync(path.dirname(prefsPath), { recursive: true })
      fs.writeFileSync(prefsPath, JSON.stringify({ screenMode: "inline", theme: "dark-daltonized" }), "utf8")

      const fromDisk = readStoredPreferences(tmpHome)
      expect(fromDisk?.tuiScreenMode).toBe("classic")
      expect(fromDisk?.screenMode).toBe("inline")
      expect(fromDisk?.theme).toBe("dark-daltonized")

      // Writing canonical `tuiScreenMode` updates canonical key and clears stale legacy `screenMode`.
      saveStoredPreferences({ tuiScreenMode: "fullscreen" }, tmpHome)
      const afterCanonical = readStoredPreferences(tmpHome)
      expect(afterCanonical?.tuiScreenMode).toBe("fullscreen")
      expect(afterCanonical?.screenMode).toBeUndefined()

      // Legacy writer passing `screenMode` also keeps `tuiScreenMode` synchronized.
      saveStoredPreferences({ screenMode: "inline" }, tmpHome)
      const afterLegacy = readStoredPreferences(tmpHome)
      expect(afterLegacy?.screenMode).toBe("inline")
      expect(afterLegacy?.tuiScreenMode).toBe("classic")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("probes tmux control mode synchronously via tmux display-message and falls back to split-footer", () => {
    // Outside TMUX: never invokes tmux
    let called = false
    expect(
      probeTmuxControlModeSync({
        env: { TERM: "xterm-256color" },
        execFileSyncImpl: () => {
          called = true
          return "1\n"
        }
      })
    ).toBe(false)
    expect(called).toBe(false)

    // Inside TMUX with client_control_mode === 1
    expect(
      probeTmuxControlModeSync({
        env: { TMUX: "/tmp/tmux-501/default,123,0" },
        execFileSyncImpl: (file, args) => {
          expect(file).toBe("tmux")
          expect(args).toEqual(["display-message", "-p", "#{client_control_mode}"])
          return "1\n"
        }
      })
    ).toBe(true)

    // Inside TMUX with client_control_mode === 0
    expect(
      probeTmuxControlModeSync({
        env: { TMUX: "/tmp/tmux-501/default,123,0" },
        execFileSyncImpl: () => "0\n"
      })
    ).toBe(false)

    // Error / timeout fails safe to false
    expect(
      probeTmuxControlModeSync({
        env: { TMUX: "/tmp/tmux-501/default,123,0" },
        execFileSyncImpl: () => {
          throw new Error("ETIMEDOUT")
        }
      })
    ).toBe(false)

    // Auto-fallback via probeTmuxControlMode in detectIncompatibleFullscreenReason & resolveTuiScreenMode
    const reason = detectIncompatibleFullscreenReason({
      env: { TERM: "xterm-256color", TMUX: "/tmp/tmux-501/default,99,0" },
      columns: 120,
      probeTmuxControlMode: () => true
    })
    expect(reason).toContain("tmux -CC control mode")

    const resolved = resolveTuiScreenMode({
      env: { TERM: "xterm-256color", TMUX: "/tmp/tmux-501/default,99,0" },
      columns: 120,
      probeTmuxControlMode: () => true
    })
    expect(resolved.screenMode).toBe("split-footer")
    expect(resolved.source).toBe("auto-fallback")

    // tmux mouse option probe & hint
    expect(
      probeTmuxMouseOptionSync({
        env: { TMUX: "/tmp/tmux-501/default,99,0" },
        execFileSyncImpl: () => "off\n"
      })
    ).toBe(false)
    expect(
      maybeGetTmuxMouseHint({
        env: { TMUX: "/tmp/tmux-501/default,99,0" },
        probeMouse: () => false
      })
    ).toContain("tmux set -g mouse on")
    expect(
      maybeGetTmuxMouseHint({
        env: { TMUX: "/tmp/tmux-501/default,99,0" },
        probeMouse: () => true
      })
    ).toBeUndefined()
  })
})

describe("Wave 1F — OSC 0 Title, OSC 9/99/777/BEL Notifier, OSC 9;4 Progress & OSC 8", () => {
  it("wraps escape sequences cleanly for tmux and GNU screen multiplexers", () => {
    const seq = "\x1b]9;hello\x07"
    expect(wrapForMultiplexer(seq, {})).toBe(seq)
    expect(wrapForMultiplexer(seq, { TMUX: "/tmp/tmux,1,0" })).toBe(
      "\x1bPtmux;\x1b\x1b]9;hello\x07\x1b\\"
    )
    expect(wrapForMultiplexer(seq, { STY: "1234.pts-0" })).toBe(
      "\x1bP\x1b\x1b]9;hello\x07\x1b\\"
    )
  })

  it("supports OSC 8 id= parameter and terminal allowlist detection", () => {
    expect(supportsOsc8Hyperlinks({ TERM_PROGRAM: "ghostty" })).toBe(true)
    expect(supportsOsc8Hyperlinks({ KITTY_WINDOW_ID: "1" })).toBe(true)
    expect(supportsOsc8Hyperlinks({ VTE_VERSION: "7600" })).toBe(true)
    expect(supportsOsc8Hyperlinks({ TERM: "xterm" })).toBe(false)
    expect(supportsOsc8Hyperlinks({ TERM: "xterm" }, "ghostty 1.2.0")).toBe(true)
    expect(supportsOsc8Hyperlinks({ TERM_PROGRAM: "ghostty", PSIONIC_DISABLE_OSC8: "1" })).toBe(false)

    const withId = formatOsc8Link("https://example.com", "Example", {
      enabled: true,
      id: "link-42"
    })
    expect(withId).toBe("\x1b]8;id=link-42;https://example.com\x1b\\Example\x1b]8;;\x1b\\")
  })

  it("drives OSC 0 dynamic terminal titles with control-char stripping, busy animation, focus pause & reset", () => {
    expect(formatDynamicTerminalTitle({ state: "idle", sessionTitle: "Refactor auth" })).toBe(
      "● Refactor auth"
    )
    expect(formatDynamicTerminalTitle({ state: "busy", sessionTitle: "Refactor", spinnerIndex: 0 })).toBe(
      "⠂ Refactor"
    )
    expect(formatDynamicTerminalTitle({ state: "busy", sessionTitle: "Refactor", spinnerIndex: 1 })).toBe(
      "⠐ Refactor"
    )
    expect(
      formatDynamicTerminalTitle({ state: "waiting-approval", toolName: "bash", sessionTitle: "Demo" })
    ).toBe("|| Approve bash · Demo")

    // Control characters injected in title are stripped
    const safeSeq = buildOsc0TitleSequence("Hello\x1b]52;c;bad\x07\nWorld", { env: {} })
    expect(safeSeq).toBe("\x1b]0;Hello]52;c;bad World\x07")
    expect(buildOsc0ResetSequence({ env: { TMUX: "/tmp/tmux" } })).toBe(
      "\x1bPtmux;\x1b\x1b]0;\x07\x1b\\"
    )

    vi.useFakeTimers()
    try {
      const emitted: Array<string> = []
      const ctrl = new TerminalTitleController({
        baseTitle: "Psionic Code",
        intervalMs: 100,
        setTitle: (t) => emitted.push(t)
      })
      ctrl.setState("busy")
      expect(emitted).toEqual(["⠂ Psionic Code"])
      vi.advanceTimersByTime(100)
      expect(emitted).toEqual(["⠂ Psionic Code", "⠐ Psionic Code"])

      // Blur pauses animation ticks
      ctrl.setFocused(false)
      vi.advanceTimersByTime(500)
      expect(emitted).toHaveLength(2)

      // Waiting for approval updates immediately
      ctrl.setState("waiting-approval", { toolName: "edit" })
      expect(emitted[emitted.length - 1]).toBe("|| Approve edit · Psionic Code")

      // Dispose resets title to empty string
      ctrl.dispose()
      expect(emitted[emitted.length - 1]).toBe("")
    } finally {
      vi.useRealTimers()
    }
  })

  it("emits multiplexer-safe OSC 9 / 99 / 777 / BEL desktop notifications gated on blur", () => {
    expect(detectNotificationChannel({ KITTY_WINDOW_ID: "1" })).toBe("kitty")
    expect(detectNotificationChannel({ TERM_PROGRAM: "ghostty" })).toBe("ghostty")
    expect(detectNotificationChannel({ TERM_PROGRAM: "iTerm.app" })).toBe("iterm2")
    expect(detectNotificationChannel({ TERM: "dumb" })).toBe("disabled")
    expect(detectNotificationChannel({ TERM: "xterm-256color" })).toBe("terminal_bell")

    // OSC 9 (iTerm2) + tmux passthrough
    expect(
      buildDesktopNotificationSequence(
        { title: "Psionic", body: "Done" },
        { channel: "iterm2", env: { TMUX: "/tmp/tmux" } }
      )
    ).toBe("\x1bPtmux;\x1b\x1b]9;Psionic: Done\x07\x1b\\")

    // OSC 99 (Kitty) title + body
    const kittySeq = buildDesktopNotificationSequence(
      { title: "Psionic", body: "Approve bash", id: "req1", urgency: "critical" },
      { channel: "kitty", env: {} }
    )
    expect(kittySeq).toContain("\x1b]99;i=req1:d=0:p=title:u=2;Psionic\x1b\\")
    expect(kittySeq).toContain("\x1b]99;i=req1:d=1:p=body:u=2;Approve bash\x1b\\")

    // OSC 777 (Ghostty)
    expect(
      buildDesktopNotificationSequence(
        { title: "Psionic", body: "Turn done" },
        { channel: "ghostty", env: {} }
      )
    ).toBe("\x1b]777;notify;Psionic;Turn done\x1b\\")

    // BEL fallback
    expect(
      buildDesktopNotificationSequence({ body: "Ping" }, { channel: "terminal_bell", env: {} })
    ).toBe("\x07")

    // DesktopNotifier focus & duration gating
    const written: Array<string> = []
    const notifier = new DesktopNotifier({
      channel: "ghostty",
      env: {},
      minTurnDurationMs: 10_000,
      write: (s) => written.push(s)
    })
    // Focused: suppressed
    expect(notifier.notifyApprovalNeeded("bash")).toBe(false)
    expect(written).toHaveLength(0)

    // Blurred: emits approval notification, suppresses short (<10s) turn, emits >=10s turn
    notifier.setFocused(false)
    expect(notifier.notifyApprovalNeeded("bash")).toBe(true)
    expect(notifier.notifyTurnComplete(3_000)).toBe(false)
    expect(notifier.notifyTurnComplete(12_000)).toBe(true)
    expect(written).toHaveLength(2)
    expect(written[0]).toContain("Approval needed for bash")
    expect(written[1]).toContain("Turn completed in 12s")
  })

  it("emits OSC 9;4 tab progress bars and explicitly skips WT_SESSION", () => {
    // WT_SESSION MUST always be skipped
    expect(supportsOsc94Progress({ WT_SESSION: "guid-123", TERM_PROGRAM: "ghostty" })).toBe(false)
    expect(supportsOsc94Progress({ WT_SESSION: "guid-123", ConEmuPID: "42" })).toBe(false)

    // Supported terminals
    expect(supportsOsc94Progress({ TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.2.0" })).toBe(true)
    expect(supportsOsc94Progress({ TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.1.0" })).toBe(false)
    expect(supportsOsc94Progress({ TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "3.6.6" })).toBe(true)
    expect(supportsOsc94Progress({ TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "3.5.10" })).toBe(false)
    expect(supportsOsc94Progress({ ConEmuPID: "1234" })).toBe(true)

    expect(buildOsc94ProgressSequence("indeterminate", undefined, { env: {} })).toBe("\x1b]9;4;3;\x07")
    expect(buildOsc94ProgressSequence("normal", 64, { env: {} })).toBe("\x1b]9;4;1;64\x07")
    expect(buildOsc94ProgressSequence("error", 100, { env: {} })).toBe("\x1b]9;4;2;100\x07")
    expect(buildOsc94ProgressSequence("clear", undefined, { env: { TMUX: "/tmp/tmux" } })).toBe(
      "\x1bPtmux;\x1b\x1b]9;4;0;\x07\x1b\\"
    )

    const out: Array<string> = []
    const progress = new TabProgressController({
      env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.2.1" },
      write: (s) => out.push(s)
    })
    expect(progress.isSupported()).toBe(true)
    progress.setIndeterminate()
    progress.setIndeterminate() // deduped
    progress.setProgress(50)
    progress.dispose()
    expect(out).toEqual(["\x1b]9;4;3;\x07", "\x1b]9;4;1;50\x07", "\x1b]9;4;0;\x07"])
  })
})

describe("Wave 1F — Kitty Allowlist, modifyOtherKeys, XTVERSION+DA1 Probe, Clipboard & Clean Exit", () => {
  it("guards Kitty CSI-u behind terminal allowlist and falls back to modifyOtherKeys (>4;2m)", () => {
    expect(KITTY_KEYBOARD_ALLOWLIST.has("ghostty")).toBe(true)
    expect(supportsKittyKeyboardProtocol({ TERM_PROGRAM: "ghostty" })).toBe(true)
    expect(supportsKittyKeyboardProtocol({ KITTY_WINDOW_ID: "4" })).toBe(true)
    expect(supportsKittyKeyboardProtocol({ TERM_PROGRAM: "Apple_Terminal" })).toBe(false)
    expect(supportsKittyKeyboardProtocol({ TERM: "xterm-256color" })).toBe(false)
    expect(supportsKittyKeyboardProtocol({ TERM_PROGRAM: "ghostty", TMUX: "/tmp/tmux" })).toBe(false)
    expect(supportsKittyKeyboardProtocol({ TERM: "xterm-256color" }, "kitty(0.36.0)")).toBe(true)
    expect(supportsKittyKeyboardProtocol({ TERM_PROGRAM: "ghostty", PSIONIC_KITTY_KEYBOARD: "0" })).toBe(false)

    const kittyCfg = resolveKeyboardProtocolConfig({ TERM_PROGRAM: "ghostty" })
    expect(kittyCfg.useKittyKeyboard).toBe(true)
    expect(kittyCfg.useModifyOtherKeys).toBe(false)

    const fallbackCfg = resolveKeyboardProtocolConfig({ TERM: "xterm-256color" })
    expect(fallbackCfg.useKittyKeyboard).toBe(false)
    expect(fallbackCfg.useModifyOtherKeys).toBe(true)
    expect(fallbackCfg.enableSequence).toBe(MODIFY_OTHER_KEYS_ENABLE)
    expect(fallbackCfg.disableSequence).toBe(MODIFY_OTHER_KEYS_DISABLE)
  })

  it("parses XTVERSION + DA1 responses and completes capability probe immediately on DA1 sentinel", async () => {
    expect(TERMINAL_CAPABILITY_PROBE_SEQUENCE).toBe(`${XTVERSION_QUERY}${DA1_QUERY}`)
    expect(parseXtVersionResponse("\x1bP>|ghostty 1.2.3\x1b\\")).toEqual({
      raw: "ghostty 1.2.3",
      name: "ghostty",
      version: "1.2.3"
    })
    expect(parseXtVersionResponse("\x1bP>|xterm.js(5.5.0)\x1b\\")).toEqual({
      raw: "xterm.js(5.5.0)",
      name: "xterm.js",
      version: "5.5.0"
    })
    expect(parseDa1Response("\x1b[?62;22c")).toEqual([62, 22])

    const mockStdin = new EventEmitter() as EventEmitter & {
      isTTY: boolean
      isRaw: boolean
      setRawMode: (m: boolean) => void
    }
    mockStdin.isTTY = true
    mockStdin.isRaw = false
    const rawTransitions: Array<boolean> = []
    mockStdin.setRawMode = (m) => {
      rawTransitions.push(m)
      mockStdin.isRaw = m
    }

    const written: Array<string> = []
    const probePromise = probeTerminalCapabilities({
      env: { TERM: "xterm-256color", SSH_CONNECTION: "10.0.0.1 5555 10.0.0.2 22" },
      stdin: mockStdin,
      isStdoutTTY: true,
      timeoutMs: 2_000,
      write: (seq) => {
        written.push(seq)
        // Simulate remote xterm.js replying with XTVERSION + DA1 immediately
        queueMicrotask(() => {
          mockStdin.emit("data", Buffer.from("\x1bP>|xterm.js(5.5.0)\x1b\\\x1b[?1;2c"))
        })
      }
    })

    const result = await probePromise
    expect(written).toEqual([TERMINAL_CAPABILITY_PROBE_SEQUENCE])
    expect(result.responded).toBe(true)
    expect(result.terminalName).toBe("xterm.js")
    expect(result.terminalVersion).toBe("5.5.0")
    expect(result.isXtermJs).toBe(true)
    expect(result.da1Params).toEqual([1, 2])
    expect(rawTransitions).toEqual([true, false])
  })

  it("copies clipboard via !SSH_CONNECTION native -> tmux load-buffer -> OSC 52 fallback chain", () => {
    expect(isSshSession({})).toBe(false)
    expect(isSshSession({ SSH_CONNECTION: "1 2 3 4" })).toBe(true)

    // Tier 1: local macOS uses pbcopy
    const cmds1: Array<string> = []
    const r1 = copyToClipboardUnified("hello", {
      platform: "darwin",
      env: {},
      execFileSyncImpl: (file) => {
        cmds1.push(file)
      }
    })
    expect(r1).toEqual({ ok: true, method: "native", bytes: 5, command: "pbcopy" })
    expect(cmds1).toEqual(["pbcopy"])

    // Tier 2: over SSH inside tmux skips pbcopy and runs tmux load-buffer -w -
    const cmds2: Array<string> = []
    const r2 = copyToClipboardUnified("remote", {
      platform: "darwin",
      env: { SSH_CONNECTION: "1 2 3 4", TMUX: "/tmp/tmux" },
      execFileSyncImpl: (file, args) => {
        cmds2.push(`${file} ${args.join(" ")}`)
      }
    })
    expect(r2.ok).toBe(true)
    expect(r2.method).toBe("tmux")
    expect(cmds2).toEqual(["tmux load-buffer -w -"])

    // Tier 2 iTerm2 + SSH omits `-w` to prevent iTerm2 crash
    const cmds2b: Array<string> = []
    const r2b = copyToClipboardUnified("remote-iterm", {
      platform: "darwin",
      env: { SSH_CONNECTION: "1 2 3 4", TMUX: "/tmp/tmux", TERM_PROGRAM: "iTerm.app" },
      execFileSyncImpl: (file, args) => {
        cmds2b.push(`${file} ${args.join(" ")}`)
      }
    })
    expect(r2b.ok).toBe(true)
    expect(cmds2b).toEqual(["tmux load-buffer -"])

    // Tier 3: OSC 52 fallback when SSH without tmux (or native/tmux fail)
    const oscWrites: Array<string> = []
    const r3 = copyToClipboardUnified("osc-only", {
      platform: "darwin",
      env: { SSH_CONNECTION: "1 2 3 4" },
      isTTY: true,
      write: (seq) => oscWrites.push(seq)
    })
    expect(r3).toEqual({ ok: true, method: "osc52", bytes: 8 })
    expect(oscWrites[0]).toBe(`\x1b]52;c;${Buffer.from("osc-only").toString("base64")}\x1b\\`)
  })

  it("emits expanded terminal restore sequence and drains /dev/tty non-blockingly on exit", () => {
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[?1000l")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[?1004l")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[?2004l")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[<u")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[>4;0m")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b]9;4;0;\x07")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b]0;\x07")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b]111;\x07")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[?25h")
    expect(TERMINAL_RESTORE_SEQUENCE).toContain("\x1b[?1049l")

    let closedFd: number | undefined
    let reads = 0
    const drained = drainTtyInputSync({
      ttyPath: "/dev/tty",
      maxChunks: 8,
      chunkBytes: 128,
      openSyncImpl: () => 42,
      readSyncImpl: (_fd, _buf) => {
        reads += 1
        if (reads <= 2) return 32
        const err = new Error("EAGAIN") as NodeJS.ErrnoException
        err.code = "EAGAIN"
        throw err
      },
      closeSyncImpl: (fd) => {
        closedFd = fd
      }
    })
    expect(drained).toBe(64)
    expect(closedFd).toBe(42)

    const seqs: Array<string> = []
    let drainClosed = false
    restoreTerminalSync({
      isTTY: true,
      writeSyncImpl: (s) => seqs.push(s),
      drainOptions: {
        openSyncImpl: () => 7,
        readSyncImpl: () => 0,
        closeSyncImpl: () => {
          drainClosed = true
        }
      }
    })
    expect(seqs).toEqual([TERMINAL_RESTORE_SEQUENCE])
    expect(drainClosed).toBe(true)
  })
})
