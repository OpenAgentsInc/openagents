import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  ALLOWED_OPENAGENTS_ORIGINS_SUMMARY,
  DEFAULT_OPENAGENTS_ORIGIN,
  resetOpenAgentsOriginWarningsForTest,
  resolveOpenAgentsOrigin,
  sanitizeRejectedOriginForWarning
} from "../src/auth/openagentsOrigin.ts"
import { CLI_EFFORT_VALUES, CLI_SUBAGENT_EFFORT_VALUES } from "../src/cli/commands.ts"
import { formatHelp, formatSubcommandHelp, parseCliArgs } from "../src/cliArgs.ts"
import {
  CLI_COMPLETION_FLAGS,
  CLI_COMPLETION_SUBCOMMANDS,
  SUPPORTED_COMPLETION_SHELLS,
  generateShellCompletion
} from "../src/modes/completionCli.ts"
import { runDaemonCliCommand } from "../src/server/client.ts"
import { PSIONIC_CODE_VERSION } from "../src/version.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  resetOpenAgentsOriginWarningsForTest()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("#14989 — Subcommand --help lists actions and relevant flags", () => {
  it("documents models actions and setup/daemon/ps/completion flags and examples", () => {
    const modelsHelp = formatSubcommandHelp(["models"])
    for (const action of ["list", "check", "upgrade", "install", "unload", "delete"]) {
      expect(modelsHelp).toContain(action)
    }

    const setupHelp = formatSubcommandHelp(["setup"])
    expect(setupHelp).toContain("--local")
    expect(setupHelp).toContain("PSIONIC_PLAIN_SETUP=1")

    const daemonStatusHelp = formatSubcommandHelp(["daemon", "status"])
    expect(daemonStatusHelp).toContain("--daemon-dir")
    expect(daemonStatusHelp).toContain("--json")
    expect(daemonStatusHelp).toContain("exits 0")

    const psHelp = formatSubcommandHelp(["ps"])
    expect(psHelp).toContain("--daemon-dir")
    expect(psHelp).toContain("--json")
    expect(psHelp).toContain("exits 0")

    const completionHelp = formatSubcommandHelp(["completion"])
    for (const sh of ["bash", "zsh", "fish", "--output", "--bin"]) {
      expect(completionHelp).toContain(sh)
    }

    // Subcommand parsing remains intact
    expect(parseCliArgs(["models"])).toMatchObject({ mode: "models", modelsSubcommand: undefined })
    expect(parseCliArgs(["models", "check"])).toMatchObject({
      mode: "models",
      modelsSubcommand: "check"
    })
    expect(parseCliArgs(["models", "install", "pq4a"])).toMatchObject({
      mode: "models",
      modelsSubcommand: "install",
      modelsPackId: "pq4a"
    })
    expect(parseCliArgs(["models", "status"])).toMatchObject({
      mode: "models",
      modelsSubcommand: "list"
    })
    expect(parseCliArgs(["models", "rm", "pq4a"])).toMatchObject({
      mode: "models",
      modelsSubcommand: "delete",
      modelsPackId: "pq4a"
    })
  })

  it("documents cloud, login, wallet, and earn actions and flags when those capabilities are enabled", () => {
    const isCloud = typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    const isWallet = typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
    const isEarn = typeof __PSIONIC_FEATURE_EARN__ !== "undefined" && __PSIONIC_FEATURE_EARN__

    if (isCloud) {
      const loginHelp = formatSubcommandHelp(["login"])
      for (const flag of ["--email", "--provider", "--api-key", "--no-browser"]) {
        expect(loginHelp).toContain(flag)
      }

      const cloudHelp = formatSubcommandHelp(["cloud"])
      for (const action of [
        "whoami",
        "status",
        "teams",
        "team",
        "envs",
        "env",
        "hosts",
        "conversations",
        "use",
        "unbind",
        "api",
        "--json"
      ]) {
        expect(cloudHelp).toContain(action)
      }
      expect(parseCliArgs(["cloud", "teams", "--json"])).toMatchObject({
        mode: "cloud",
        cloudArgs: ["teams", "--json"]
      })
    }

    if (isWallet) {
      const walletHelp = formatSubcommandHelp(["wallet"])
      for (const action of [
        "status",
        "create",
        "import",
        "receive",
        "send",
        "history",
        "deposits",
        "policy",
        "--json"
      ]) {
        expect(walletHelp).toContain(action)
      }
    }

    if (isEarn) {
      const earnHelp = formatSubcommandHelp(["earn"])
      for (const action of [
        "status",
        "on",
        "off",
        "scan",
        "import",
        "history",
        "ask",
        "--json"
      ]) {
        expect(earnHelp).toContain(action)
      }
    }
  })
})

describe("#14989 — Shell completion single source of truth with --help", () => {
  it("uses the package version (never hardcoded v0.2) and matches canonical --effort values", () => {
    const help = formatHelp()
    expect(help).toContain(`Reasoning level: ${CLI_EFFORT_VALUES.join(", ")}`)

    const effortFlag = CLI_COMPLETION_FLAGS.find((f) => f.long === "--effort")
    expect(effortFlag?.values).toEqual(CLI_EFFORT_VALUES)
    expect(effortFlag?.values).not.toContain("max")

    const subEffortFlag = CLI_COMPLETION_FLAGS.find((f) => f.long === "--subagent-effort")
    expect(subEffortFlag?.values).toEqual(CLI_SUBAGENT_EFFORT_VALUES)
    expect(subEffortFlag?.values).not.toContain("max")

    const modelsComp = CLI_COMPLETION_SUBCOMMANDS.find((s) => s.name === "models")
    expect(modelsComp?.subcommands?.map((s) => s.name)).toEqual([
      "list",
      "check",
      "upgrade",
      "install",
      "unload",
      "delete"
    ])

    for (const shell of SUPPORTED_COMPLETION_SHELLS) {
      const script = generateShellCompletion(shell)
      expect(script).toContain(`Psionic Code v${PSIONIC_CODE_VERSION} ${shell} shell completions`)
      expect(script).not.toContain("Psionic Code v0.2")
      expect(script).toContain(CLI_EFFORT_VALUES.join(" "))
      expect(script).not.toContain("xhigh max auto")
    }
  })
})

describe("#14989 — Script-friendly idle daemon status & ps exit codes", () => {
  it("exits 0 with clear text and JSON output when no daemon is running for status and ps", async () => {
    const idleDir = makeTempDir("oa-idle-daemon-")
    const capture = async (fn: () => Promise<number>) => {
      let stdout = ""
      let stderr = ""
      const origOut = process.stdout.write.bind(process.stdout)
      const origErr = process.stderr.write.bind(process.stderr)
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        return true
      }) as typeof process.stdout.write
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        return true
      }) as typeof process.stderr.write
      try {
        const code = await fn()
        return { code, stdout, stderr }
      } finally {
        process.stdout.write = origOut
        process.stderr.write = origErr
      }
    }

    const statusText = await capture(() =>
      runDaemonCliCommand({ action: "status", daemonDir: idleDir })
    )
    expect(statusText.code).toBe(0)
    expect(statusText.stderr).toBe("")
    expect(statusText.stdout).toContain("Daemon status: stopped")

    const statusJson = await capture(() =>
      runDaemonCliCommand({ action: "status", daemonDir: idleDir, json: true })
    )
    expect(statusJson.code).toBe(0)
    expect(statusJson.stderr).toBe("")
    expect(JSON.parse(statusJson.stdout)).toMatchObject({
      running: false,
      status: "stopped",
      daemonDir: idleDir
    })

    const psText = await capture(() => runDaemonCliCommand({ action: "ps", daemonDir: idleDir }))
    expect(psText.code).toBe(0)
    expect(psText.stderr).toBe("")
    expect(psText.stdout).toContain("0 managed sessions")

    const psJson = await capture(() =>
      runDaemonCliCommand({ action: "ps", daemonDir: idleDir, json: true })
    )
    expect(psJson.code).toBe(0)
    expect(psJson.stderr).toBe("")
    expect(JSON.parse(psJson.stdout)).toEqual({ running: false, sessions: [] })

    // Mutating commands still fail non-zero when no daemon is running
    const stopIdle = await capture(() =>
      runDaemonCliCommand({ action: "stop", daemonDir: idleDir })
    )
    expect(stopIdle.code).toBe(1)
    expect(stopIdle.stderr).toContain("No running Psionic Code daemon found")
  })
})

describe("#14989 — Visible warning on rejected OPENAGENTS_API_ORIGIN", () => {
  it("warns once on stderr naming sanitized rejected value and allowlist, and stays silent for allowed values", () => {
    const warnings: Array<string> = []
    expect(resolveOpenAgentsOrigin({}, { writeStderr: (c) => warnings.push(c) })).toBe(
      DEFAULT_OPENAGENTS_ORIGIN
    )
    expect(
      resolveOpenAgentsOrigin(
        { OPENAGENTS_API_ORIGIN: "https://openagents.com/" },
        { writeStderr: (c) => warnings.push(c) }
      )
    ).toBe(DEFAULT_OPENAGENTS_ORIGIN)
    expect(
      resolveOpenAgentsOrigin(
        { OPENAGENTS_API_ORIGIN: "https://staging.openagents.com/" },
        { writeStderr: (c) => warnings.push(c) }
      )
    ).toBe("https://staging.openagents.com")
    expect(
      resolveOpenAgentsOrigin(
        { OPENAGENTS_API_ORIGIN: "http://127.0.0.1:5179/" },
        { writeStderr: (c) => warnings.push(c) }
      )
    ).toBe("http://127.0.0.1:5179")
    expect(
      resolveOpenAgentsOrigin(
        { OPENAGENTS_API_ORIGIN: "http://localhost:5179" },
        { writeStderr: (c) => warnings.push(c) }
      )
    ).toBe("http://localhost:5179")
    expect(warnings).toEqual([])

    // Rejected value strips credentials/query and emits visible allowlist warning
    expect(sanitizeRejectedOriginForWarning("https://user:secret@evil.example/api?token=abc")).toBe(
      "https://evil.example/api"
    )
    const fallback = resolveOpenAgentsOrigin(
      { OPENAGENTS_API_ORIGIN: "https://user:secret@evil.example/api?token=abc" },
      { writeStderr: (c) => warnings.push(c) }
    )
    expect(fallback).toBe(DEFAULT_OPENAGENTS_ORIGIN)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("OPENAGENTS_API_ORIGIN")
    expect(warnings[0]).toContain("https://evil.example/api")
    expect(warnings[0]).not.toContain("secret")
    expect(warnings[0]).not.toContain("token=abc")
    expect(warnings[0]).toContain(ALLOWED_OPENAGENTS_ORIGINS_SUMMARY)

    // Default stderr path deduplicates repeated warnings per process
    let stderrCount = 0
    const origErr = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      if (String(chunk).includes("OPENAGENTS_API_ORIGIN")) stderrCount += 1
      return true
    }) as typeof process.stderr.write
    try {
      expect(resolveOpenAgentsOrigin({ OPENAGENTS_API_ORIGIN: "https://bad.example" })).toBe(
        DEFAULT_OPENAGENTS_ORIGIN
      )
      expect(resolveOpenAgentsOrigin({ OPENAGENTS_API_ORIGIN: "https://bad.example" })).toBe(
        DEFAULT_OPENAGENTS_ORIGIN
      )
      expect(stderrCount).toBe(1)
    } finally {
      process.stderr.write = origErr
    }
  })
})
