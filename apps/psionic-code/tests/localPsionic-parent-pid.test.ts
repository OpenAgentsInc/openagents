import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { makeMemoryAcpTransportPair } from "@openagentsinc/effect-acp"
import {
  acquireLocalPsionicParentBinding,
  buildLocalPsionicLaunchPlans,
  ensureLocalPsionicServer,
  isLocalPsionicParentBindingActive,
  stopManagedPsionicServers,
  type InstalledLocalPsionicModel,
  type PsionicServerInfo
} from "../src/chat/localPsionic.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as net.AddressInfo
      const port = addr.port
      srv.close(() => resolve(port))
    })
  })
}

afterEach(() => {
  stopManagedPsionicServers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const modernServerInfo: PsionicServerInfo = {
  capabilities: {
    strict_tools: true,
    vision: true
  },
  capacities: {
    max_slots: 1,
    max_ctx: 262_144
  }
}

describe("AC-04 (#14852): localPsionic --parent-pid wiring across standalone TUI, ACP, and daemon", () => {
  it("keeps standalone TUI launch plans detached (no --parent-pid) by default and appends --parent-pid only when bindToParentProcess is enabled and supported", () => {
    const pq4aSpec: InstalledLocalPsionicModel = {
      id: "local/pq4a",
      kind: "pq4a",
      label: "PQ4A Local",
      binaryPath: "/opt/psionic/psionic-qwen4-serve",
      kernelsPath: "/opt/psionic/qwen4-kernels.metal",
      modelPath: "/models/qwen4.gguf",
      mmprojPath: undefined,
      mtpPath: undefined,
      dflashDir: "/models/dflash2",
      loraPath: undefined,
      loraInstalled: false,
      port: 8093
    }

    const modernHelp =
      "Usage: psionic-qwen4-serve --model <gguf> --dflash2 <dir> --max-slots <n> --auto-prefix-cache --parent-pid <pid>"
    const legacyV045Help =
      "Usage: psionic-qwen4-serve --model <gguf> --dflash2 <dir> --max-slots <n> --auto-prefix-cache"

    // 1. Default standalone TUI mode (bindToParentProcess omitted/false) -> no --parent-pid
    const tuiPlans = buildLocalPsionicLaunchPlans(
      pq4aSpec,
      undefined,
      modernHelp,
      modernServerInfo
    )
    for (const plan of tuiPlans) {
      expect(plan.args).not.toContain("--parent-pid")
    }

    // 2. bindToParentProcess: true with modern --help -> appends --parent-pid <pid> to every plan
    const boundPlans = buildLocalPsionicLaunchPlans(
      pq4aSpec,
      undefined,
      modernHelp,
      modernServerInfo,
      { bindToParentProcess: true, parentPid: 77889 }
    )
    expect(boundPlans.length).toBeGreaterThan(0)
    for (const plan of boundPlans) {
      const idx = plan.args.indexOf("--parent-pid")
      expect(idx).toBeGreaterThanOrEqual(0)
      expect(plan.args[idx + 1]).toBe("77889")
    }

    // 3. bindToParentProcess: true with pre-AC-04 v0.4.5 sidecar (modernServerInfo present, but --help lacks --parent-pid) -> omits --parent-pid!
    const v045Plans = buildLocalPsionicLaunchPlans(
      pq4aSpec,
      undefined,
      legacyV045Help,
      modernServerInfo,
      { bindToParentProcess: true, parentPid: 77889 }
    )
    for (const plan of v045Plans) {
      expect(plan.args).not.toContain("--parent-pid")
    }

    // 4. NemoChonk sidecar also honors bindToParentProcess
    const nemoSpec: InstalledLocalPsionicModel = {
      ...pq4aSpec,
      id: "local/mistral-5-nano",
      kind: "nemochonk",
      binaryPath: "/opt/psionic/psionic-nemochonk-serve",
      port: 8095
    }
    const nemoBound = buildLocalPsionicLaunchPlans(
      nemoSpec,
      undefined,
      "Usage: psionic-nemochonk-serve --model <gguf> --model-id <id> --parent-pid <pid>",
      undefined,
      { bindToParentProcess: true, parentPid: 55443 }
    )
    expect(nemoBound[0]?.args.slice(-2)).toEqual(["--parent-pid", "55443"])
  })

  it("spawns ensureLocalPsionicServer without --parent-pid by default, passes --parent-pid when bound & supported, and safely skips --parent-pid on pre-AC-04 binaries", async () => {
    if (process.platform === "win32") return

    const tmp = makeTempDir("psi-parent-pid-spawn-")
    const argsFile = path.join(tmp, "spawned-args.json")
    const fakeBin = path.join(tmp, "psionic-qwen4-serve")
    fs.writeFileSync(
      fakeBin,
      [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        'const http = require("node:http");',
        "const args = process.argv.slice(2);",
        `fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args), "utf8");`,
        'const port = Number(args[args.indexOf("--port") + 1]);',
        "const srv = http.createServer((req, res) => {",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ status: "ok" }));',
        "    return;",
        "  }",
        '  if (req.url === "/server_info") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ capabilities: { strict_tools: true, vision: true }, capacities: { max_slots: 1, max_ctx: 262144 } }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'srv.listen(port, "127.0.0.1");',
        'process.on("SIGTERM", () => srv.close(() => process.exit(0)));'
      ].join("\n"),
      { mode: 0o755 }
    )

    // 1. Default standalone TUI spawn -> no --parent-pid
    const port1 = await getFreePort()
    const spec1: InstalledLocalPsionicModel = {
      id: "local/pq4a",
      kind: "pq4a",
      label: "PQ4A Local",
      binaryPath: fakeBin,
      kernelsPath: undefined,
      modelPath: path.join(tmp, "m.gguf"),
      mmprojPath: undefined,
      mtpPath: undefined,
      dflashDir: undefined,
      loraPath: undefined,
      loraInstalled: false,
      port: port1
    }
    await ensureLocalPsionicServer(spec1, {
      homeDir: tmp,
      probeBinaryHelp: async () =>
        "Usage: psionic-qwen4-serve --model <gguf> --auto-prefix-cache --parent-pid <pid>"
    })
    const args1 = JSON.parse(fs.readFileSync(argsFile, "utf8")) as Array<string>
    expect(args1).not.toContain("--parent-pid")
    stopManagedPsionicServers()

    // 2. Bound spawn on same binary (even with /server_info now cached from step 1!) -> probes --help:
    //    2a. Pre-AC-04 binary help -> omits --parent-pid
    const port2 = await getFreePort()
    let helpProbedForCachedModern = 0
    await ensureLocalPsionicServer(
      { ...spec1, port: port2 },
      {
        homeDir: tmp,
        bindToParentProcess: true,
        parentPid: 91919,
        probeBinaryHelp: async () => {
          helpProbedForCachedModern += 1
          return "Usage: psionic-qwen4-serve --model <gguf> --auto-prefix-cache"
        }
      }
    )
    expect(helpProbedForCachedModern).toBe(1)
    const args2 = JSON.parse(fs.readFileSync(argsFile, "utf8")) as Array<string>
    expect(args2).not.toContain("--parent-pid")
    stopManagedPsionicServers()

    //    2b. AC-04 binary help -> passes --parent-pid 91919
    const port3 = await getFreePort()
    await ensureLocalPsionicServer(
      { ...spec1, port: port3 },
      {
        homeDir: tmp,
        bindToParentProcess: true,
        parentPid: 91919,
        probeBinaryHelp: async () =>
          "Usage: psionic-qwen4-serve --model <gguf> --auto-prefix-cache --parent-pid <pid>"
      }
    )
    const args3 = JSON.parse(fs.readFileSync(argsFile, "utf8")) as Array<string>
    expect(args3.slice(-2)).toEqual(["--parent-pid", "91919"])
    stopManagedPsionicServers()
  })

  it("activates process-level parent binding in createPsionicAcpServer and PsionicDaemonServer and releases cleanly on close/stop", async () => {
    expect(isLocalPsionicParentBindingActive()).toBe(false)

    const releaseManual = acquireLocalPsionicParentBinding()
    expect(isLocalPsionicParentBindingActive()).toBe(true)
    releaseManual()
    releaseManual() // idempotent
    expect(isLocalPsionicParentBindingActive()).toBe(false)

    // 1. PsionicDaemonServer enables parent binding while running and releases on stop()
    const daemonDir = makeTempDir("psi-daemon-parent-bind-")
    const daemon = new PsionicDaemonServer({ daemonDir, port: 0 })
    await daemon.start()
    try {
      expect(isLocalPsionicParentBindingActive()).toBe(true)
    } finally {
      await daemon.stop()
    }
    expect(isLocalPsionicParentBindingActive()).toBe(false)

    // 2. Standalone createPsionicAcpServer enables parent binding inside its Effect Scope and releases on scope exit
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const acpServer = yield* createPsionicAcpServer(pair.server, {
            standalone: true,
            cwd: makeTempDir("psi-acp-parent-bind-")
          })
          expect(isLocalPsionicParentBindingActive()).toBe(true)
          yield* acpServer.close
          expect(isLocalPsionicParentBindingActive()).toBe(false)
        })
      )
    )
    expect(isLocalPsionicParentBindingActive()).toBe(false)
  })
})
