// Firm reason: 6 (Unit tests for Windows NSIS detached-pipe EPIPE guard & electron-updater DesktopLogger wiring).
import { EventEmitter } from "node:events"
import { describe, expect, it, vi } from "vitest"

const mockAutoUpdater = vi.hoisted(() => ({
  logger: console as unknown,
  autoDownload: false,
  autoInstallOnAppQuit: false,
  on: vi.fn(),
  checkForUpdates: vi.fn(async () => null),
  quitAndInstall: vi.fn()
}))

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getVersion: () => "1.0.0",
    relaunch: vi.fn(),
    quit: vi.fn()
  },
  dialog: {
    showMessageBox: vi.fn(async () => ({ response: 1 }))
  }
}))

vi.mock("electron-updater", () => ({
  default: {
    autoUpdater: mockAutoUpdater
  }
}))

import {
  DesktopLogger,
  installBrokenStdioPipeGuard,
  isBrokenStdioPipeError,
  type GuardableWritableStream
} from "./logging.ts"
import { createAutoUpdaterLogger, initAutoUpdater } from "./updater.ts"

class FakeStdioStream extends EventEmitter implements GuardableWritableStream {
  readonly written: Array<string> = []
  throwOnWrite: Error | null = null

  write(...args: Array<unknown>): boolean {
    if (this.throwOnWrite) {
      throw this.throwOnWrite
    }
    this.written.push(String(args[0] ?? ""))
    const cb = args.length >= 2 ? args[args.length - 1] : undefined
    if (typeof cb === "function") {
      ;(cb as (err?: Error | null) => void)(null)
    }
    return true
  }
}

describe("Windows NSIS EPIPE stdio guard and autoUpdater logger", () => {
  it("recognizes broken stdio pipe error codes and ignores unrelated errors", () => {
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" })
    const destroyed = Object.assign(new Error("destroyed"), { code: "ERR_STREAM_DESTROYED" })
    const eof = Object.assign(new Error("EOF"), { code: "EOF" })
    const enoent = Object.assign(new Error("no such file"), { code: "ENOENT" })

    expect(isBrokenStdioPipeError(epipe)).toBe(true)
    expect(isBrokenStdioPipeError(destroyed)).toBe(true)
    expect(isBrokenStdioPipeError(eof)).toBe(true)
    expect(isBrokenStdioPipeError(enoent)).toBe(false)
    expect(isBrokenStdioPipeError(null)).toBe(false)
    expect(isBrokenStdioPipeError("EPIPE")).toBe(false)
  })

  it("swallows async EPIPE stream errors and suppresses subsequent writes without throwing", () => {
    const stdout = new FakeStdioStream()
    installBrokenStdioPipeGuard([stdout])

    expect(stdout.write("hello")).toBe(true)
    expect(stdout.written).toEqual(["hello"])

    // Simulate OS closing the read end of the Windows NSIS pipe asynchronously.
    const epipe = Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" })
    expect(() => stdout.emit("error", epipe)).not.toThrow()

    // Subsequent writes become silent no-ops and still invoke optional callbacks.
    const cb = vi.fn()
    expect(stdout.write("after-epipe", cb)).toBe(false)
    expect(cb).toHaveBeenCalledWith(null)
    expect(stdout.written).toEqual(["hello"])
  })

  it("catches synchronous EPIPE throws from write() without crashing while rethrowing non-pipe errors", () => {
    const stdout = new FakeStdioStream()
    installBrokenStdioPipeGuard([stdout])

    stdout.throwOnWrite = Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" })
    const cb = vi.fn()
    expect(() => stdout.write("Checking for update\n", cb)).not.toThrow()
    expect(stdout.write("second write")).toBe(false)
    expect(cb).toHaveBeenCalledWith(null)

    const stderr = new FakeStdioStream()
    installBrokenStdioPipeGuard([stderr])
    stderr.throwOnWrite = Object.assign(new Error("unexpected failure"), { code: "EACCES" })
    expect(() => stderr.write("boom")).toThrow("unexpected failure")
  })

  it("is idempotent when called multiple times on the same stream", () => {
    const stdout = new FakeStdioStream()
    installBrokenStdioPipeGuard([stdout])
    installBrokenStdioPipeGuard([stdout])
    expect(stdout.listenerCount("error")).toBe(1)
  })

  it("routes autoUpdater logs to DesktopLogger instead of process.stdout/console", () => {
    const desktopLogger = new DesktopLogger(":memory:")
    const updaterLogger = createAutoUpdaterLogger(desktopLogger)

    updaterLogger.info("Checking for update")
    updaterLogger.warn("Feed temporarily unavailable")
    updaterLogger.error(new Error("checksum mismatch"))
    updaterLogger.debug({ channel: "prod", arch: "x64" })

    const entries = desktopLogger.getRecentEntries()
    expect(entries).toHaveLength(4)
    expect(entries[0]).toMatchObject({
      level: "info",
      scope: "updater",
      message: "Checking for update"
    })
    expect(entries[1]).toMatchObject({
      level: "warn",
      scope: "updater",
      message: "Feed temporarily unavailable"
    })
    expect(entries[2]).toMatchObject({
      level: "error",
      scope: "updater",
      message: "checksum mismatch"
    })
    expect(entries[3]).toMatchObject({
      level: "info",
      scope: "updater",
      message: '{"channel":"prod","arch":"x64"}'
    })
  })

  it("replaces default console autoUpdater.logger during initAutoUpdater", () => {
    vi.useFakeTimers()
    try {
      mockAutoUpdater.logger = console
      initAutoUpdater()
      expect(mockAutoUpdater.logger).not.toBe(console)
      expect(typeof (mockAutoUpdater.logger as { info?: unknown }).info).toBe("function")
      expect(typeof (mockAutoUpdater.logger as { warn?: unknown }).warn).toBe("function")
      expect(typeof (mockAutoUpdater.logger as { error?: unknown }).error).toBe("function")
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})
