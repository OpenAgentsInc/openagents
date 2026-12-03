import fs from "node:fs"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  isPathWithinWorkspaceRoots,
  normalizePosixPath,
  resolveDesktopHostSelector
} from "@openagentsinc/shared/desktop-host.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"

describe("NIP-HOST + NIP-REACH + NIP-TERM Desktop Host Relay (#14152)", () => {
  it("enforces pure POSIX NIP-WS workspace containment", () => {
    const roots = ["/Users/chris/work/openagents", "/Users/chris/work/openagents.com"]
    assert.strictEqual(normalizePosixPath("/Users/chris/work/openagents/"), "/Users/chris/work/openagents")
    assert.isTrue(isPathWithinWorkspaceRoots("/Users/chris/work/openagents", roots))
    assert.isTrue(isPathWithinWorkspaceRoots("/Users/chris/work/openagents/apps/openagents-desktop", roots))
    assert.isFalse(isPathWithinWorkspaceRoots("/Users/chris/work/openagents-evil", roots))
    assert.isFalse(isPathWithinWorkspaceRoots("/Users/chris/work/openagents/../../etc", roots))
    assert.isFalse(isPathWithinWorkspaceRoots("/etc", roots))
    assert.isFalse(isPathWithinWorkspaceRoots("relative/path", roots))
  })

  it("registers a desktop host, issues NIP-HOST terminal grant, executes via bridge token, enforces workspace roots, cross-account isolation, and revocation/epoch bump", async () => {
    const secret = "desktop-relay-test-session-secret!!"
    const bridgeToken = "desktop-relay-test-bridge-secret!!"
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const testLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                Layer.succeed(
                  Auth,
                  Auth.make({
                    mode: "required",
                    sessionSecret: secret,
                    apiTokens: new Map(),
                    defaultDevAccount: "acct_dev"
                  })
                ),
                SessionEventStore.layerMemory,
                WorkerBackend.layerUnattached(),
                WorkspaceService.layerFromEnv
              )
            )
          ),
          DesktopHostHub.layerMemory
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(testLayer)
    try {
      const aliceToken = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const bobToken = signSessionToken(
        { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
        secret
      )
      const aliceCookie = { cookie: `${SESSION_COOKIE_NAME}=${aliceToken}` }
      const aliceBearer = { authorization: `Bearer ${aliceToken}`, "content-type": "application/json" }
      const bobBearer = { authorization: `Bearer ${bobToken}`, "content-type": "application/json" }
      const bridgeHeaders = {
        "x-oa-sandbox-token": bridgeToken,
        "content-type": "application/json"
      }

      // 1. Mint Desktop Bridge Bearer token from cookie-authenticated web session
      const tokRes = await handler(
        new Request("https://openagents.com/api/desktop/token", {
          method: "POST",
          headers: aliceCookie
        })
      )
      assert.strictEqual(tokRes.status, 200)
      const tokBody = (await tokRes.json()) as { token: string; command: string }
      assert.isTrue(tokBody.token.length > 20)
      assert.include(tokBody.command, "curl -fsSL ")
      assert.include(tokBody.command, "/desktop-host-bridge.mjs")
      assert.include(tokBody.command, "/oa-desktop.cjs")
      assert.include(tokBody.command, "~/.openagents/bin/desktop-host-bridge.mjs")
      assert.include(tokBody.command, "~/.openagents/bin/oa-desktop")
      const bridgeShim = fs.readFileSync(path.resolve("scripts/desktop-host-bridge.mjs"), "utf8")
      assert.isTrue(bridgeShim.includes("../public/desktop-host-bridge.mjs"))
      assert.isAtMost(bridgeShim.split("\n").length, 50)
      const oaDesktopShim = fs.readFileSync(path.resolve("src/sandbox/oa-desktop.cjs"), "utf8")
      assert.isTrue(oaDesktopShim.includes("../../public/oa-desktop.cjs"))
      assert.isAtMost(oaDesktopShim.split("\n").length, 50)

      // 2. Register desktop host using minted Bearer token
      const hostId = "a".repeat(64)
      const regRes = await handler(
        new Request("https://openagents.com/api/desktop/hosts/register", {
          method: "POST",
          headers: { authorization: `Bearer ${tokBody.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            hostId,
            label: "Chris MacBook Pro",
            hostname: "chris-mbp.local",
            platform: "darwin",
            arch: "arm64",
            generation: 1,
            workspaceRoots: ["/Users/chris/work/openagents"]
          })
        })
      )
      assert.strictEqual(regRes.status, 200)
      const regBody = (await regRes.json()) as { host: { id: string; online: boolean; epoch: number } }
      assert.strictEqual(regBody.host.id, hostId)
      assert.isTrue(regBody.host.online)
      assert.strictEqual(regBody.host.epoch, 0)

      // 3. Issue a read-only (observe) grant and verify missing_right refusal
      const obsGrantRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/grants`, {
          method: "POST",
          headers: aliceBearer,
          body: JSON.stringify({ rights: ["observe"] })
        })
      )
      assert.strictEqual(obsGrantRes.status, 201)
      const obsGrant = ((await obsGrantRes.json()) as { grant: { id: string; epoch: number } }).grant

      const missingRightRes = await handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bridgeHeaders,
          body: JSON.stringify({
            accountId: "acct_alice",
            hostId,
            grantId: obsGrant.id,
            epoch: obsGrant.epoch,
            command: "uname -a",
            cwd: "/Users/chris/work/openagents"
          })
        })
      )
      assert.strictEqual(missingRightRes.status, 403)
      assert.strictEqual(((await missingRightRes.json()) as { code: string }).code, "missing_right")

      // 4. Issue a scoped NIP-HOST terminal grant
      const termGrantRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/grants`, {
          method: "POST",
          headers: aliceBearer,
          body: JSON.stringify({
            rights: ["terminal"],
            workspaceRoots: ["/Users/chris/work/openagents"],
            ttlSeconds: 3600
          })
        })
      )
      assert.strictEqual(termGrantRes.status, 201)
      const termGrant = ((await termGrantRes.json()) as { grant: { id: string; epoch: number } }).grant

      // 5. Internal sandbox host discovery lists Alice's online host & active grant
      const discoverRes = await handler(
        new Request("https://openagents.com/api/internal/desktop/hosts?accountId=acct_alice", {
          headers: { "x-oa-sandbox-token": bridgeToken }
        })
      )
      assert.strictEqual(discoverRes.status, 200)
      const discoverBody = (await discoverRes.json()) as { hosts: Array<{ id: string; online: boolean; activeGrants: Array<{ id: string }> }> }
      assert.strictEqual(discoverBody.hosts.length, 1)
      assert.strictEqual(discoverBody.hosts[0]!.id, hostId)
      assert.isTrue(discoverBody.hosts[0]!.activeGrants.some((g) => g.id === termGrant.id))

      // 6. Cross-account isolation: Bob cannot exec on Alice's host
      const bobExecRes = await handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bobBearer,
          body: JSON.stringify({
            hostId,
            grantId: termGrant.id,
            command: "whoami",
            cwd: "/Users/chris/work/openagents"
          })
        })
      )
      assert.strictEqual(bobExecRes.status, 503)

      // 7. NIP-WS workspace enforcement: /etc is refused with outside_workspace
      const outsideRes = await handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bridgeHeaders,
          body: JSON.stringify({
            accountId: "acct_alice",
            hostId,
            grantId: termGrant.id,
            epoch: termGrant.epoch,
            command: "ls -la",
            cwd: "/etc"
          })
        })
      )
      assert.strictEqual(outsideRes.status, 403)
      assert.strictEqual(((await outsideRes.json()) as { code: string }).code, "outside_workspace")

      // 8. End-to-end NIP-TERM exec + NIP-REACH long-poll + result submission
      const execPromise = handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bridgeHeaders,
          body: JSON.stringify({
            accountId: "acct_alice",
            command: "uname -s && echo hello-mac",
            cwd: "/Users/chris/work/openagents"
          })
        })
      )

      const pollRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000`, {
          headers: aliceBearer
        })
      )
      assert.strictEqual(pollRes.status, 200)
      const polled = (await pollRes.json()) as {
        request: { requestId: string; command: string; cwd: string; grantId: string; epoch: number } | null
      }
      assert.isNotNull(polled.request)
      assert.strictEqual(polled.request?.command, "uname -s && echo hello-mac")
      assert.strictEqual(polled.request?.grantId, termGrant.id)

      const submitRes = await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/results/${polled.request!.requestId}`,
          {
            method: "POST",
            headers: aliceBearer,
            body: JSON.stringify({
              status: "completed",
              exitCode: 0,
              stdout: "Darwin\nhello-mac\n",
              stderr: "",
              durationMs: 42
            })
          }
        )
      )
      assert.strictEqual(submitRes.status, 200)

      const execRes = await execPromise
      assert.strictEqual(execRes.status, 200)
      const execBody = (await execRes.json()) as {
        status: string
        exitCode: number
        stdout: string
        hostId: string
      }
      assert.strictEqual(execBody.status, "completed")
      assert.strictEqual(execBody.exitCode, 0)
      assert.strictEqual(execBody.stdout, "Darwin\nhello-mac\n")
      assert.strictEqual(execBody.hostId, hostId)

      // 8b. Resolve host by human label ("Chris MacBook Pro") and verify iOS /api/chat/environments/v1 compat
      const envCompatRes = await handler(
        new Request("https://openagents.com/api/chat/environments/v1?detail=1", {
          headers: aliceBearer
        })
      )
      assert.strictEqual(envCompatRes.status, 200)
      const envCompatBody = (await envCompatRes.json()) as {
        environments: Array<{ host_pubkey: string; display_name: string; os: string; online: boolean; workspaces: Array<{ local_path: string }> }>
      }
      assert.strictEqual(envCompatBody.environments.length, 1)
      assert.strictEqual(envCompatBody.environments[0]!.host_pubkey, hostId)
      assert.strictEqual(envCompatBody.environments[0]!.display_name, "Chris MacBook Pro")
      assert.strictEqual(envCompatBody.environments[0]!.os, "darwin/arm64")
      assert.isTrue(envCompatBody.environments[0]!.online)
      assert.strictEqual(envCompatBody.environments[0]!.workspaces[0]!.local_path, "/Users/chris/work/openagents")

      const labelExecPromise = handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bridgeHeaders,
          body: JSON.stringify({
            accountId: "acct_alice",
            hostId: "Chris MacBook Pro",
            command: "hostname"
          })
        })
      )
      const pollLabelRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000`, {
          headers: aliceBearer
        })
      )
      assert.strictEqual(pollLabelRes.status, 200)
      const pollLabelBody = (await pollLabelRes.json()) as { request: { requestId: string; cwd: string } | null }
      assert.isNotNull(pollLabelBody.request)
      assert.strictEqual(pollLabelBody.request!.cwd, "/Users/chris/work/openagents")
      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/results/${pollLabelBody.request!.requestId}`,
          {
            method: "POST",
            headers: aliceBearer,
            body: JSON.stringify({ status: "completed", exitCode: 0, stdout: "chris-mbp.local\n", stderr: "" })
          }
        )
      )
      const labelExecRes = await labelExecPromise
      assert.strictEqual(labelExecRes.status, 200)
      assert.strictEqual(((await labelExecRes.json()) as { stdout: string }).stdout, "chris-mbp.local\n")

      // 9. Revoke host grants -> epoch bumps (0 -> 1) -> old grant refused as revoked
      const revRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/revoke`, {
          method: "POST",
          headers: aliceBearer,
          body: JSON.stringify({ reason: "operator kill switch" })
        })
      )
      assert.strictEqual(revRes.status, 200)
      const revBody = (await revRes.json()) as { epoch: number; revokedCount: number }
      assert.strictEqual(revBody.epoch, 1)
      assert.isTrue(revBody.revokedCount >= 1)

      const afterRevokeRes = await handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bridgeHeaders,
          body: JSON.stringify({
            accountId: "acct_alice",
            hostId,
            grantId: termGrant.id,
            epoch: termGrant.epoch,
            command: "echo should-fail",
            cwd: "/Users/chris/work/openagents"
          })
        })
      )
      assert.strictEqual(afterRevokeRes.status, 403)
      assert.strictEqual(((await afterRevokeRes.json()) as { code: string }).code, "revoked")

      // 10. Audit log captures register, grant, refuses, exec, and revoke
      const listRes = await handler(
        new Request("https://openagents.com/api/desktop/hosts", { headers: aliceBearer })
      )
      assert.strictEqual(listRes.status, 200)
      const listBody = (await listRes.json()) as {
        hosts: Array<{ epoch: number; activeGrants: Array<unknown> }>
        audit: Array<{ action: string; refusalCode: string }>
      }
      assert.strictEqual(listBody.hosts[0]!.epoch, 1)
      assert.strictEqual(listBody.hosts[0]!.activeGrants.length, 0)
      assert.isTrue(listBody.audit.some((a) => a.action === "exec"))
      assert.isTrue(listBody.audit.some((a) => a.refusalCode === "outside_workspace"))
      assert.isTrue(listBody.audit.some((a) => a.refusalCode === "revoked"))
    } finally {
      if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      await dispose()
    }
  })

  it("resolves desktop hosts by exact ID, label, hostname, short prefix, and unambiguous substring", () => {
    const hosts = [
      {
        id: "525f852552a2ed3c0b6229ae911409194ba63c9529846c76067469655492a6ec",
        label: "ChristohersMBP2.lan",
        hostname: "ChristohersMBP2.lan",
        platform: "darwin",
        online: true,
        lastSeenMs: 2000
      },
      {
        id: "8550689262b5bb337e24a50699e7350b4fff5074562bd6ccd04f6af203e9bbdf",
        label: "coderos-4080",
        hostname: "coderos-4080",
        platform: "linux",
        online: true,
        lastSeenMs: 1000
      }
    ]

    const byLabel = resolveDesktopHostSelector(hosts, "coderos-4080")
    assert.isTrue(byLabel.ok && byLabel.host.id.startsWith("85506892"))

    const bySub = resolveDesktopHostSelector(hosts, "coderos")
    assert.isTrue(bySub.ok && bySub.host.label === "coderos-4080")

    const byPrefix = resolveDesktopHostSelector(hosts, "525f8525")
    assert.isTrue(byPrefix.ok && byPrefix.host.label === "ChristohersMBP2.lan")

    const missing = resolveDesktopHostSelector(hosts, "does-not-exist")
    assert.isFalse(missing.ok)
    if (!missing.ok) assert.strictEqual(missing.reason, "not_found")
  })

  it("formats workspace AGENTS.md with live connected computers even when repos list is empty", () => {
    const md = formatWorkspaceManifest("/workspace/sess-1", [], [
      {
        id: "8550689262b5bb337e24a50699e7350b4fff5074562bd6ccd04f6af203e9bbdf",
        label: "coderos-4080",
        hostname: "coderos-4080",
        platform: "linux",
        arch: "x64",
        online: true,
        workspaceRoots: ["/home/christopherdavid/openagents"]
      }
    ])
    assert.include(md, "## Connected Computers & Delegation")
    assert.include(md, "coderos-4080")
    assert.include(md, "ONLINE")
    assert.include(md, "/home/christopherdavid/openagents")
    assert.include(md, "oa-desktop exec --host <label-or-id>")
  })
})
