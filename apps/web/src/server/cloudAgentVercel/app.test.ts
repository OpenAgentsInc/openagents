import { describe, expect, it, vi } from "vitest"
import { createCloudAgentHandler } from "./app.ts"
import { clearAccountAuthCache } from "./auth.ts"
import {
  decryptVaultPayload,
  encryptVaultPayload,
  extractAuthMetadataFromTokenJson
} from "./crypto.ts"
import type { CloudSandboxController } from "./sandboxManager.ts"
import { InMemoryCloudStore } from "./store.ts"
import {
  createVercelEffectHttpHandler,
  createVercelWebHandlers,
  makeVercelHealthRouteLayer
} from "./vercelAdapter.ts"

const TEST_API_TOKEN = "oa_test_api_token_1234567890"
const TEST_VAULT_KEY = Buffer.alloc(32, 7).toString("base64")
const SAMPLE_TOKEN_JSON = JSON.stringify({
  auth_method: "oauth-business",
  id_token_email: "chris@openagents.com",
  project_id: "test-project-123",
  region: "us-central1",
  token: { access_token: "ya29.fake", refresh_token: "1//fake" }
})

function makeMockSandbox(): CloudSandboxController & {
  readonly provisionCalls: Array<{ readonly id: string; readonly prompt: string }>
  readonly steerCalls: Array<{ readonly id: string; readonly prompt: string; readonly interrupt?: boolean | undefined }>
  readonly stopCalls: Array<string>
  readonly sleepCalls: Array<string>
  readonly extendCalls: Array<string>
  readonly deleteCalls: Array<string>
} {
  const provisionCalls: Array<{ readonly id: string; readonly prompt: string }> = []
  const steerCalls: Array<{ readonly id: string; readonly prompt: string; readonly interrupt?: boolean | undefined }> = []
  const stopCalls: Array<string> = []
  const sleepCalls: Array<string> = []
  const extendCalls: Array<string> = []
  const deleteCalls: Array<string> = []

  return {
    provisionCalls,
    steerCalls,
    stopCalls,
    sleepCalls,
    extendCalls,
    deleteCalls,
    warmBaseSandbox: vi.fn(async () => ({
      sandboxName: "oa-agy-base-v1",
      snapshotId: "snap_test_123",
      agyVersion: "1.6.6",
      updatedAt: new Date().toISOString()
    })),
    provisionAgentSandbox: vi.fn(async ({ record, initialPrompt }) => {
      provisionCalls.push({ id: record.id, prompt: initialPrompt })
      return { sandboxName: record.sandboxName }
    }),
    steerAgentSandbox: vi.fn(async ({ record, prompt, interrupt }) => {
      steerCalls.push({ id: record.id, prompt, interrupt })
    }),
    stopAgentSandbox: vi.fn(async (record) => {
      stopCalls.push(record.id)
    }),
    sleepAgentSandbox: vi.fn(async (record) => {
      sleepCalls.push(record.id)
    }),
    extendAgentSandbox: vi.fn(async (record) => {
      extendCalls.push(record.id)
    }),
    getAgentSandboxDiff: vi.fn(async () => ({
      gitSummary: {
        branch: "main",
        statusShort: " M src/index.ts",
        changedFiles: 1,
        diffPreview: "+export const ok = true;",
        updatedAt: new Date().toISOString()
      },
      fullDiff: "diff --git a/src/index.ts b/src/index.ts\n+export const ok = true;"
    })),
    deleteAgentSandbox: vi.fn(async (record) => {
      deleteCalls.push(record.id)
    })
  }
}

describe("cloudAgentVercel crypto", () => {
  it("encrypts and decrypts lifted auth payload round-trip", () => {
    const meta = extractAuthMetadataFromTokenJson(SAMPLE_TOKEN_JSON, "macbook-pro")
    expect(meta.email).toBe("chris@openagents.com")
    expect(meta.projectId).toBe("test-project-123")
    const encrypted = encryptVaultPayload(SAMPLE_TOKEN_JSON, TEST_VAULT_KEY, meta)
    expect(encrypted.ciphertext).not.toContain("ya29.fake")
    const decrypted = decryptVaultPayload(encrypted, TEST_VAULT_KEY)
    expect(decrypted).toBe(SAMPLE_TOKEN_JSON)
  })
})

describe("cloudAgentVercel HTTP API", () => {
  it("lifts auth, warms snapshot, creates, syncs, steers, diffs, stops, and deletes an agent", async () => {
    const store = new InMemoryCloudStore()
    const sandbox = makeMockSandbox()
    const handler = createCloudAgentHandler({
      store,
      sandbox,
      config: {
        apiToken: TEST_API_TOKEN,
        vaultKey: TEST_VAULT_KEY,
        publicBaseUrl: "https://cloud.openagents.test"
      }
    })

    const authed = (path: string, init?: RequestInit) =>
      handler(
        new Request(`https://cloud.openagents.test${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${TEST_API_TOKEN}`,
            "Content-Type": "application/json",
            ...(init?.headers ?? {})
          }
        })
      )

    const health1 = await handler(new Request("https://cloud.openagents.test/api/health"))
    expect(health1.status).toBe(200)
    expect(await health1.json()).toMatchObject({ ok: true, authConfigured: false })

    const unauth = await handler(new Request("https://cloud.openagents.test/api/agents"))
    expect(unauth.status).toBe(401)

    const preLift = await authed("/api/agents", {
      method: "POST",
      body: JSON.stringify({ prompt: "Write hello.ts" })
    })
    expect(preLift.status).toBe(412)

    const liftRes = await authed("/api/auth/lift", {
      method: "POST",
      body: JSON.stringify({
        tokenPayloadJson: SAMPLE_TOKEN_JSON,
        sourceHost: "chris-mac"
      })
    })
    expect(liftRes.status).toBe(200)
    expect(await liftRes.json()).toMatchObject({
      ok: true,
      configured: true,
      email: "chris@openagents.com",
      projectId: "test-project-123"
    })

    const statusRes = await authed("/api/auth/status")
    const statusText = await statusRes.text()
    expect(statusText).not.toContain("ya29.fake")
    expect(JSON.parse(statusText)).toMatchObject({
      configured: true,
      email: "chris@openagents.com"
    })

    const warmRes = await authed("/api/sandbox/warm", { method: "POST" })
    expect(warmRes.status).toBe(200)
    expect(await warmRes.json()).toMatchObject({ snapshotId: "snap_test_123" })

    const createRes = await authed("/api/agents", {
      method: "POST",
      body: JSON.stringify({
        name: "My Cloud Coder",
        prompt: "Create src/hello.ts and test it",
        model: "gemini-4-neon-medium"
      })
    })
    expect(createRes.status).toBe(201)
    const createdBody = (await createRes.json()) as { readonly agent: { readonly id: string; readonly status: string } }
    const agentId = createdBody.agent.id
    expect(createdBody.agent.status).toBe("running")
    expect(sandbox.provisionCalls).toHaveLength(1)

    const autoNamedRes = await authed("/api/agents", {
      method: "POST",
      body: JSON.stringify({
        prompt: "summarize recent commits and check for any regressions in desktop",
        repoUrl: "https://github.com/OpenAgentsInc/openagents"
      })
    })
    expect(autoNamedRes.status).toBe(201)
    const autoNamedBody = (await autoNamedRes.json()) as { readonly agent: { readonly id: string; readonly name: string } }
    expect(autoNamedBody.agent.name).toBe("Summarize recent commits and check for")
    await authed(`/api/agents/${autoNamedBody.agent.id}`, { method: "DELETE" })

    const internalRecord = await store.getAgentRecord(agentId)
    expect(internalRecord).not.toBeNull()
    const syncRes = await handler(
      new Request(`https://cloud.openagents.test/api/agents/${agentId}/runner-sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalRecord!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          status: "ready",
          agyConversationId: "conv-abc-123",
          activeActivity: null,
          events: [
            { kind: "init", conversationId: "conv-abc-123", timestamp: new Date().toISOString() },
            { kind: "delta", text: "Created src/hello.ts!", timestamp: new Date().toISOString() },
            { kind: "turn_done", status: "ready", timestamp: new Date().toISOString() }
          ],
          assistantMessage: {
            id: "asst_1",
            content: "Created src/hello.ts!",
            streaming: false,
            model: "gemini-4-neon-medium"
          }
        })
      })
    )
    expect(syncRes.status).toBe(200)

    const listRes = await authed("/api/agents")
    const listBody = (await listRes.json()) as { readonly agents: ReadonlyArray<{ readonly id: string; readonly status: string }> }
    expect(listBody.agents).toHaveLength(1)
    expect(listBody.agents[0]).toMatchObject({ id: agentId, status: "ready" })

    const eventsRes = await authed(`/api/agents/${agentId}/events?after=0`)
    const eventsBody = (await eventsRes.json()) as {
      readonly events: ReadonlyArray<{ readonly seq: number; readonly kind: string }>
      readonly agent: { readonly agyConversationId: string; readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }> }
    }
    expect(eventsBody.agent.agyConversationId).toBe("conv-abc-123")
    expect(eventsBody.agent.messages).toHaveLength(2)
    expect(eventsBody.events.length).toBeGreaterThanOrEqual(5)

    const steerRes = await authed(`/api/agents/${agentId}/steer`, {
      method: "POST",
      body: JSON.stringify({ prompt: "Now add a unit test", interrupt: true })
    })
    expect(steerRes.status).toBe(200)
    expect(sandbox.steerCalls).toEqual([
      { id: agentId, prompt: "Now add a unit test", interrupt: true }
    ])

    const keepaliveRes = await handler(
      new Request(`https://cloud.openagents.test/api/agents/${agentId}/runner-sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalRecord!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "keepalive" })
      })
    )
    expect(keepaliveRes.status).toBe(200)
    expect(sandbox.extendCalls).toEqual([agentId])

    const skipSleepRes = await handler(
      new Request(`https://cloud.openagents.test/api/agents/${agentId}/runner-sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalRecord!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "idle-sleep" })
      })
    )
    expect(await skipSleepRes.json()).toMatchObject({ ok: true, slept: false })
    expect(sandbox.sleepCalls).toEqual([])

    const diffRes = await authed(`/api/agents/${agentId}/diff`)
    expect(diffRes.status).toBe(200)
    expect(await diffRes.json()).toMatchObject({
      gitSummary: { changedFiles: 1 }
    })

    const stopRes = await authed(`/api/agents/${agentId}/stop`, { method: "POST" })
    expect(stopRes.status).toBe(200)
    expect(sandbox.stopCalls).toEqual([agentId])

    const doSleepRes = await handler(
      new Request(`https://cloud.openagents.test/api/agents/${agentId}/runner-sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalRecord!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "idle-sleep" })
      })
    )
    expect(await doSleepRes.json()).toMatchObject({ ok: true, slept: true })
    expect(sandbox.sleepCalls).toEqual([agentId])

    const delRes = await authed(`/api/agents/${agentId}`, { method: "DELETE" })
    expect(delRes.status).toBe(200)
    expect(sandbox.deleteCalls).toContain(agentId)
  })

  it("supports unified /api/cloud-agents/* Vercel prefix and preserves prefix in runner-sync URL", async () => {
    const store = new InMemoryCloudStore()
    const sandbox = makeMockSandbox()
    const handler = createCloudAgentHandler({
      store,
      sandbox,
      config: {
        apiToken: TEST_API_TOKEN,
        vaultKey: TEST_VAULT_KEY,
        publicBaseUrl: "https://openagents.com"
      }
    })

    const health = await handler(new Request("https://openagents.com/api/cloud-agents/health"))
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true, service: "openagents-cloud-agent" })

    const lift = await handler(
      new Request("https://openagents.com/api/cloud-agents/auth/lift", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TEST_API_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ tokenPayloadJson: SAMPLE_TOKEN_JSON })
      })
    )
    expect(lift.status).toBe(200)

    const create = await handler(
      new Request("https://openagents.com/api/cloud-agents/agents", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TEST_API_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ prompt: "Verify unified Vercel routing" })
      })
    )
    expect(create.status).toBe(201)
    const created = (await create.json()) as { readonly agent: { readonly id: string } }
    const provCall = (sandbox.provisionAgentSandbox as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      readonly syncUrl: string
    }
    expect(provCall.syncUrl).toContain(
      `https://openagents.com/api/cloud-agents/agents/${created.agent.id}/runner-sync?scope=default`
    )

    const rec = await store.getAgentRecord(created.agent.id)
    const syncRes = await handler(
      new Request(provCall.syncUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rec!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ status: "ready", activeActivity: null })
      })
    )
    expect(syncRes.status).toBe(200)
  })

  it("enforces effect/Schema validation on untrusted request bodies (rejects malformed JSON and schema mismatches with 400)", async () => {
    const store = new InMemoryCloudStore()
    const sandbox = makeMockSandbox()
    const handler = createCloudAgentHandler({
      store,
      sandbox,
      config: {
        apiToken: TEST_API_TOKEN,
        vaultKey: TEST_VAULT_KEY,
        publicBaseUrl: "https://openagents.com"
      }
    })

    const authed = (path: string, rawBody: string) =>
      handler(
        new Request(`https://openagents.com${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_API_TOKEN}`,
            "Content-Type": "application/json"
          },
          body: rawBody
        })
      )

    // Invalid JSON syntax -> 400 invalid_json
    const badJson = await authed("/api/cloud-agents/agents", "{not valid json")
    expect(badJson.status).toBe(400)
    expect(await badJson.json()).toMatchObject({ code: "invalid_json" })

    // Missing tokenPayloadJson -> 400 schema_mismatch
    const badLift = await authed("/api/cloud-agents/auth/lift", JSON.stringify({ sourceHost: "mac" }))
    expect(badLift.status).toBe(400)
    expect(await badLift.json()).toMatchObject({ code: "schema_mismatch" })

    // Non-string prompt -> 400 schema_mismatch
    const badCreateType = await authed("/api/cloud-agents/agents", JSON.stringify({ prompt: 12345 }))
    expect(badCreateType.status).toBe(400)
    expect(await badCreateType.json()).toMatchObject({ code: "schema_mismatch" })

    // Blank whitespace prompt -> 400 schema_mismatch
    const blankPrompt = await authed("/api/cloud-agents/agents", JSON.stringify({ prompt: "   " }))
    expect(blankPrompt.status).toBe(400)
    expect(await blankPrompt.json()).toMatchObject({ code: "schema_mismatch" })

    // Lift auth & create valid agent, then verify steer & runner-sync schema enforcement
    await authed("/api/cloud-agents/auth/lift", JSON.stringify({ tokenPayloadJson: SAMPLE_TOKEN_JSON }))
    const createOk = await authed("/api/cloud-agents/agents", JSON.stringify({ prompt: "Run check" }))
    expect(createOk.status).toBe(201)
    const { agent } = (await createOk.json()) as { readonly agent: { readonly id: string } }

    // Steer with invalid boolean type for interrupt -> 400 schema_mismatch
    const badSteer = await authed(
      `/api/cloud-agents/agents/${agent.id}/steer`,
      JSON.stringify({ prompt: "Continue", interrupt: "yes" })
    )
    expect(badSteer.status).toBe(400)
    expect(await badSteer.json()).toMatchObject({ code: "schema_mismatch" })

    // Runner sync with invalid status literal -> 400 schema_mismatch
    const rec = await store.getAgentRecord(agent.id)
    const badSync = await handler(
      new Request(`https://openagents.com/api/cloud-agents/agents/${agent.id}/runner-sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rec!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ status: "bogus_state" })
      })
    )
    expect(badSync.status).toBe(400)
    expect(await badSync.json()).toMatchObject({ code: "schema_mismatch" })
  })

  it("authenticates OpenAgents account Bearer tokens and isolates Cloud Agents per account", async () => {
    clearAccountAuthCache()
    const store = new InMemoryCloudStore()
    const sandbox = makeMockSandbox()
    const authFetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authHeader =
        (init?.headers as Record<string, string> | undefined)?.Authorization ?? ""
      if (authHeader === "Bearer oa_owner_workos_token") {
        return new Response(
          JSON.stringify({
            principal: { accountId: "acct_chris", email: "chris@openagents.com" }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      if (authHeader === "Bearer oa_alice_workos_token") {
        return new Response(
          JSON.stringify({
            principal: { accountId: "acct_alice", email: "alice@example.com" }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
    }) as unknown as typeof fetch

    const handler = createCloudAgentHandler({
      store,
      sandbox,
      config: {
        apiToken: TEST_API_TOKEN,
        vaultKey: TEST_VAULT_KEY,
        publicBaseUrl: "https://cloud.openagents.test",
        ownerEmail: "chris@openagents.com",
        openAgentsOrigin: "https://openagents.test",
        authFetchImpl
      }
    })

    const callAs = (token: string, path: string, init?: RequestInit) =>
      handler(
        new Request(`https://cloud.openagents.test${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            ...(init?.headers ?? {})
          }
        })
      )

    const badRes = await callAs("oa_invalid_token", "/api/agents")
    expect(badRes.status).toBe(401)

    const liftOwner = await callAs(TEST_API_TOKEN, "/api/auth/lift", {
      method: "POST",
      body: JSON.stringify({ tokenPayloadJson: SAMPLE_TOKEN_JSON, sourceHost: "chris-mac" })
    })
    expect(liftOwner.status).toBe(200)

    const ownerAuthStatus = await callAs("oa_owner_workos_token", "/api/auth/status")
    expect(ownerAuthStatus.status).toBe(200)
    expect(await ownerAuthStatus.json()).toMatchObject({
      configured: true,
      email: "chris@openagents.com"
    })

    const ownerCreate = await callAs("oa_owner_workos_token", "/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "Owner Agent", prompt: "Audit codebase" })
    })
    expect(ownerCreate.status).toBe(201)
    const ownerAgentId = ((await ownerCreate.json()) as { readonly agent: { readonly id: string } }).agent.id

    const aliceAuthStatus = await callAs("oa_alice_workos_token", "/api/auth/status")
    expect(aliceAuthStatus.status).toBe(200)
    expect(await aliceAuthStatus.json()).toMatchObject({ configured: false })

    const aliceList1 = await callAs("oa_alice_workos_token", "/api/agents")
    expect(aliceList1.status).toBe(200)
    expect(((await aliceList1.json()) as { readonly agents: ReadonlyArray<unknown> }).agents).toHaveLength(0)

    const aliceReadOwner = await callAs("oa_alice_workos_token", `/api/agents/${ownerAgentId}`)
    expect(aliceReadOwner.status).toBe(404)

    const aliceTokenJson = JSON.stringify({
      auth_method: "oauth-business",
      id_token_email: "alice@example.com",
      project_id: "alice-proj",
      token: { access_token: "ya29.alice", refresh_token: "1//alice" }
    })
    const liftAlice = await callAs("oa_alice_workos_token", "/api/auth/lift", {
      method: "POST",
      body: JSON.stringify({ tokenPayloadJson: aliceTokenJson, sourceHost: "alice-mac" })
    })
    expect(liftAlice.status).toBe(200)

    const aliceCreate = await callAs("oa_alice_workos_token", "/api/agents", {
      method: "POST",
      body: JSON.stringify({ name: "Alice Agent", prompt: "Build feature X" })
    })
    expect(aliceCreate.status).toBe(201)
    const aliceAgentId = ((await aliceCreate.json()) as { readonly agent: { readonly id: string } }).agent.id

    const ownerList = (await (await callAs("oa_owner_workos_token", "/api/agents")).json()) as {
      readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string }>
    }
    expect(ownerList.agents.map((a) => a.id)).toEqual([ownerAgentId])

    const aliceList2 = (await (await callAs("oa_alice_workos_token", "/api/agents")).json()) as {
      readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string }>
    }
    expect(aliceList2.agents.map((a) => a.id)).toEqual([aliceAgentId])

    const provCall = (sandbox.provisionAgentSandbox as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => (c[0] as { readonly record?: { readonly id?: string } } | undefined)?.record?.id === aliceAgentId
    )
    expect(provCall).toBeDefined()
    const aliceSyncUrl = (provCall![0] as { readonly syncUrl: string }).syncUrl
    expect(aliceSyncUrl).toContain("?scope=u_acct_alice_")
    const aliceRec = await store.getAgentRecord(
      aliceAgentId,
      new URL(aliceSyncUrl).searchParams.get("scope")!
    )
    expect(aliceRec).not.toBeNull()

    const syncAliceRes = await handler(
      new Request(aliceSyncUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${aliceRec!.runnerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          status: "ready",
          assistantMessage: {
            id: "asst_alice_1",
            content: "Feature X is ready!",
            streaming: false,
            model: "gemini-4-neon-medium"
          }
        })
      })
    )
    expect(syncAliceRes.status).toBe(200)

    const aliceDetail = (
      await (await callAs("oa_alice_workos_token", `/api/agents/${aliceAgentId}`)).json()
    ) as { readonly agent: { readonly status: string; readonly messages: ReadonlyArray<{ readonly content: string }> } }
    expect(aliceDetail.agent.status).toBe("ready")
    expect(aliceDetail.agent.messages.at(-1)?.content).toBe("Feature X is ready!")
  })
})

describe("cloudAgentVercel boutique Effect Vercel adapter", () => {
  it("executes a standard effect/http HttpRouter layer as a Vercel Web Request/Response handler", async () => {
    const routesLayer = makeVercelHealthRouteLayer({
      path: "/api/cloud-agents/ping",
      service: "openagents-web-vercel",
      version: "phase-2c"
    })
    const vercel = createVercelEffectHttpHandler(routesLayer)
    try {
      const res = await vercel.GET(new Request("https://openagents.com/api/cloud-agents/ping"))
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        ok: true,
        service: "openagents-web-vercel",
        version: "phase-2c",
        runtime: "vercel-fluid-compute"
      })
    } finally {
      await vercel.dispose()
    }
  })

  it("wraps createCloudAgentHandler into Vercel named HTTP verb exports", async () => {
    const store = new InMemoryCloudStore()
    const sandbox = makeMockSandbox()
    const handlers = createVercelWebHandlers(() =>
      createCloudAgentHandler({
        store,
        sandbox,
        config: {
          apiToken: TEST_API_TOKEN,
          vaultKey: TEST_VAULT_KEY
        }
      })
    )
    const res = await handlers.GET(new Request("https://openagents.com/api/cloud-agents/health"))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, service: "openagents-cloud-agent" })
  })
})
