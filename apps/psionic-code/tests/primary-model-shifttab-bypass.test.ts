import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_HELIUM_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  type AvailableModelOption,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { KeymapDispatcher } from "../src/tui/keymap.ts"
import { formatPermissionModePill } from "../src/tui/layout.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const LOCAL_PQ4A_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const LOCAL_CATALOG: ReadonlyArray<AvailableModelOption> = [
  {
    id: "local/pq4a",
    label: "PQ4A",
    provider: "psionic-pq4a",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    status: "live",
    aliases: ["pq4a"]
  }
]

const TEST_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_primary_test",
  email: "chris@openagents.com",
  label: "Chris",
  accessToken: "oa_at_primary_test",
  authKind: "workos"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("/bypass slash command, Shift+Tab primary model cycling, and Neon/Carbon primary switching", () => {
  it("registers /bypass and toggles bypassPermissions <-> ask (plus on/off/status)", () => {
    const cwd = makeTempDir("psionic-bypass-cwd-")
    const homeDir = makeTempDir("psionic-bypass-home-")

    expect(BUILTIN_COMMANDS.some((c) => c.name === "bypass")).toBe(true)
    expect(formatPermissionModePill("bypassPermissions", PSIONIC_DARK_THEME)?.hint).toBe(
      "(/bypass to toggle)"
    )

    const session = new ChatSession(
      LOCAL_PQ4A_ENDPOINT,
      undefined,
      LOCAL_CATALOG,
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true, permissionMode: "bypassPermissions" }
    )

    // Toggle off (bypassPermissions -> ask)
    const offRes = session.handleInput("/bypass")
    expect(offRes.kind).toBe("permission-changed")
    expect(session.getPermissionMode()).toBe("ask")

    // Status reflects OFF
    const statusOff = session.handleInput("/bypass status")
    expect(statusOff.kind).toBe("output")
    if (statusOff.kind === "output") expect(statusOff.text).toContain("OFF")

    // Toggle back on (ask -> bypassPermissions)
    const onRes = session.handleInput("/bypass")
    expect(onRes.kind).toBe("permission-changed")
    expect(session.getPermissionMode()).toBe("bypassPermissions")

    // Explicit off / on
    session.handleInput("/bypass off")
    expect(session.getPermissionMode()).toBe("ask")
    session.handleInput("/bypass on")
    expect(session.getPermissionMode()).toBe("bypassPermissions")

    // Invalid arg returns usage
    const bad = session.handleInput("/bypass bogus")
    expect(bad.kind).toBe("output")
    if (bad.kind === "output") expect(bad.text).toContain("Usage: /bypass")
  })

  it("maps global Shift+Tab to global.cyclePrimaryModel while preserving modal tabs.prev", () => {
    const homeDir = makeTempDir("psionic-km-shifttab-")
    const dispatcher = new KeymapDispatcher({ homeDir })
    try {
      dispatcher.setActiveContext("composer")
      expect(dispatcher.dispatch({ name: "tab", shift: true }).command).toBe(
        "global.cyclePrimaryModel"
      )
      dispatcher.setActiveContext("tabs")
      expect(dispatcher.dispatch({ name: "tab", shift: true }).command).toBe("tabs.prev")
    } finally {
      dispatcher.dispose()
    }
  })

  it("switches primary model to Neon or Carbon via /model and cycles PQ4A -> Neon -> Carbon -> PQ4A via Shift+Tab", () => {
    const cwd = makeTempDir("psionic-primary-cwd-")
    const homeDir = makeTempDir("psionic-primary-home-")

    if (!cloudCapabilities.cloudEnabled) {
      // v0.2 local-psionic build: only local models participate in cycling; cloud models remain excluded
      const dualLocalCatalog: ReadonlyArray<AvailableModelOption> = [
        ...LOCAL_CATALOG,
        {
          id: "local/mistral-5-nano",
          label: "Mistral 5 Nano",
          provider: "psionic-nemochonk",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8095/v1",
          status: "live",
          aliases: ["mistral-5-nano"]
        }
      ]
      const session = new ChatSession(
        LOCAL_PQ4A_ENDPOINT,
        undefined,
        dualLocalCatalog,
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { homeDir, bare: true }
      )
      const c1 = session.cyclePrimaryModel()
      expect(c1.changed).toBe(true)
      expect(session.getEndpoint().model).toBe("local/mistral-5-nano")

      const c2 = session.cyclePrimaryModel()
      expect(c2.changed).toBe(true)
      expect(session.getEndpoint().model).toBe("psionic/zeratul")

      const c3 = session.cyclePrimaryModel()
      expect(c3.changed).toBe(true)
      expect(session.getEndpoint().model).toBe("local/pq4a")
      return
    }

    // v0.3 cloud-enabled build: starts in local mode on PQ4A with OpenAgents Cloud auth
    const session = new ChatSession(
      LOCAL_PQ4A_ENDPOINT,
      undefined,
      LOCAL_CATALOG,
      "local",
      TEST_AUTH,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true }
    )

    // Catalog automatically exposes Helium, Neon & Carbon alongside local PQ4A
    const catalogIds = session.getCatalog().map((m) => m.id)
    expect(catalogIds).toContain("local/pq4a")
    expect(catalogIds).toContain(OPENAGENTS_HELIUM_MODEL_ID)
    expect(catalogIds).toContain(OPENAGENTS_NEON_MODEL_ID)
    expect(catalogIds).toContain(OPENAGENTS_CARBON_MODEL_ID)

    // Direct /model helium switches cleanly even when booted in mode="local" (lifts mode -> "auto")
    const toHelium = session.handleInput("/model helium")
    expect(toHelium.kind).toBe("output")
    expect(session.getEndpoint().model).toBe(OPENAGENTS_HELIUM_MODEL_ID)
    expect(session.getEndpoint().provider).toBe("openagents")
    expect(session.getMode()).toBe("auto")

    // Direct /model neon switches cleanly
    const toNeon = session.handleInput("/model neon")
    expect(toNeon.kind).toBe("output")
    expect(session.getEndpoint().model).toBe(OPENAGENTS_NEON_MODEL_ID)
    expect(session.getEndpoint().provider).toBe("openagents")
    expect(session.getMode()).toBe("auto")

    // Direct /model carbon switches cleanly
    const toCarbon = session.handleInput("/model carbon")
    expect(toCarbon.kind).toBe("output")
    expect(session.getEndpoint().model).toBe(OPENAGENTS_CARBON_MODEL_ID)

    // Direct /model pq4a returns to local PQ4A
    const toPq4a = session.handleInput("/model pq4a")
    expect(toPq4a.kind).toBe("output")
    expect(session.getEndpoint().model).toBe("local/pq4a")

    // Shift+Tab cycles cleanly: Zeratul (index 0) -> PQ4A (index 1) -> Neon -> Carbon -> Helium -> Zeratul
    const step1 = session.cyclePrimaryModel()
    expect(step1.changed).toBe(true)
    expect(session.getEndpoint().model).toBe(OPENAGENTS_NEON_MODEL_ID)

    const step2 = session.cyclePrimaryModel()
    expect(step2.changed).toBe(true)
    expect(session.getEndpoint().model).toBe(OPENAGENTS_CARBON_MODEL_ID)

    const step3 = session.cyclePrimaryModel()
    expect(step3.changed).toBe(true)
    expect(session.getEndpoint().model).toBe(OPENAGENTS_HELIUM_MODEL_ID)

    const step4 = session.cyclePrimaryModel()
    expect(step4.changed).toBe(true)
    expect(session.getEndpoint().model).toBe("psionic/zeratul")
    expect(session.getEndpoint().executionStrategy).toBe("zeratul-crafted")

    const step5 = session.cyclePrimaryModel()
    expect(step5.changed).toBe(true)
    expect(session.getEndpoint().model).toBe("local/pq4a")
    expect(session.getEndpoint().executionStrategy).toBe("kv-append")
  })
})
