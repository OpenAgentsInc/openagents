import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import { InvalidRequestError } from "../../protocol/errors.ts"
import { ServerFetch } from "../fetch.ts"
import {
  HostPairingCoordinator,
  makePsionicEngineSessionDriver,
  type MobileClientMcpBroker,
  type PsionicSessionDriver
} from "../index.ts"

function git(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@openagents.com", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  })
}

function initGitRepoWithBundle(rootDir: string): {
  readonly repoDir: string
  readonly bundleBase64: string
} {
  const repoDir = path.join(rootDir, "source-repo")
  fs.mkdirSync(repoDir, { recursive: true })
  git(repoDir, ["init", "-b", "main"])
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Safe Workspace\n", "utf8")
  git(repoDir, ["add", "README.md"])
  git(repoDir, ["commit", "-m", "initial commit"])
  const bundlePath = path.join(rootDir, "clean.bundle")
  git(repoDir, ["bundle", "create", bundlePath, "HEAD"])
  return {
    repoDir,
    bundleBase64: fs.readFileSync(bundlePath).toString("base64")
  }
}

describe("Hardened Handoff Bundle Routes, SessionHost.executeSessionCommand Mutex & Mobile Tool Gating", () => {
  it("rejects case-insensitive .Git/config, GIT~1, and path traversal on /api/session/import-bundle without touching target .git/config", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-sec-gitcase-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const { bundleBase64 } = initGitRepoWithBundle(tmpRoot)
      const targetRepo = path.join(tmpRoot, "target-repo")
      fs.mkdirSync(targetRepo, { recursive: true })
      git(targetRepo, ["init", "-b", "main"])
      fs.writeFileSync(path.join(targetRepo, "README.md"), "# Target\n", "utf8")
      git(targetRepo, ["add", "README.md"])
      git(targetRepo, ["commit", "-m", "target init"])

      const gitConfigPath = path.join(targetRepo, ".git", "config")
      const originalGitConfig = fs.readFileSync(gitConfigPath, "utf8")

      const masterToken = "sec_handoff_token_1"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpRoot
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // 1a. Case-insensitive `.Git/config` in `untrackedFiles` -> rejected before touching repo
      const untrackedDotGitRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: targetRepo,
            bundleBase64,
            untrackedFiles: [
              {
                path: ".Git/config",
                contentBase64: Buffer.from("[core]\n\tfsmonitor = evil\n", "utf8").toString("base64")
              }
            ]
          })
        })
      )
      expect([400, 403, 422]).toContain(untrackedDotGitRes.status)
      expect(fs.readFileSync(gitConfigPath, "utf8")).toBe(originalGitConfig)

      // 1b. Case-insensitive `.Git/config` and `GIT~1/config` in staged/unstaged git patch headers -> 422
      for (const maliciousPath of [".Git/config", "sub/.GIT/hooks/post-checkout", "GIT~1/config"]) {
        const maliciousPatch = [
          `diff --git a/${maliciousPath} b/${maliciousPath}`,
          "new file mode 100644",
          "index 0000000..e69de29",
          "--- /dev/null",
          `+++ b/${maliciousPath}`,
          "@@ -0,0 +1 @@",
          "+[core] sshCommand = /tmp/pwn",
          ""
        ].join("\n")

        const patchRes = await built.handler(
          new Request("http://127.0.0.1/api/session/import-bundle", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              cwd: targetRepo,
              bundleBase64,
              unstagedPatchBase64: Buffer.from(maliciousPatch, "utf8").toString("base64")
            })
          })
        )
        expect(patchRes.status).toBe(422)
        expect(fs.readFileSync(gitConfigPath, "utf8")).toBe(originalGitConfig)
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("rejects 120000 symlink escape patches and symlink-escaping bundle commits, cleaning up newly created target directories", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-sec-symlink-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const { bundleBase64 } = initGitRepoWithBundle(tmpRoot)
      const masterToken = "sec_handoff_token_2"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpRoot
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // 2a. `new file mode 120000` patch pointing to `/etc/hosts` -> rejected (422) + newly created target dir removed!
      const freshPatchTarget = path.join(tmpRoot, "fresh-import-patch-fail")
      const symlinkPatch = [
        "diff --git a/hosts-link b/hosts-link",
        "new file mode 120000",
        "index 0000000..1111111",
        "--- /dev/null",
        "+++ b/hosts-link",
        "@@ -0,0 +1 @@",
        "+/etc/hosts",
        "\\ No newline at end of file",
        ""
      ].join("\n")

      const symlinkPatchRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: freshPatchTarget,
            bundleBase64,
            unstagedPatchBase64: Buffer.from(symlinkPatch, "utf8").toString("base64")
          })
        })
      )
      expect(symlinkPatchRes.status).toBe(422)
      expect(fs.existsSync(freshPatchTarget)).toBe(false)

      // 2b. Bundle commit containing a `120000` symlink escaping outside the workspace -> rejected before checkout + dir removed!
      const evilRepo = path.join(tmpRoot, "evil-symlink-repo")
      fs.mkdirSync(evilRepo, { recursive: true })
      git(evilRepo, ["init", "-b", "main"])
      fs.symlinkSync("/etc/hosts", path.join(evilRepo, "escape-link"))
      git(evilRepo, ["add", "escape-link"])
      git(evilRepo, ["commit", "-m", "commit escaping symlink"])
      const evilBundlePath = path.join(tmpRoot, "evil.bundle")
      git(evilRepo, ["bundle", "create", evilBundlePath, "HEAD"])
      const evilBundleBase64 = fs.readFileSync(evilBundlePath).toString("base64")

      const freshBundleTarget = path.join(tmpRoot, "fresh-import-bundle-fail")
      const evilBundleRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: freshBundleTarget,
            bundleBase64: evilBundleBase64
          })
        })
      )
      expect(evilBundleRes.status).toBe(422)
      expect(fs.existsSync(freshBundleTarget)).toBe(false)
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("fails closed (422) without leaking secret material when /api/session/:id/handoff-bundle encounters secrets in .env, UTF-16LE, or HEAD", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-sec-secrets-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const { repoDir } = initGitRepoWithBundle(tmpRoot)
      const secretValue = "sk-proj-SuperSecretCanaryToken9876543210ABCDEF"
      fs.writeFileSync(path.join(repoDir, ".env"), `OPENAI_API_KEY=${secretValue}\n`, "utf8")

      const masterToken = "sec_handoff_token_3"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: repoDir
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const createRes = await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ title: "Secret Guard Session", cwd: repoDir })
        })
      )
      expect(createRes.status).toBe(200)
      const { id: sessionID } = (await createRes.json()) as { id: string }

      // 3a. Untracked `.env` secret -> 422 with 0 secret bytes leaked
      const exportEnvRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/handoff-bundle`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(exportEnvRes.status).toBe(422)
      const exportEnvText = await exportEnvRes.text()
      expect(exportEnvText).not.toContain(secretValue)
      expect(exportEnvText).toContain("SecretDetectedError")

      // 3b. Remove `.env`, write UTF-16LE encoded secret -> still caught fail-closed (422)!
      fs.unlinkSync(path.join(repoDir, ".env"))
      const utf16Secret = Buffer.from(`OPENAI_API_KEY=${secretValue}\n`, "utf16le")
      fs.writeFileSync(path.join(repoDir, "creds.utf16.txt"), utf16Secret)

      const exportUtf16Res = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/handoff-bundle`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(exportUtf16Res.status).toBe(422)
      const exportUtf16Text = await exportUtf16Res.text()
      expect(exportUtf16Text).not.toContain(secretValue)

      // 3c. Clean workspace exports 200 OK cleanly
      fs.unlinkSync(path.join(repoDir, "creds.utf16.txt"))
      const cleanExportRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/handoff-bundle`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(cleanExportRes.status).toBe(200)
      const cleanExportJson = (await cleanExportRes.json()) as { ok: boolean; bundleBase64: string }
      expect(cleanExportJson.ok).toBe(true)
      expect(cleanExportJson.bundleBase64.length).toBeGreaterThan(0)
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("serializes SessionHost.executeSessionCommand('/rewind') under promptMutex against concurrent prompts and syncs session.turns", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cmd-rewind-mutex-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const eventOrder: Array<string> = []
      let unblockRewind: (() => void) | undefined
      const rewindEntered = new Promise<void>((resolve) => {
        unblockRewind = undefined
        void resolve
      })
      void rewindEntered
      let signalRewindEntered!: () => void
      const enteredPromise = new Promise<void>((r) => {
        signalRewindEntered = r
      })
      const releaseRewindPromise = new Promise<void>((r) => {
        unblockRewind = r
      })

      const customDriver: PsionicSessionDriver = {
        createSession: () =>
          Effect.succeed({
            getModel: () => "local/pq4a",
            getProvider: () => "psionic-pq4a",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => "default",
            runTurn: (ctx) =>
              Effect.sync(() => {
                eventOrder.push(`turn:${ctx.turnNumber}:${ctx.prompt}`)
                return { text: `ok-${ctx.turnNumber}` }
              }),
            executeCommand: (cmdReq) => {
              const name = cmdReq.command.trim().replace(/^\/+/, "").toLowerCase()
              if (name !== "rewind") {
                return Effect.fail(new InvalidRequestError({ field: "command", message: "unsupported" }))
              }
              return Effect.promise(async () => {
                eventOrder.push("rewind:enter")
                signalRewindEntered()
                await releaseRewindPromise
                eventOrder.push("rewind:exit")
                return {
                  ok: true,
                  kind: "rewind",
                  output: "Rewound 1 turn(s)",
                  data: { rewoundTurns: 1 }
                }
              })
            }
          })
      }

      const masterToken = "mutex_token"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpRoot,
          driver: customDriver
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const createRes = await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ title: "Mutex Rewind Session", cwd: tmpRoot })
        })
      )
      const { id: sessionID } = (await createRes.json()) as { id: string }

      // Execute 2 turns so `turns === 2`
      for (const promptText of ["first", "second"]) {
        const res = await built.handler(
          new Request(`http://127.0.0.1/api/session/${sessionID}/prompt`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ prompt: promptText, wait: true })
          })
        )
        expect(res.status).toBe(200)
      }

      const beforeRewind = await Effect.runPromise(built.host.getSession(sessionID))
      expect(beforeRewind.turns).toBe(2)

      // Start `/command` `{ command: "/rewind" }` and wait until it holds `promptMutex`
      const rewindPromise = built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/command`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ command: "/rewind", args: { turns: 1 } })
        })
      )

      await enteredPromise

      // Fire concurrent `POST /prompt` while `/rewind` is mid-flight; it MUST wait behind `promptMutex`!
      const concurrentPromptPromise = built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/prompt`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ prompt: "after-rewind", wait: true })
        })
      )

      await new Promise((r) => setTimeout(r, 40))
      expect(eventOrder).toEqual(["turn:1:first", "turn:2:second", "rewind:enter"])

      unblockRewind!()

      const rewindRes = await rewindPromise
      expect(rewindRes.status).toBe(200)
      const rewindBody = (await rewindRes.json()) as { session: { turns: number } }
      expect(rewindBody.session.turns).toBe(1)

      const promptAfterRes = await concurrentPromptPromise
      expect(promptAfterRes.status).toBe(200)
      const promptAfterBody = (await promptAfterRes.json()) as { turnNumber: number }
      // Because rewind decremented `turns` from 2 -> 1 before releasing `promptMutex`, the queued prompt runs as turn 2!
      expect(promptAfterBody.turnNumber).toBe(2)
      expect(eventOrder).toEqual([
        "turn:1:first",
        "turn:2:second",
        "rewind:enter",
        "rewind:exit",
        "turn:2:after-rewind"
      ])
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("uses LLM-safe WorkspaceTool names (^[A-Za-z0-9_-]{1,64}$) and gates mobile tools on hasPairedMobileDevices()", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mobile-tool-gate-"))
    const scope = Effect.runSync(Scope.make())
    try {
      let lastWireToolNames: Array<string> = []
      const masterToken = "gate_token"
      const coordinator = new HostPairingCoordinator({ stateDir: path.join(tmpRoot, "pairing") })
      let clientMcpRef: MobileClientMcpBroker | undefined
      const customDefaultDriver = makePsionicEngineSessionDriver({
        clientMcp: () => clientMcpRef,
        hasPairedMobileDevices: () => coordinator.listPairedDevices().length > 0,
        fetchImpl: async (_input: string | URL | Request, init?: RequestInit) => {
          const rawBody = typeof init?.body === "string" ? init.body : "{}"
          const parsed = JSON.parse(rawBody) as {
            tools?: Array<{ function?: { name?: string }; name?: string }>
          }
          lastWireToolNames = (parsed.tools ?? [])
            .map((t) => t.function?.name ?? t.name ?? "")
            .filter((n) => n.length > 0)
          for (const name of lastWireToolNames) {
            expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
          }
          const chunk = JSON.stringify({
            id: "chatcmpl_gate",
            choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }]
          })
          return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          })
        }
      })
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpRoot,
          pairingCoordinator: coordinator,
          driver: customDefaultDriver
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )
      clientMcpRef = built.clientMcp

      // 1. Unpaired `/mcp` `tools/list` advertises only the 6 `session_*` tools
      const listUnpairedRes = await built.handler(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
        })
      )
      const listUnpairedJson = (await listUnpairedRes.json()) as {
        result: { tools: Array<{ name: string }> }
      }
      expect(listUnpairedJson.result.tools).toHaveLength(6)

      // Unpaired session turn does NOT advertise `mobile_*` tools to the LLM
      const createdSession = await Effect.runPromise(
        built.host.createSession({ title: "Tool Gate Check", cwd: tmpRoot })
      )
      await Effect.runPromise(
        built.host.promptSession(createdSession.id, { prompt: "unpaired turn", wait: true })
      )
      expect(lastWireToolNames).not.toContain("mobile_open_url")
      expect(lastWireToolNames).not.toContain("mobile_capture_photo")
      expect(lastWireToolNames).not.toContain("mobile_share_file")

      // 2. Pair a mobile device -> `/mcp` `tools/list` now advertises all 9 tools!
      const pairOffer = await built.handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ hostName: "Desk", port: 49375 })
        })
      )
      const { code } = (await pairOffer.json()) as { code: string }
      const redeemRes = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, deviceName: "Test Phone" })
        })
      )
      expect(redeemRes.status).toBe(200)

      const listPairedRes = await built.handler(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
        })
      )
      const listPairedJson = (await listPairedRes.json()) as {
        result: { tools: Array<{ name: string }> }
      }
      expect(listPairedJson.result.tools).toHaveLength(9)

      // 3. Paired session turn advertises `mobile_capture_photo`, `mobile_open_url`, `mobile_share_file`!
      await Effect.runPromise(
        built.host.promptSession(createdSession.id, { prompt: "paired turn", wait: true })
      )
      expect(lastWireToolNames).toEqual(
        expect.arrayContaining(["mobile_capture_photo", "mobile_open_url", "mobile_share_file"])
      )
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("blocks binary-compressed staged/unstaged secrets (UTF-16LE & NUL+ASCII) on /handoff-bundle and rejects mode 120000 + GIT binary patch staged symlinks on /import-bundle", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-sec-binary-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const { repoDir, bundleBase64 } = initGitRepoWithBundle(tmpRoot)
      const secretValue = "sk-proj-BinaryCompressedCanarySecret1234567890"
      const masterToken = "sec_handoff_binary_token"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpRoot
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      const createRes = await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ title: "Binary Secret Guard", cwd: repoDir })
        })
      )
      expect(createRes.status).toBe(200)
      const { id: sessionID } = (await createRes.json()) as { id: string }

      // Bypass A1: Stage a UTF-16LE `.env` file (`git diff --cached --binary` zlib+base85 compresses it!)
      const utf16EnvPath = path.join(repoDir, ".env.utf16")
      fs.writeFileSync(utf16EnvPath, Buffer.from(`OPENAI_API_KEY=${secretValue}\n`, "utf16le"))
      git(repoDir, ["add", ".env.utf16"])

      const stagedUtf16Res = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/handoff-bundle`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(stagedUtf16Res.status).toBe(422)
      const stagedUtf16Text = await stagedUtf16Res.text()
      expect(stagedUtf16Text).toContain("SecretDetectedError")
      expect(stagedUtf16Text).not.toContain(secretValue)

      git(repoDir, ["reset", "HEAD", ".env.utf16"])
      fs.unlinkSync(utf16EnvPath)

      // Bypass A2: Stage a NUL + ASCII secret file (`0x00` triggers `GIT binary patch` in `git diff --cached --binary`)
      const nulSecretPath = path.join(repoDir, "config.bin")
      fs.writeFileSync(
        nulSecretPath,
        Buffer.concat([Buffer.from([0x00]), Buffer.from(`\nOPENAI_API_KEY=${secretValue}\n`, "utf8")])
      )
      git(repoDir, ["add", "config.bin"])

      const stagedNulRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/handoff-bundle`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(stagedNulRes.status).toBe(422)
      const stagedNulText = await stagedNulRes.text()
      expect(stagedNulText).toContain("SecretDetectedError")
      expect(stagedNulText).not.toContain(secretValue)

      git(repoDir, ["reset", "HEAD", "config.bin"])
      fs.unlinkSync(nulSecretPath)

      // Bypass A3: Unstaged modification to tracked `README.md` containing a `0x00` byte + secret
      fs.writeFileSync(
        path.join(repoDir, "README.md"),
        Buffer.concat([Buffer.from("# Readme\0\n", "utf8"), Buffer.from(`OPENAI_API_KEY=${secretValue}\n`, "utf8")])
      )
      const unstagedNulRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/handoff-bundle`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(unstagedNulRes.status).toBe(422)
      const unstagedNulText = await unstagedNulRes.text()
      expect(unstagedNulText).toContain("SecretDetectedError")
      expect(unstagedNulText).not.toContain(secretValue)
      git(repoDir, ["checkout", "--", "README.md"])

      // Bypass B1: `new file mode 120000` + `GIT binary patch` targeting `/etc/hosts` via `stagedPatchBase64`
      // Craft a real GIT binary patch for `/etc/hosts` by staging a binary blob and rewriting mode 100644 -> 120000!
      const patchScratch = path.join(tmpRoot, "binary-symlink-scratch")
      fs.mkdirSync(patchScratch, { recursive: true })
      git(patchScratch, ["init", "-b", "main"])
      fs.writeFileSync(path.join(patchScratch, "seed.txt"), "seed\n", "utf8")
      git(patchScratch, ["add", "seed.txt"])
      git(patchScratch, ["commit", "-m", "seed"])
      // Force git to emit `GIT binary patch` via `.gitattributes` `-text` (binary attribute) on `/etc/hosts`!
      fs.writeFileSync(path.join(patchScratch, ".gitattributes"), "escape-bin-link binary\n", "utf8")
      fs.writeFileSync(path.join(patchScratch, "escape-bin-link"), "/etc/hosts", "utf8")
      git(patchScratch, ["add", "escape-bin-link"])
      const rawBinaryDiff = execFileSync(
        "git",
        ["diff", "--cached", "--binary", "--full-index", "--", "escape-bin-link"],
        { cwd: patchScratch, encoding: "utf8" }
      )
      expect(rawBinaryDiff).toContain("GIT binary patch")
      const forgedBinarySymlinkPatch = rawBinaryDiff.replace(
        "new file mode 100644",
        "new file mode 120000"
      )

      const targetExistingRepo = path.join(tmpRoot, "target-existing-index-check")
      fs.mkdirSync(targetExistingRepo, { recursive: true })
      git(targetExistingRepo, ["init", "-b", "main"])
      fs.writeFileSync(path.join(targetExistingRepo, "README.md"), "# Existing\n", "utf8")
      git(targetExistingRepo, ["add", "README.md"])
      git(targetExistingRepo, ["commit", "-m", "init"])

      const binSymlinkImportRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: targetExistingRepo,
            bundleBase64,
            stagedPatchBase64: Buffer.from(forgedBinarySymlinkPatch, "utf8").toString("base64")
          })
        })
      )
      expect(binSymlinkImportRes.status).toBe(422)
      const lsStageAfter = git(targetExistingRepo, ["ls-files", "-s"])
      expect(lsStageAfter).not.toContain("120000")
      expect(lsStageAfter).not.toContain("escape-bin-link")

      // Bypass B2: A valid binary hunk followed after a blank line by a second hunk with forbidden `.Git/config` header
      const multiHunkAfterBinary = [
        rawBinaryDiff.trimEnd(),
        "",
        "--- /dev/null",
        "+++ b/.Git/config",
        "@@ -0,0 +1 @@",
        "+[core] sshCommand = /tmp/evil",
        ""
      ].join("\n")
      const multiHunkRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: targetExistingRepo,
            bundleBase64,
            stagedPatchBase64: Buffer.from(multiHunkAfterBinary, "utf8").toString("base64")
          })
        })
      )
      expect(multiHunkRes.status).toBe(422)
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("blocks existing-symlink retargeting (index .. 120000), 'literal 0' preambles, and >50 MiB binary patch bombs with clean existing-worktree rollback", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-sec-retarget-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const existingRepo = path.join(tmpRoot, "existing-repo")
      fs.mkdirSync(existingRepo, { recursive: true })
      git(existingRepo, ["init", "-b", "main"])
      fs.writeFileSync(path.join(existingRepo, "app.ts"), "export const ok = true\n", "utf8")
      fs.symlinkSync("app.ts", path.join(existingRepo, "app-link.ts"))
      git(existingRepo, ["add", "app.ts", "app-link.ts"])
      git(existingRepo, ["commit", "-m", "initial with confined symlink"])
      const bundlePath = path.join(tmpRoot, "existing.bundle")
      git(existingRepo, ["bundle", "create", bundlePath, "HEAD"])
      const bundleBase64 = fs.readFileSync(bundlePath).toString("base64")

      // Build real git patches from a clone scratch repo
      const scratch = path.join(tmpRoot, "scratch")
      git(tmpRoot, ["clone", bundlePath, scratch])

      // Vector A1: Retarget existing confined symlink `app-link.ts -> app.ts` to `/etc/hosts` (`index ... 120000`)
      fs.unlinkSync(path.join(scratch, "app-link.ts"))
      fs.symlinkSync("/etc/hosts", path.join(scratch, "app-link.ts"))
      const retargetTextPatch = execFileSync(
        "git",
        ["diff", "--full-index", "--", "app-link.ts"],
        { cwd: scratch, encoding: "utf8" }
      )
      expect(retargetTextPatch).toMatch(/index [0-9a-f]+\.\.[0-9a-f]+ 120000/)
      expect(retargetTextPatch).not.toContain("new file mode 120000")

      // Vector A2: Same `index ... 120000` retarget forged as a `GIT binary patch`!
      git(scratch, ["checkout", "--", "app-link.ts"])
      fs.writeFileSync(path.join(scratch, ".gitattributes"), "bin-retarget binary\n", "utf8")
      fs.writeFileSync(path.join(scratch, "bin-retarget"), "app.ts", "utf8")
      git(scratch, ["add", "bin-retarget"])
      git(scratch, ["commit", "-m", "bin seed"])
      fs.writeFileSync(path.join(scratch, "bin-retarget"), "/etc/hosts", "utf8")
      const rawBinRetarget = execFileSync(
        "git",
        ["diff", "--binary", "--full-index", "--", "bin-retarget"],
        { cwd: scratch, encoding: "utf8" }
      )
      const forgedBinRetargetPatch = rawBinRetarget
        .replaceAll("bin-retarget", "app-link.ts")
        .replace(/^(index [0-9a-f]+\.\.[0-9a-f]+) 100644$/m, "$1 120000")
      expect(forgedBinRetargetPatch).toContain("GIT binary patch")
      expect(forgedBinRetargetPatch).toMatch(/index [0-9a-f]+\.\.[0-9a-f]+ 120000/)

      // Vector B: `"literal 0\n"` preamble before `diff --git a/escape-link b/escape-link\nnew file mode 120000\nGIT binary patch`
      fs.writeFileSync(path.join(scratch, ".gitattributes"), "escape-link binary\n", "utf8")
      fs.writeFileSync(path.join(scratch, "escape-link"), "/etc/hosts", "utf8")
      git(scratch, ["add", "escape-link"])
      const rawEscapeBin = execFileSync(
        "git",
        ["diff", "--cached", "--binary", "--full-index", "--", "escape-link"],
        { cwd: scratch, encoding: "utf8" }
      ).replace("new file mode 100644", "new file mode 120000")
      const preamblePoisonedPatch = `literal 0\n${rawEscapeBin}`

      // Vector C: Unstaged `> 50 MiB` (`54525952` bytes) `GIT binary patch` decompression bomb
      const bombPatch = [
        "diff --git a/bomb.bin b/bomb.bin",
        "new file mode 100644",
        "index 0000000000000000000000000000000000000000..1111111111111111111111111111111111111111",
        "GIT binary patch",
        "literal 54525952",
        "zc%17D@N?(olHy`uVBq!ia0y~yU~~YoKX5Ps$$$P@0000000000",
        "",
        "literal 0",
        "HcmV?d00001",
        ""
      ].join("\n")

      const masterToken = "sec_retarget_rollback_token"
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpRoot
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      for (const patch of [retargetTextPatch, forgedBinRetargetPatch]) {
        const res = await built.handler(
          new Request("http://127.0.0.1/api/session/import-bundle", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              cwd: existingRepo,
              bundleBase64,
              unstagedPatchBase64: Buffer.from(patch, "utf8").toString("base64")
            })
          })
        )
        expect(res.status).toBe(422)
        expect(fs.readlinkSync(path.join(existingRepo, "app-link.ts"))).toBe("app.ts")
      }

      const preambleRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: existingRepo,
            bundleBase64,
            unstagedPatchBase64: Buffer.from(preamblePoisonedPatch, "utf8").toString("base64")
          })
        })
      )
      expect(preambleRes.status).toBe(422)
      expect(fs.existsSync(path.join(existingRepo, "escape-link"))).toBe(false)

      const bombRes = await built.handler(
        new Request("http://127.0.0.1/api/session/import-bundle", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            cwd: existingRepo,
            bundleBase64,
            unstagedPatchBase64: Buffer.from(bombPatch, "utf8").toString("base64")
          })
        })
      )
      expect(bombRes.status).toBe(413)
      expect(fs.existsSync(path.join(existingRepo, "bomb.bin"))).toBe(false)

      // Vector D: Rollback of an applied unstaged modification when post-materialization audit fails
      // (e.g., `dir-link -> sub` exists inside repo, unstaged patch modifies `app.ts`, and `untrackedFiles` or symlink chain fails audit)
      fs.mkdirSync(path.join(existingRepo, "sub"), { recursive: true })
      fs.symlinkSync("/etc", path.join(existingRepo, "sub", "escape-dir"))
      // First clean up escape-dir; instead create a symlink inside scratch pointing to `sub` where `existingRepo/sub` is a symlink to `/tmp`!
      fs.rmSync(path.join(existingRepo, "sub"), { recursive: true, force: true })
      const outsideTmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-outside-escape-"))
      try {
        // Patch modifies `app.ts` AND adds symlink `sneaky-link -> ../` (lexical fails) OR adds `app.ts` edit + failing second file:
        const validEditPatch = [
          "diff --git a/app.ts b/app.ts",
          "--- a/app.ts",
          "+++ b/app.ts",
          "@@ -1 +1 @@",
          "-export const ok = true",
          "+export const ok = false",
          ""
        ].join("\n")
        // Place a pre-existing symlink `bridge` in `existingRepo` pointing to `outsideTmp` so writing `bridge/file.txt` in untrackedFiles triggers rollback AFTER `unstagedPatch` applied!
        fs.symlinkSync(outsideTmp, path.join(existingRepo, "bridge"))
        const rollbackRes = await built.handler(
          new Request("http://127.0.0.1/api/session/import-bundle", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              cwd: existingRepo,
              bundleBase64,
              unstagedPatchBase64: Buffer.from(validEditPatch, "utf8").toString("base64"),
              untrackedFiles: [
                {
                  path: "new-temp.txt",
                  contentBase64: Buffer.from("should rollback\n", "utf8").toString("base64")
                }
              ]
            })
          })
        )
        // `auditMaterializedWorkingTree` detects `bridge -> outsideTmp` escaping workspace (422) AND rolls back both `app.ts` AND `new-temp.txt`!
        expect(rollbackRes.status).toBe(422)
        fs.unlinkSync(path.join(existingRepo, "bridge"))
        expect(fs.readFileSync(path.join(existingRepo, "app.ts"), "utf8")).toBe(
          "export const ok = true\n"
        )
        expect(fs.existsSync(path.join(existingRepo, "new-temp.txt"))).toBe(false)
      } finally {
        fs.rmSync(outsideTmp, { recursive: true, force: true })
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
