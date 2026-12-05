import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { ConvexAdminError, type ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  encodeDesktopHostTelemetry,
  parseDesktopHostTelemetry,
  redactFleetSecrets
} from "@openagentsinc/shared/desktop-host-telemetry.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

const makeConvexClientFromTestConfect = (
  c: {
    readonly query: (ref: any, args?: any) => Effect.Effect<any, any>
    readonly mutation: (ref: any, args?: any) => Effect.Effect<any, any>
  }
): ConvexAdminClientApi => {
  const resolveRef = (refPath: string): any => {
    const [mod, fn] = refPath.split(":")
    const group = (refs.internal as Record<string, Record<string, unknown>>)[mod ?? ""]
    if (!group || !(fn && fn in group)) {
      throw new ConvexAdminError(`Unknown internal ref ${refPath}`, 404)
    }
    return group[fn]
  }
  const mapErr = (err: unknown) =>
    err instanceof ConvexAdminError
      ? err
      : new ConvexAdminError(String(err), 500)

  return {
    url: "http://test-confect.local",
    query: (refPath, args) =>
      c.query(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    mutation: (refPath, args) =>
      c.mutation(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    action: () => Effect.fail(new ConvexAdminError("action not used in fleet tests", 501)),
    watchDesktopExec: () => Effect.succeed(null)
  }
}

const makeTestHttpHandler = (secret: string, hubLayer: Layer.Layer<DesktopHostHub> = DesktopHostHub.layerMemory) => {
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
        hubLayer
      )
    ),
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(testLayer)
}

describe("Zero-VNC Fleet Daemon Control Plane (#14174)", () => {
  it("keeps desktop-host-telemetry.ts strictly zero-dep under node --experimental-strip-types and parses fleet:v1 with explicit precedence & secret redaction", () => {
    const src = fs.readFileSync(path.resolve("../../packages/shared/src/desktop-host-telemetry.ts"), "utf8")
    assert.isFalse(/^\s*import\s+/m.test(src), "desktop-host-telemetry.ts must not contain any import statements")

    // Execute directly under Node --experimental-strip-types (same runtime as Cloud Run bridge-server.ts)
    const out = execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "-e",
        [
          'import { encodeDesktopHostTelemetry, parseDesktopHostTelemetry, redactFleetSecrets } from "@openagentsinc/shared/desktop-host-telemetry.ts";',
          'const caps = encodeDesktopHostTelemetry({ cpus: 10, activeRuns: 1, maxRuns: 4, daemonVersion: "0.5.0", workerVersion: "0.5.1", stagedVersion: "0.6.0", drainState: "draining", diskFreeGb: 88.4, uptimeMs: 42000 });',
          'const fromCaps = parseDesktopHostTelemetry(caps);',
          'const withExplicit = parseDesktopHostTelemetry(caps, { daemonVersion: "0.6.0", stagedVersion: "", drainState: "active", diskFreeGb: 91.2, uptimeMs: 50000, updateStatus: "rolled_back", lastCrashSummary: "exit 1", activeRuns: 2, maxRuns: 8 });',
          'const scrubbed = redactFleetSecrets("Authorization: Bearer tok_secret_123 sk-live-abcdef1234567890 Cookie: oa_session=xyz999");',
          'console.log(JSON.stringify({ caps, fromCaps, withExplicit, scrubbed }));'
        ].join(" ")
      ],
      { encoding: "utf8" }
    )

    const parsed = JSON.parse(out.trim()) as {
      caps: ReadonlyArray<string>
      fromCaps: ReturnType<typeof parseDesktopHostTelemetry>
      withExplicit: ReturnType<typeof parseDesktopHostTelemetry>
      scrubbed: string
    }

    assert.isTrue(parsed.caps.some((c) => c.startsWith("fleet:v1:daemon=0.5.0,worker=0.5.1,staged=0.6.0,drain=draining,diskFreeGb=88.4,uptimeMs=42000")))
    assert.strictEqual(parsed.fromCaps.daemonVersion, "0.5.0")
    assert.strictEqual(parsed.fromCaps.workerVersion, "0.5.1")
    assert.strictEqual(parsed.fromCaps.stagedVersion, "0.6.0")
    assert.strictEqual(parsed.fromCaps.drainState, "draining")
    assert.strictEqual(parsed.fromCaps.diskFreeGb, 88.4)
    assert.strictEqual(parsed.fromCaps.uptimeMs, 42000)
    assert.strictEqual(parsed.fromCaps.activeRuns, 1)
    assert.strictEqual(parsed.fromCaps.maxRuns, 4)

    // Explicit fields take precedence over fleet:v1 and sys:v1
    assert.strictEqual(parsed.withExplicit.daemonVersion, "0.6.0")
    assert.isUndefined(parsed.withExplicit.stagedVersion)
    assert.strictEqual(parsed.withExplicit.drainState, "active")
    assert.strictEqual(parsed.withExplicit.diskFreeGb, 91.2)
    assert.strictEqual(parsed.withExplicit.uptimeMs, 50000)
    assert.strictEqual(parsed.withExplicit.updateStatus, "rolled_back")
    assert.strictEqual(parsed.withExplicit.lastCrashSummary, "exit 1")
    assert.strictEqual(parsed.withExplicit.activeRuns, 2)
    assert.strictEqual(parsed.withExplicit.maxRuns, 8)
    assert.strictEqual(parsed.withExplicit.spareCapacity, 6)

    // Secret redaction check
    assert.notInclude(parsed.scrubbed, "tok_secret_123")
    assert.notInclude(parsed.scrubbed, "sk-live-abcdef1234567890")
    assert.notInclude(parsed.scrubbed, "xyz999")

    // Direct in-process unit checks for PEM, JWT, KV, and JSON secrets
    const pemSample =
      "line1\n-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAsecretkeybytes\n-----END RSA PRIVATE KEY-----\n" +
      "token=abc_secret_kv eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhY2N0XzEifQ.sig_secret_value {\"apiKey\":\"sk-ant-1234567890\"}"
    const red = redactFleetSecrets(pemSample)
    assert.notInclude(red, "secretkeybytes")
    assert.notInclude(red, "abc_secret_kv")
    assert.notInclude(red, "sig_secret_value")
    assert.notInclude(red, "sk-ant-1234567890")
    assert.include(red, "[REDACTED_PEM_KEY]")
    assert.include(red, "[REDACTED]")

    // Exact daemon wire token format from openagents/daemon/host-fleet.coax
    const reencoded = encodeDesktopHostTelemetry({
      baseCapabilities: ["terminal", "resumable-exec", "fleet-daemon"],
      cpus: 12,
      load1m: 0.0,
      memFreeGb: 16.0,
      memTotalGb: 32.0,
      activeRuns: 2,
      maxRuns: 4,
      daemonVersion: "0.7.1",
      workerVersion: "0.7.0",
      stagedVersion: "",
      drainState: "active",
      diskFreeGb: 214.5,
      uptimeMs: 987654
    })
    assert.isTrue(reencoded.includes("fleet:v1:daemon=0.7.1,worker=0.7.0,staged=,drain=active,diskFreeGb=214.5,uptimeMs=987654"))
    const daemonTelemetry = parseDesktopHostTelemetry(reencoded)
    assert.strictEqual(daemonTelemetry.daemonVersion, "0.7.1")
    assert.strictEqual(daemonTelemetry.workerVersion, "0.7.0")
    assert.isUndefined(daemonTelemetry.stagedVersion)
    assert.strictEqual(daemonTelemetry.drainState, "active")
    assert.strictEqual(daemonTelemetry.diskFreeGb, 214.5)
    assert.strictEqual(daemonTelemetry.uptimeMs, 987654)
    assert.strictEqual(daemonTelemetry.activeRuns, 2)
    assert.strictEqual(daemonTelemetry.maxRuns, 4)
    assert.strictEqual(daemonTelemetry.spareCapacity, 2)
  })

  it("persists all 10 fleet telemetry fields on register/heartbeat, enforces draining poll gate, detached resumable exec, and all 6 audited remote control actions over HTTP", async () => {
    const secret = "fleet-control-plane-test-secret-14174!!"
    const bridgeToken = "fleet-bridge-secret-14174!!"
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const { handler, dispose } = makeTestHttpHandler(secret)
    try {
      const aliceToken = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const bobToken = signSessionToken(
        { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
        secret
      )
      const aliceHeaders = { authorization: `Bearer ${aliceToken}`, "content-type": "application/json" }
      const bobHeaders = { authorization: `Bearer ${bobToken}`, "content-type": "application/json" }
      const bridgeHeaders = { "x-oa-sandbox-token": bridgeToken, "content-type": "application/json" }

      const hostId = "b".repeat(64)

      // 0. Backward compatibility: legacy bridge registering & heartbeating with NO fleet telemetry fields
      const legacyHostId = "d".repeat(64)
      const legacyRegRes = await handler(
        new Request("https://openagents.com/api/desktop/hosts/register", {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            hostId: legacyHostId,
            label: "Legacy Bridge",
            workspaceRoots: ["/Users/chris/work/openagents"]
          })
        })
      )
      assert.strictEqual(legacyRegRes.status, 200)
      const legacyHbRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${legacyHostId}/heartbeat`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({})
        })
      )
      assert.strictEqual(legacyHbRes.status, 200)

      // 1. Register using fallback fleet:v1 capability token ONLY (no explicit top-level telemetry)
      const regFallbackRes = await handler(
        new Request("https://openagents.com/api/desktop/hosts/register", {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            hostId,
            label: "Mac Mini Fleet 01",
            hostname: "mac-mini-01.lan",
            platform: "darwin",
            arch: "arm64",
            generation: 1,
            workspaceRoots: ["/Users/chris/work/openagents"],
            capabilities: [
              "terminal",
              "resumable-exec",
              "fleet-daemon",
              "sys:v1:cpus=8,load1m=0.4,memFreeGb=12.0,memTotalGb=24.0,activeRuns=1,maxRuns=4",
              "fleet:v1:daemon=0.4.0,worker=0.4.0,staged=0.4.1,drain=active,diskFreeGb=120.5,uptimeMs=15000"
            ]
          })
        })
      )
      assert.strictEqual(regFallbackRes.status, 200)
      const regFallbackBody = (await regFallbackRes.json()) as { host: Record<string, unknown> }
      assert.strictEqual(regFallbackBody.host["daemonVersion"], "0.4.0")
      assert.strictEqual(regFallbackBody.host["workerVersion"], "0.4.0")
      assert.strictEqual(regFallbackBody.host["stagedVersion"], "0.4.1")
      assert.strictEqual(regFallbackBody.host["drainState"], "active")
      assert.strictEqual(regFallbackBody.host["diskFreeGb"], 120.5)
      assert.strictEqual(regFallbackBody.host["uptimeMs"], 15000)
      assert.strictEqual(regFallbackBody.host["activeRuns"], 1)
      assert.strictEqual(regFallbackBody.host["maxRuns"], 4)

      // 2. Heartbeat with all 10 explicit telemetry fields (including lastCrashSummary + rolled_back)
      const hbRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/heartbeat`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            daemonVersion: "0.4.2",
            workerVersion: "0.4.2",
            stagedVersion: "",
            drainState: "active",
            diskFreeGb: 118.2,
            uptimeMs: 90000,
            lastCrashSummary: "health check failed with Bearer secret_crash_tok_999",
            updateStatus: "rolled_back",
            activeRuns: 0,
            maxRuns: 6
          })
        })
      )
      assert.strictEqual(hbRes.status, 200)
      const hbBody = (await hbRes.json()) as { ok: boolean; epoch: number; control?: unknown }
      assert.isTrue(hbBody.ok)
      assert.strictEqual(hbBody.epoch, 0)
      assert.isUndefined(hbBody.control)

      // Confirm persisted fields + redaction of lastCrashSummary via GET /api/desktop/hosts
      const listRes = await handler(
        new Request("https://openagents.com/api/desktop/hosts", { headers: aliceHeaders })
      )
      assert.strictEqual(listRes.status, 200)
      const listBody = (await listRes.json()) as { hosts: Array<Record<string, unknown>> }
      const host = listBody.hosts.find((h) => h["id"] === hostId)!
      assert.isDefined(host)
      assert.strictEqual(host["daemonVersion"], "0.4.2")
      assert.strictEqual(host["workerVersion"], "0.4.2")
      assert.strictEqual(host["stagedVersion"], "")
      assert.strictEqual(host["drainState"], "active")
      assert.strictEqual(host["diskFreeGb"], 118.2)
      assert.strictEqual(host["uptimeMs"], 90000)
      assert.strictEqual(host["updateStatus"], "rolled_back")
      assert.strictEqual(host["activeRuns"], 0)
      assert.strictEqual(host["maxRuns"], 6)
      assert.notInclude(String(host["lastCrashSummary"]), "secret_crash_tok_999")
      assert.include(String(host["lastCrashSummary"]), "[REDACTED]")

      // Issue terminal grant for exec tests
      const grantRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/grants`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            rights: ["terminal"],
            workspaceRoots: ["/Users/chris/work/openagents"],
            ttlSeconds: 3600
          })
        })
      )
      assert.strictEqual(grantRes.status, 201)
      const grant = ((await grantRes.json()) as { grant: { id: string; epoch: number } }).grant

      // 3. Detached resumable exec full roundtrip:
      //    start_exec -> poll_exec(cursor=0) -> disconnect -> poll_exec(cursor=64) -> stream_exec -> kill_exec
      const startPromise = handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/start`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            command: "cargo test --workspace",
            cwd: "/Users/chris/work/openagents",
            timeoutMs: 600000,
            waitMs: 5000
          })
        })
      )
      const pollStartRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000&draining=0`, {
          headers: aliceHeaders
        })
      )
      assert.strictEqual(pollStartRes.status, 200)
      const pollStartBody = (await pollStartRes.json()) as {
        epoch: number
        request: unknown
        execOp?: { requestId: string; op: string; grantId: string; epoch: number; command: string; cwd: string }
      }
      assert.isNull(pollStartBody.request)
      assert.isDefined(pollStartBody.execOp)
      assert.strictEqual(pollStartBody.execOp!.op, "start_exec")
      assert.strictEqual(pollStartBody.execOp!.grantId, grant.id)
      assert.strictEqual(pollStartBody.execOp!.command, "cargo test --workspace")

      const startCbRes = await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/exec-results/${pollStartBody.execOp!.requestId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              handle: "exec_job_001",
              status: "running",
              running: true,
              exitCode: null,
              stdout: "",
              stderr: "",
              cursor: 0,
              stderrCursor: 0,
              logHead: 0,
              stderrHead: 0,
              hasMore: false,
              eof: false,
              reset: false,
              pid: 5150,
              startedAtMs: 1700000000000,
              endedAtMs: 0,
              durationMs: 0
            })
          }
        )
      )
      assert.strictEqual(startCbRes.status, 200)
      const startHttpRes = await startPromise
      assert.strictEqual(startHttpRes.status, 200)
      const startResult = (await startHttpRes.json()) as { ok: boolean; handle: string; running: boolean; pid: number }
      assert.isTrue(startResult.ok)
      assert.strictEqual(startResult.handle, "exec_job_001")
      assert.isTrue(startResult.running)
      assert.strictEqual(startResult.pid, 5150)

      // poll_exec(cursor=0)
      const chunk1Data = "A".repeat(64)
      const poll1Promise = handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/poll`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ handle: "exec_job_001", cursor: 0, maxBytes: 64, waitMs: 5000 })
        })
      )
      const hostPoll1 = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000&draining=0`, {
          headers: aliceHeaders
        })
      )).json() as { execOp?: { requestId: string; op: string; handle: string; cursor: number; maxBytes: number } }
      assert.strictEqual(hostPoll1.execOp?.op, "poll_exec")
      assert.strictEqual(hostPoll1.execOp?.handle, "exec_job_001")
      assert.strictEqual(hostPoll1.execOp?.cursor, 0)
      assert.strictEqual(hostPoll1.execOp?.maxBytes, 64)

      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/exec-results/${hostPoll1.execOp!.requestId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              handle: "exec_job_001",
              status: "running",
              running: true,
              exitCode: null,
              stdout: chunk1Data,
              stderr: "",
              cursor: 64,
              stderrCursor: 0,
              logHead: 128,
              stderrHead: 0,
              hasMore: true,
              eof: false,
              reset: false,
              pid: 5150,
              startedAtMs: 1700000000000,
              endedAtMs: 0,
              durationMs: 1200
            })
          }
        )
      )
      const poll1Result = (await (await poll1Promise).json()) as { stdout: string; cursor: number; hasMore: boolean }
      assert.strictEqual(poll1Result.stdout, chunk1Data)
      assert.strictEqual(poll1Result.cursor, 64)
      assert.isTrue(poll1Result.hasMore)

      // Simulated disconnect -> resume with poll_exec(cursor=64)
      const chunk2Data = "B".repeat(64)
      const poll2Promise = handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/poll`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ handle: "exec_job_001", cursor: 64, maxBytes: 64, waitMs: 5000 })
        })
      )
      const hostPoll2 = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000&draining=0`, {
          headers: aliceHeaders
        })
      )).json() as { execOp?: { requestId: string; op: string; cursor: number } }
      assert.strictEqual(hostPoll2.execOp?.op, "poll_exec")
      assert.strictEqual(hostPoll2.execOp?.cursor, 64)

      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/exec-results/${hostPoll2.execOp!.requestId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              handle: "exec_job_001",
              status: "running",
              running: true,
              exitCode: null,
              stdout: chunk2Data,
              stderr: "warn: slow test\n",
              cursor: 128,
              stderrCursor: 16,
              logHead: 128,
              stderrHead: 16,
              hasMore: false,
              eof: false,
              reset: false,
              pid: 5150,
              startedAtMs: 1700000000000,
              endedAtMs: 0,
              durationMs: 2400
            })
          }
        )
      )
      const poll2Result = (await (await poll2Promise).json()) as {
        stdout: string
        stderr: string
        cursor: number
        stderrCursor: number
        hasMore: boolean
      }
      assert.strictEqual(poll2Result.stdout, chunk2Data)
      assert.strictEqual(poll2Result.stderr, "warn: slow test\n")
      assert.strictEqual(poll2Result.cursor, 128)
      assert.strictEqual(poll2Result.stderrCursor, 16)
      assert.isFalse(poll2Result.hasMore)

      // stream: true dispatches stream_exec
      const streamPromise = handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/poll`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ handle: "exec_job_001", cursor: 128, stream: true, waitMs: 5000 })
        })
      )
      const hostStreamPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000&draining=0`, {
          headers: aliceHeaders
        })
      )).json() as { execOp?: { requestId: string; op: string; cursor: number } }
      assert.strictEqual(hostStreamPoll.execOp?.op, "stream_exec")
      assert.strictEqual(hostStreamPoll.execOp?.cursor, 128)
      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/exec-results/${hostStreamPoll.execOp!.requestId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              handle: "exec_job_001",
              status: "running",
              running: true,
              exitCode: null,
              stdout: "stream-chunk\n",
              stderr: "",
              cursor: 141,
              stderrCursor: 16,
              logHead: 141,
              stderrHead: 16,
              hasMore: false,
              eof: false,
              reset: false,
              pid: 5150,
              startedAtMs: 1700000000000,
              endedAtMs: 0,
              durationMs: 2600
            })
          }
        )
      )
      const streamResult = (await (await streamPromise).json()) as { op: string; stdout: string; cursor: number }
      assert.strictEqual(streamResult.op, "stream_exec")
      assert.strictEqual(streamResult.stdout, "stream-chunk\n")
      assert.strictEqual(streamResult.cursor, 141)

      // kill_exec
      const killPromise = handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/kill`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ handle: "exec_job_001", waitMs: 5000 })
        })
      )
      const hostKillPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000&draining=0`, {
          headers: aliceHeaders
        })
      )).json() as { execOp?: { requestId: string; op: string; handle: string } }
      assert.strictEqual(hostKillPoll.execOp?.op, "kill_exec")
      assert.strictEqual(hostKillPoll.execOp?.handle, "exec_job_001")

      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/exec-results/${hostKillPoll.execOp!.requestId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              handle: "exec_job_001",
              status: "killed",
              running: false,
              exitCode: 137,
              stdout: "",
              stderr: "",
              cursor: 128,
              stderrCursor: 16,
              logHead: 128,
              stderrHead: 16,
              hasMore: false,
              eof: true,
              reset: false,
              pid: 5150,
              startedAtMs: 1700000000000,
              endedAtMs: 1700000003000,
              durationMs: 3000
            })
          }
        )
      )
      const killResult = (await (await killPromise).json()) as { status: string; running: boolean; exitCode: number; eof: boolean }
      assert.strictEqual(killResult.status, "killed")
      assert.isFalse(killResult.running)
      assert.strictEqual(killResult.exitCode, 137)
      assert.isTrue(killResult.eof)

      // 4. Draining poll gate:
      //    Queue BOTH a legacy request and a start_exec while active, then poll with draining=1!
      const gatedLegacyPromise = handler(
        new Request("https://openagents.com/api/internal/desktop/exec", {
          method: "POST",
          headers: bridgeHeaders,
          body: JSON.stringify({
            accountId: "acct_alice",
            hostId,
            command: "echo should-wait-for-resume",
            cwd: "/Users/chris/work/openagents",
            timeoutMs: 5000
          })
        })
      )
      const queuedStartRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/start`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            command: "echo start-gated",
            cwd: "/Users/chris/work/openagents",
            waitMs: 0
          })
        })
      )
      assert.strictEqual(queuedStartRes.status, 202)
      const queuedStart = (await queuedStartRes.json()) as { queued: boolean; requestId: string }
      assert.isTrue(queuedStart.queued)

      // Wait briefly so legacy exec is definitely queued
      await new Promise((r) => setTimeout(r, 25))

      // Poll with draining=1 MUST block BOTH legacy request and start_exec
      const drainingEmptyPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=40&draining=1`, {
          headers: aliceHeaders
        })
      )).json() as { epoch: number; request: unknown; execOp?: unknown; control?: unknown }
      assert.isNull(drainingEmptyPoll.request)
      assert.isUndefined(drainingEmptyPoll.execOp)
      assert.isUndefined(drainingEmptyPoll.control)

      // While draining=1, poll_exec, kill_exec, and control commands MUST still be delivered!
      const queuedPollWhileDraining = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/poll`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ handle: "exec_job_running", cursor: 10, waitMs: 0 })
        })
      )
      assert.strictEqual(queuedPollWhileDraining.status, 202)
      const queuedKillWhileDraining = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/kill`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ handle: "exec_job_running", waitMs: 0 })
        })
      )
      assert.strictEqual(queuedKillWhileDraining.status, 202)
      const queuedDrainCtrl = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ action: "drain", drainTimeoutMs: 120000, reason: "kernel patch" })
        })
      )
      assert.strictEqual(queuedDrainCtrl.status, 202)
      const drainCtrlBody = (await queuedDrainCtrl.json()) as { commandId: string }
      assert.match(
        drainCtrlBody.commandId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      )

      const drainingPollA = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=100&draining=1`, {
          headers: aliceHeaders
        })
      )).json() as {
        request: unknown
        execOp?: { op: string; handle: string }
        control?: { commandId: string; action: string; actor: string; drainTimeoutMs: number; reason: string }
      }
      assert.isNull(drainingPollA.request)
      assert.strictEqual(drainingPollA.control?.commandId, drainCtrlBody.commandId)
      assert.strictEqual(drainingPollA.control?.action, "drain")
      assert.strictEqual(drainingPollA.control?.actor, "alice@openagents.com")
      assert.strictEqual(drainingPollA.control?.drainTimeoutMs, 120000)
      assert.strictEqual(drainingPollA.execOp?.op, "poll_exec")
      assert.strictEqual(drainingPollA.execOp?.handle, "exec_job_running")

      const drainingPollB = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=100&draining=1`, {
          headers: aliceHeaders
        })
      )).json() as { request: unknown; execOp?: { op: string; handle: string } }
      assert.isNull(drainingPollB.request)
      assert.strictEqual(drainingPollB.execOp?.op, "kill_exec")

      // Post drain control-result -> sets stored host.drainState = "draining"
      const drainResultRes = await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/control-results/${drainCtrlBody.commandId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              commandId: drainCtrlBody.commandId,
              action: "drain",
              outcome: "draining",
              daemonVersion: "0.4.2",
              drainState: "draining",
              updateStatus: "idle",
              auditTs: Date.now()
            })
          }
        )
      )
      assert.strictEqual(drainResultRes.status, 200)

      // With stored drainState="draining":
      //   (a) New start_exec MUST be rejected with 409 code="draining"
      const refusedStartRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/exec/start`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            command: "echo rejected-while-draining",
            cwd: "/Users/chris/work/openagents"
          })
        })
      )
      assert.strictEqual(refusedStartRes.status, 409)
      assert.strictEqual(((await refusedStartRes.json()) as { code: string }).code, "draining")

      //   (b) Even poll WITHOUT draining=1 still blocks queued request & start_exec!
      const storedDrainPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=40`, {
          headers: aliceHeaders
        })
      )).json() as { request: unknown; execOp?: unknown }
      assert.isNull(storedDrainPoll.request)
      assert.isUndefined(storedDrainPoll.execOp)

      // 5. Remaining 5 audited remote control actions:
      //    resume, upgrade_now, rollback, restart_daemon, fetch_logs (with secret redaction!)
      // (a) resume
      const resumeRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ action: "resume", reason: "maintenance finished" })
        })
      )
      assert.strictEqual(resumeRes.status, 202)
      const resumeCmdId = ((await resumeRes.json()) as { commandId: string }).commandId
      const resumePoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=100&draining=1`, {
          headers: aliceHeaders
        })
      )).json() as { control?: { commandId: string; action: string } }
      assert.strictEqual(resumePoll.control?.commandId, resumeCmdId)
      assert.strictEqual(resumePoll.control?.action, "resume")
      await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control-results/${resumeCmdId}`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            ok: true,
            commandId: resumeCmdId,
            action: "resume",
            outcome: "active",
            drainState: "active",
            updateStatus: "idle"
          })
        })
      )

      // Now that host is active again, poll with draining=0 delivers the previously queued start_exec and legacy request!
      const resumedWorkPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=200&draining=0`, {
          headers: aliceHeaders
        })
      )).json() as {
        request: { requestId: string; command: string } | null
        execOp?: { requestId: string; op: string; command: string }
      }
      assert.isNotNull(resumedWorkPoll.request)
      assert.strictEqual(resumedWorkPoll.request!.command, "echo should-wait-for-resume")
      assert.strictEqual(resumedWorkPoll.execOp?.requestId, queuedStart.requestId)
      assert.strictEqual(resumedWorkPoll.execOp?.op, "start_exec")

      // Complete the legacy exec cleanly so its promise resolves
      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/results/${resumedWorkPoll.request!.requestId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({ status: "completed", exitCode: 0, stdout: "resumed\n", stderr: "" })
          }
        )
      )
      const legacyDone = await gatedLegacyPromise
      assert.strictEqual(legacyDone.status, 200)

      // (b) upgrade_now (with manifest object + manifestUrl)
      const upgradeRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            action: "upgrade_now",
            manifest: { version: "0.5.0", sha256: "deadbeef", sig: "ed25519:sig" },
            manifestUrl: "https://releases.openagents.com/host/0.5.0/manifest.json",
            drainTimeoutMs: 60000,
            reason: "fleet rollout 0.5.0"
          })
        })
      )
      assert.strictEqual(upgradeRes.status, 202)
      const upgradeCmdId = ((await upgradeRes.json()) as { commandId: string }).commandId
      const upgradePoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=100`, {
          headers: aliceHeaders
        })
      )).json() as {
        control?: {
          commandId: string
          action: string
          manifest: { version: string }
          manifestUrl: string
          drainTimeoutMs: number
        }
      }
      assert.strictEqual(upgradePoll.control?.commandId, upgradeCmdId)
      assert.strictEqual(upgradePoll.control?.manifest.version, "0.5.0")
      assert.strictEqual(upgradePoll.control?.manifestUrl, "https://releases.openagents.com/host/0.5.0/manifest.json")
      await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control-results/${upgradeCmdId}`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            ok: true,
            commandId: upgradeCmdId,
            action: "upgrade_now",
            outcome: "draining",
            daemonVersion: "0.4.2",
            stagedVersion: "0.5.0",
            drainState: "draining",
            updateStatus: "draining"
          })
        })
      )

      // (c) rollback (delivered via heartbeat inline control!)
      const rollbackRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ action: "rollback", reason: "regression on 0.5.0" })
        })
      )
      assert.strictEqual(rollbackRes.status, 202)
      const rollbackCmdId = ((await rollbackRes.json()) as { commandId: string }).commandId

      const hbWithCtrl = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/heartbeat`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ uptimeMs: 100000 })
        })
      )).json() as { ok: boolean; control?: { commandId: string; action: string } }
      assert.isTrue(hbWithCtrl.ok)
      assert.strictEqual(hbWithCtrl.control?.commandId, rollbackCmdId)
      assert.strictEqual(hbWithCtrl.control?.action, "rollback")

      await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control-results/${rollbackCmdId}`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            ok: true,
            commandId: rollbackCmdId,
            action: "rollback",
            outcome: "rolled_back",
            daemonVersion: "0.4.2",
            stagedVersion: "",
            drainState: "active",
            updateStatus: "rolled_back",
            lastCrashSummary: "crash with sk-proj-supersecretkey123456"
          })
        })
      )

      // (d) restart_daemon
      const restartRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ action: "restart_daemon", reason: "apply launchd plist" })
        })
      )
      assert.strictEqual(restartRes.status, 202)
      const restartCmdId = ((await restartRes.json()) as { commandId: string }).commandId
      const restartPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=100`, {
          headers: aliceHeaders
        })
      )).json() as { control?: { commandId: string; action: string } }
      assert.strictEqual(restartPoll.control?.commandId, restartCmdId)
      assert.strictEqual(restartPoll.control?.action, "restart_daemon")
      await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control-results/${restartCmdId}`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            ok: true,
            commandId: restartCmdId,
            action: "restart_daemon",
            outcome: "restarting",
            daemonVersion: "0.4.2",
            drainState: "active",
            updateStatus: "idle"
          })
        })
      )

      // (e) fetch_logs with synchronous waitMs + defensive server-side secret redaction!
      const fetchLogsPromise = handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ action: "fetch_logs", maxBytes: 16384, reason: "diagnostics", waitMs: 5000 })
        })
      )
      const fetchLogsPoll = await (await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/poll?waitMs=2000`, {
          headers: aliceHeaders
        })
      )).json() as { control?: { commandId: string; action: string; maxBytes: number } }
      assert.strictEqual(fetchLogsPoll.control?.action, "fetch_logs")
      assert.strictEqual(fetchLogsPoll.control?.maxBytes, 16384)

      const rawLeakyLogs = [
        "2026-11-29 INFO daemon started",
        "Authorization: Bearer super_secret_bearer_abc123",
        "Cookie: oa_session=super_secret_cookie_val_99",
        "OPENAI_API_KEY=sk-live-secretopenai987654321",
        "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n-----END PRIVATE KEY-----",
        "jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.secret_jwt_signature_xyz"
      ].join("\n")

      await handler(
        new Request(
          `https://openagents.com/api/desktop/hosts/${hostId}/control-results/${fetchLogsPoll.control!.commandId}`,
          {
            method: "POST",
            headers: aliceHeaders,
            body: JSON.stringify({
              ok: true,
              commandId: fetchLogsPoll.control!.commandId,
              action: "fetch_logs",
              outcome: "ok",
              daemonVersion: "0.4.2",
              drainState: "active",
              updateStatus: "idle",
              logs: rawLeakyLogs,
              auditTs: Date.now()
            })
          }
        )
      )

      const fetchLogsHttpRes = await fetchLogsPromise
      assert.strictEqual(fetchLogsHttpRes.status, 200)
      const fetchLogsBody = (await fetchLogsHttpRes.json()) as {
        ok: boolean
        status: string
        result: { ok: boolean; logs: string }
        audit: { status: string; logs: string }
      }
      assert.isTrue(fetchLogsBody.ok)
      assert.strictEqual(fetchLogsBody.status, "completed")
      assert.include(fetchLogsBody.result.logs, "daemon started")
      assert.notInclude(fetchLogsBody.result.logs, "super_secret_bearer_abc123")
      assert.notInclude(fetchLogsBody.result.logs, "super_secret_cookie_val_99")
      assert.notInclude(fetchLogsBody.result.logs, "sk-live-secretopenai987654321")
      assert.notInclude(fetchLogsBody.result.logs, "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj")
      assert.notInclude(fetchLogsBody.result.logs, "secret_jwt_signature_xyz")
      assert.include(fetchLogsBody.result.logs, "[REDACTED_PEM_KEY]")

      // Verify host's lastCrashSummary from rollback was redacted too!
      const hostsAfterControl = (await (await handler(
        new Request("https://openagents.com/api/desktop/hosts", { headers: aliceHeaders })
      )).json()) as { hosts: Array<Record<string, unknown>> }
      const hostAfterControl = hostsAfterControl.hosts.find((h) => h["id"] === hostId)!
      assert.notInclude(String(hostAfterControl["lastCrashSummary"]), "sk-proj-supersecretkey123456")
      assert.include(String(hostAfterControl["lastCrashSummary"]), "[REDACTED]")

      // 6. Non-owner authorization rejections (403 on Alice's host, 404 on unknown host)
      const bobControlRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control`, {
          method: "POST",
          headers: bobHeaders,
          body: JSON.stringify({ action: "drain", reason: "unauthorized" })
        })
      )
      assert.strictEqual(bobControlRes.status, 403)

      const bobAuditRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control-audit`, {
          headers: bobHeaders
        })
      )
      assert.strictEqual(bobAuditRes.status, 403)

      const bobHbRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/heartbeat`, {
          method: "POST",
          headers: bobHeaders,
          body: JSON.stringify({ uptimeMs: 1 })
        })
      )
      assert.strictEqual(bobHbRes.status, 403)

      const unknownCtrlRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${"f".repeat(64)}/control`, {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ action: "drain" })
        })
      )
      assert.strictEqual(unknownCtrlRes.status, 404)

      // 7. GET /api/desktop/hosts/:hostId/control-audit lists all 6 completed actions newest-first
      const auditRes = await handler(
        new Request(`https://openagents.com/api/desktop/hosts/${hostId}/control-audit`, {
          headers: aliceHeaders
        })
      )
      assert.strictEqual(auditRes.status, 200)
      const auditBody = (await auditRes.json()) as {
        hostId: string
        entries: Array<{
          commandId: string
          hostId: string
          accountId: string
          actor: string
          action: string
          status: string
          requestedAt: number
          completedAt?: number
          logs?: string
        }>
      }
      assert.strictEqual(auditBody.hostId, hostId)
      assert.strictEqual(auditBody.entries.length, 6)
      const actions = auditBody.entries.map((e) => e.action)
      assert.deepStrictEqual(actions, [
        "fetch_logs",
        "restart_daemon",
        "rollback",
        "upgrade_now",
        "resume",
        "drain"
      ])
      for (const entry of auditBody.entries) {
        assert.strictEqual(entry.hostId, hostId)
        assert.strictEqual(entry.accountId, "acct_alice")
        assert.strictEqual(entry.actor, "alice@openagents.com")
        assert.strictEqual(entry.status, "completed")
        assert.isNumber(entry.requestedAt)
        assert.isNumber(entry.completedAt)
      }
      assert.notInclude(auditBody.entries[0]!.logs ?? "", "super_secret_bearer_abc123")
    } finally {
      if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      await dispose()
    }
  })

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "Convex (convex-test) layer: persists all 10 optional telemetry fields, draining poll gate, detached exec ops, and audited remote control",
    (test) => {
      test.effect(
        "persists telemetry in Confect public mutations and executes full DesktopHostHub.makeConvex lifecycle",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            // A. Direct Confect public desktop:registerHost & desktop:heartbeatHost with all 10 optional telemetry fields
            const alice = c.withIdentity({
              subject: "acct_fleet_alice",
              issuer: "https://openagents.com",
              email: "alice@openagents.com",
              sid: "sid_fleet_1",
              trust: "L2"
            })
            const pubHost = yield* alice.mutation(refs.public.desktop.registerHost, {
              hostId: "host_pub_fleet_01",
              label: "Linux 4090 Node",
              hostname: "linux-4090.lan",
              platform: "linux",
              arch: "x64",
              workspaceRoots: ["/home/chris/openagents"],
              capabilities: [
                "terminal",
                "fleet:v1:daemon=0.5.0,worker=0.5.0,staged=0.5.1,drain=active,diskFreeGb=500.0,uptimeMs=1000"
              ]
            })
            assert.strictEqual(pubHost.daemonVersion, "0.5.0")
            assert.strictEqual(pubHost.stagedVersion, "0.5.1")
            assert.strictEqual(pubHost.diskFreeGb, 500.0)

            const pubHb = yield* alice.mutation(refs.public.desktop.heartbeatHost, {
              hostId: "host_pub_fleet_01",
              daemonVersion: "0.5.1",
              workerVersion: "0.5.1",
              stagedVersion: "",
              drainState: "draining",
              diskFreeGb: 495.5,
              uptimeMs: 65000,
              lastCrashSummary: "panic with token=secret_convex_pub_123",
              updateStatus: "rolled_back",
              activeRuns: 1,
              maxRuns: 8
            })
            assert.strictEqual(pubHb.daemonVersion, "0.5.1")
            assert.strictEqual(pubHb.workerVersion, "0.5.1")
            assert.strictEqual(pubHb.stagedVersion, "")
            assert.strictEqual(pubHb.drainState, "draining")
            assert.strictEqual(pubHb.diskFreeGb, 495.5)
            assert.strictEqual(pubHb.uptimeMs, 65000)
            assert.strictEqual(pubHb.updateStatus, "rolled_back")
            assert.strictEqual(pubHb.activeRuns, 1)
            assert.strictEqual(pubHb.maxRuns, 8)
            assert.notInclude(pubHb.lastCrashSummary ?? "", "secret_convex_pub_123")
            assert.include(pubHb.lastCrashSummary ?? "", "[REDACTED]")

            // B. Full DesktopHostHub.makeConvex backed by real TestConfect internal mutations/queries
            const convexClient = makeConvexClientFromTestConfect(c)
            const hub = DesktopHostHub.makeConvex(convexClient)
            const hostId = "c".repeat(64)

            const registered = yield* hub.registerHost("acct_convex_alice", {
              hostId,
              label: "Convex Mac Mini",
              hostname: "mini-convex.lan",
              platform: "darwin",
              arch: "arm64",
              workspaceRoots: ["/Users/chris/work/openagents"],
              capabilities: [
                "terminal",
                "resumable-exec",
                "fleet-daemon",
                "fleet:v1:daemon=0.6.0,worker=0.6.0,staged=0.6.1,drain=active,diskFreeGb=312.4,uptimeMs=12000"
              ],
              daemonVersion: "0.6.2",
              updateStatus: "staged",
              activeRuns: 2,
              maxRuns: 4
            })
            // Explicit overrides fleet:v1 while non-overridden fields fall back to fleet:v1
            assert.strictEqual(registered.daemonVersion, "0.6.2")
            assert.strictEqual(registered.workerVersion, "0.6.0")
            assert.strictEqual(registered.stagedVersion, "0.6.1")
            assert.strictEqual(registered.drainState, "active")
            assert.strictEqual(registered.diskFreeGb, 312.4)
            assert.strictEqual(registered.uptimeMs, 12000)
            assert.strictEqual(registered.updateStatus, "staged")
            assert.strictEqual(registered.activeRuns, 2)
            assert.strictEqual(registered.maxRuns, 4)

            const grant = yield* hub.issueGrant("acct_convex_alice", hostId, {
              rights: ["terminal"],
              workspaceRoots: ["/Users/chris/work/openagents"],
              ttlSeconds: 3600
            })
            assert.match(
              grant.id,
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
            )

            // Queue start_exec (waitMs=0) + poll_exec (waitMs=0) + control(drain)
            const queuedStart = yield* hub.startExecOp("acct_convex_alice", hostId, {
              command: "make build",
              cwd: "/Users/chris/work/openagents",
              waitMs: 0
            })
            assert.isTrue("queued" in queuedStart && queuedStart.queued)

            const queuedPoll = yield* hub.pollExecOp("acct_convex_alice", hostId, {
              handle: "exec_cvx_1",
              cursor: 32,
              waitMs: 0
            })
            assert.isTrue("queued" in queuedPoll && queuedPoll.queued)

            const dispatchedDrain = yield* hub.dispatchControlCommand(
              "acct_convex_alice",
              hostId,
              "alice@openagents.com",
              { action: "drain", reason: "convex upgrade", drainTimeoutMs: 90000 }
            )
            assert.strictEqual(dispatchedDrain.status, "queued")

            // Draining poll delivers control + poll_exec while gating start_exec!
            const drainingPoll = yield* hub.pollPendingExec("acct_convex_alice", hostId, {
              waitMs: 0,
              draining: true
            })
            assert.isNull(drainingPoll.request)
            assert.strictEqual(drainingPoll.control?.commandId, dispatchedDrain.commandId)
            assert.strictEqual(drainingPoll.control?.action, "drain")
            assert.strictEqual(drainingPoll.execOp?.op, "poll_exec")
            assert.strictEqual(drainingPoll.execOp?.handle, "exec_cvx_1")

            // Submit control-result -> sets stored drainState="draining" + redacts crash summary
            const ctrlSubmit = yield* hub.submitControlResult(
              "acct_convex_alice",
              hostId,
              dispatchedDrain.commandId,
              {
                ok: true,
                action: "drain",
                outcome: "draining",
                drainState: "draining",
                updateStatus: "rolled_back",
                lastCrashSummary: "Authorization: Bearer convex_secret_tok_777",
                logs: "sk-live-convexsecret999999"
              }
            )
            assert.isTrue(ctrlSubmit.ok)
            assert.strictEqual(ctrlSubmit.audit.status, "completed")
            assert.notInclude(ctrlSubmit.audit.logs ?? "", "sk-live-convexsecret999999")

            // Verify start_exec is rejected with 409 draining on Convex hub too!
            const startErr = yield* Effect.flip(
              hub.startExecOp("acct_convex_alice", hostId, {
                command: "echo fail",
                cwd: "/Users/chris/work/openagents"
              })
            )
            assert.strictEqual(startErr.code, "draining")
            assert.strictEqual(startErr.status, 409)

            // Verify non-owner rejection (403) in Convex hub!
            const bobErr = yield* Effect.flip(
              hub.dispatchControlCommand("acct_convex_bob", hostId, "bob@openagents.com", {
                action: "resume"
              })
            )
            assert.strictEqual(bobErr.code, "forbidden")
            assert.strictEqual(bobErr.status, 403)

            // Heartbeat clears drain back to active & updates telemetry
            const hb = yield* hub.heartbeatHost("acct_convex_alice", hostId, {
              drainState: "active",
              uptimeMs: 75000
            })
            assert.isTrue(hb.ok)
            assert.strictEqual(hb.host.drainState, "active")
            assert.strictEqual(hb.host.uptimeMs, 75000)
            assert.strictEqual(hb.host.updateStatus, "rolled_back")
            assert.notInclude(hb.host.lastCrashSummary ?? "", "convex_secret_tok_777")

            // Now active poll claims the previously gated start_exec!
            const activePoll = yield* hub.pollPendingExec("acct_convex_alice", hostId, {
              waitMs: 0,
              draining: false
            })
            assert.strictEqual(activePoll.execOp?.op, "start_exec")
            assert.strictEqual(activePoll.execOp?.command, "make build")

            // Submit exec-results callback
            const execCb = yield* hub.submitExecOpResult(
              "acct_convex_alice",
              hostId,
              activePoll.execOp!.requestId,
              {
                ok: true,
                handle: "exec_cvx_2",
                status: "running",
                running: true,
                exitCode: null,
                stdout: "building...",
                stderr: "",
                cursor: 11,
                stderrCursor: 0,
                logHead: 11,
                stderrHead: 0,
                hasMore: false,
                eof: false,
                reset: false,
                pid: 9001,
                startedAtMs: Date.now(),
                endedAtMs: 0,
                durationMs: 0
              }
            )
            assert.isTrue(execCb.ok)

            // Verify control-audit returns the completed drain entry with redacted logs
            const audit = yield* hub.listControlAudit("acct_convex_alice", hostId)
            assert.strictEqual(audit.entries.length, 1)
            assert.strictEqual(audit.entries[0]!.commandId, dispatchedDrain.commandId)
            assert.strictEqual(audit.entries[0]!.status, "completed")
            assert.notInclude(audit.entries[0]!.logs ?? "", "sk-live-convexsecret999999")
          })
      )

      test.effect(
        "sanitizes desktop.spec swarmSummary in heartbeatHost/listHosts: strips paths, tracker URLs, and pfct_* passkeys, sorts active downloads first, and caps at 24 rows",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity({
              subject: "acct_swarm_privacy",
              issuer: "https://openagents.com",
              email: "alice@openagents.com",
              sid: "sid_swarm_1",
              trust: "L2"
            })

            const validBtmh = "a".repeat(64)
            const validBtih = "b".repeat(40)
            const extraSeeds = Array.from({ length: 28 }, (_, i) => ({
              id: `/Users/alice/.openagents/models/pfct_tokensecret999/seed-${String(i + 1).padStart(2, "0")}.gguf`,
              displayName: `/home/alice/.openagents/models/Qwen4-Seed-${String(i + 1).padStart(2, "0")}.gguf`,
              edition: "v2" as const,
              state: "seeding" as const,
              totalBytes: (i + 1) * 1024 * 1024,
              verifiedBytes: (i + 1) * 1024 * 1024,
              downloadBytesPerSec: 0,
              uploadBytesPerSec: i * 1024,
              uploadedBytes: i * 4096,
              seeders: 4,
              connectedPeers: 2,
              sourceMix: "swarm" as const,
              btmh: "https://tracker.pirateface.io:6970/pfct_secretpasskey123/announce",
              btih: "/Users/alice/secret/path",
              piecesRoot: "pfct_anothersecret456"
            }))

            yield* alice.mutation(refs.public.desktop.registerHost, {
              hostId: "host_swarm_macbook_01",
              label: "MacBook M5 Max",
              hostname: "macbook-m5",
              platform: "darwin",
              arch: "arm64",
              workspaceRoots: []
            })

            const updated = yield* alice.mutation(refs.public.desktop.heartbeatHost, {
              hostId: "host_swarm_macbook_01",
              lastCrashSummary:
                "tracker err http://pirateface.io:6970/pfct_crashleak987654/announce key=pfct_directkey123456",
              swarmSummary: {
                enabled: true,
                pausedOnBattery: false,
                pausedAll: false,
                activeTorrents: 30,
                downloadingCount: 2,
                seedingCount: 28,
                connectedPeers: 14,
                lanPeers: 3,
                downloadBytesPerSec: 52_428_800,
                uploadBytesPerSec: 12_582_912,
                uploadedBytesTotal: 1_073_741_824,
                listenPort: 51413,
                dhtNodes: 148,
                lsdPeerHits: 3,
                nipPylonPeerHits: 5,
                trackersOk: 2,
                trackersTotal: 2,
                updatedAtMs: 1_765_000_000_000,
                torrents: [
                  ...extraSeeds,
                  {
                    id: "C:\\Users\\alice\\Downloads\\pfct_winsecret\\Qwen4-35B-00002-of-00002.gguf",
                    displayName:
                      "https://tracker.pirateface.io:6970/pfct_urlpasskey777/announce/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf?token=pfct_qtok",
                    edition: "hybrid",
                    state: "downloading",
                    totalBytes: 6_442_450_944,
                    verifiedBytes: 3_221_225_472,
                    downloadBytesPerSec: 20_971_520,
                    uploadBytesPerSec: 1_048_576,
                    uploadedBytes: 67_108_864,
                    seeders: 19,
                    connectedPeers: 8,
                    sourceMix: "swarm+hf",
                    btih: validBtih,
                    pieceCount: 1536,
                    merkleVerified: false
                  },
                  {
                    id: validBtmh,
                    displayName:
                      "/Users/alice/.openagents/models/pfct_dirsecret/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
                    edition: "v2",
                    state: "downloading",
                    totalBytes: 8_589_934_592,
                    verifiedBytes: 6_442_450_944,
                    downloadBytesPerSec: 31_457_280,
                    uploadBytesPerSec: 2_097_152,
                    uploadedBytes: 134_217_728,
                    seeders: 22,
                    connectedPeers: 11,
                    sourceMix: "lan",
                    btmh: validBtmh,
                    piecesRoot: "c".repeat(64),
                    pieceCount: 2048,
                    merkleVerified: true
                  }
                ]
              }
            })

            assert.isDefined(updated.swarmSummary)
            const listed = yield* alice.query(refs.public.desktop.listHosts)
            assert.strictEqual(listed.length, 1)
            const persisted = listed[0]!.host.swarmSummary!
            assert.strictEqual(persisted.torrents.length, 24)
            // Active downloads sorted first by download speed descending
            assert.strictEqual(
              persisted.torrents[0]!.displayName,
              "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"
            )
            assert.strictEqual(persisted.torrents[0]!.id, validBtmh)
            assert.strictEqual(persisted.torrents[0]!.btmh, validBtmh)
            assert.strictEqual(
              persisted.torrents[1]!.displayName,
              "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf"
            )
            assert.strictEqual(persisted.torrents[1]!.id, validBtih)

            // Strict privacy & secret confinement invariant across the entire persisted host doc
            const serialized = JSON.stringify(listed[0]!.host)
            assert.notInclude(serialized, "/Users/")
            assert.notInclude(serialized, "/home/")
            assert.notInclude(serialized, "C:\\")
            assert.notInclude(serialized, "pfct_")
            assert.notInclude(serialized, "tracker.pirateface.io")
            assert.notInclude(serialized, ":6970/pfct")
            for (const row of persisted.torrents) {
              assert.isFalse(row.displayName.includes("/"))
              assert.isFalse(row.displayName.includes("\\"))
              assert.isFalse(row.id.includes("/"))
              assert.isFalse(row.id.includes("\\"))
            }
          })
      )
    }
  )
})
