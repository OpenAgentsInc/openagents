import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import {
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  makePermissionService,
  PermissionService
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import {
  makeSessionEventBusConfigLayer,
  SessionEventBusLayer
} from "@openagentsinc/agent/psionic-engine/SessionEventBus.ts"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import {
  ATIF_EXT_OPENAGENTS_SECURITY,
  buildAtifDocument,
  buildAtifEventStreamJsonl,
  exportSession,
  extractAtifSecurityEvents,
  verifyAtifSecurityEventsChain
} from "../src/chat/atif.ts"

const cleanupDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

describe("PBD-03 (#14915) — ATIF-v2.0 tamper-evident host sandbox security events", () => {
  it("stamps hash-chained security.host_sandbox_audited_off events in ATIF-v2.0 trajectories and event streams", async () => {
    const ws = makeTempDir("pbd03-atif-ws-")
    const homeDir = makeTempDir("pbd03-atif-home-")
    const sessionId = "sess-pbd03-atif-audit"

    const busLayer = SessionEventBusLayer.pipe(
      Layer.provide(makeSessionEventBusConfigLayer(sessionId))
    )
    const permLayer = Layer.effect(
      PermissionService,
      makePermissionService({ initialMode: "bypassPermissions" })
    ).pipe(Layer.provideMerge(busLayer))

    const scope = Effect.runSync(Scope.make())
    let securityEvents
    try {
      const ctx = await Effect.runPromise(Layer.buildWithScope(permLayer, scope))
      const perms = Context.get(ctx, PermissionService)
      perms.setHostSandboxPolicy("audited_off", {
        actor: "owner",
        reason: "Explicit owner sandbox policy override"
      })
      securityEvents = perms.getSecurityAuditEvents()
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
    }

    const bundle = buildAtifDocument({
      sessionId,
      cwd: ws,
      model: "qwen4-32b-pq4a",
      provider: "local-psionic",
      history: [
        { role: "user", content: "Inspect workspace" },
        { role: "assistant", content: "Inspection complete." }
      ],
      hostSandboxPolicy: "audited_off",
      sandboxNetworkPolicy: "isolated",
      securityEvents
    })

    const validatedTraj = parseAndValidateAtif(bundle.canonical_jsonl, {
      source: "openagents",
      externalSessionId: sessionId
    })
    expect(validatedTraj.ok).toBe(true)

    const eventsJsonl = buildAtifEventStreamJsonl(bundle)
    const validatedEvents = parseAndValidateAtif(eventsJsonl, {
      source: "openagents",
      externalSessionId: sessionId
    })
    expect(validatedEvents.ok).toBe(true)

    expect(bundle.security_events).toHaveLength(1)
    expect(bundle.security_events[0]?.event).toBe(HOST_SANDBOX_AUDITED_OFF_EVENT)
    expect(bundle.security_events[0]?.host_sandbox_policy).toBe("audited_off")
    expect(verifyAtifSecurityEventsChain(bundle.security_events)).toBe(true)

    const extRec = bundle.records.find(
      (r) => r.type === "extension" && r.extension.namespace === ATIF_EXT_OPENAGENTS_SECURITY
    )
    expect(extRec).toBeDefined()

    const exported = exportSession({
      sessionId,
      cwd: ws,
      homeDir,
      model: "qwen4-32b-pq4a",
      provider: "local-psionic",
      history: [
        { role: "user", content: "Inspect workspace" },
        { role: "assistant", content: "Inspection complete." }
      ],
      hostSandboxPolicy: "audited_off",
      securityEvents
    })
    const diskRaw = fs.readFileSync(exported.filePath, "utf8")
    const extracted = extractAtifSecurityEvents(diskRaw)
    expect(extracted).toHaveLength(1)
    expect(verifyAtifSecurityEventsChain(extracted)).toBe(true)

    // Mutating any field invalidates the SHA-256 chain
    expect(
      verifyAtifSecurityEventsChain([{ ...extracted[0]!, reason: "tampered" }])
    ).toBe(false)
  })
})
