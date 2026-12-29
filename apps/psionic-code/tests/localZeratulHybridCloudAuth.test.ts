import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatSession } from "../src/chat/session.ts"
import { makeChatSessionDriver } from "../src/server/sessionDriver.ts"
import { cloudCapabilities } from "#capabilities/cloud"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Explicit local loopback Zeratul daemon sessions hydrate cloudAuth for hybrid S2 escalation", () => {
  it("hydrates stored OpenAgents Cloud auth on explicit 127.0.0.1:8093 psionic/zeratul sessions unless mode='local'", async () => {
    const homeDir = makeTempDir("oa-hybrid-auth-driver-")
    const cwd = makeTempDir("oa-hybrid-auth-cwd-")
    const stateDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(
      path.join(stateDir, "auth.json"),
      JSON.stringify({
        origin: "https://openagents.com",
        accountId: "acct_test_hybrid",
        email: "dev@openagents.com",
        accessToken: "oa_test_token_redacted",
        expiresAtMs: Date.now() + 3_600_000,
        obtainedAtMs: Date.now(),
        authKind: "workos"
      }),
      { mode: 0o600 }
    )

    const autoDriver = makeChatSessionDriver({
      homeDir,
      enforceWorkspaceTrust: false,
      decisionSettings: { enabled: false },
      mode: "auto"
    })
    const autoHandle = await Effect.runPromise(
      autoDriver.createSession({
        sessionID: "ses_hybrid_auto",
        cwd,
        respawnCount: 0,
        engineContext: Context.empty() as never,
        request: {
          cwd,
          model: "psionic/zeratul",
          baseUrl: "http://127.0.0.1:8093/v1",
          permissionMode: "bypassPermissions"
        }
      })
    )
    const autoSession = autoHandle.raw as ChatSession
    expect(autoSession.getEndpoint().model).toBe("psionic/zeratul")
    expect(autoSession.getPermissionMode()).toBe("bypassPermissions")
    if (cloudCapabilities.cloudEnabled) {
      expect(autoSession.getCloudAuth()?.accessToken).toBe("oa_test_token_redacted")
    }
    if (autoHandle.dispose) {
      await Effect.runPromise(autoHandle.dispose())
    }

    const localDriver = makeChatSessionDriver({
      homeDir,
      enforceWorkspaceTrust: false,
      decisionSettings: { enabled: false },
      mode: "local"
    })
    const localHandle = await Effect.runPromise(
      localDriver.createSession({
        sessionID: "ses_hybrid_local_only",
        cwd,
        respawnCount: 0,
        engineContext: Context.empty() as never,
        request: {
          cwd,
          model: "psionic/zeratul",
          baseUrl: "http://127.0.0.1:8093/v1",
          permissionMode: "bypassPermissions"
        }
      })
    )
    const localSession = localHandle.raw as ChatSession
    expect(localSession.getEndpoint().model).toBe("psionic/zeratul")
    expect(localSession.getCloudAuth()).toBeUndefined()
    if (localHandle.dispose) {
      await Effect.runPromise(localHandle.dispose())
    }
  })
})
