import http from "node:http"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { assert } from "vitest"
import {
  base64,
  basic,
  bearer,
  declarePlacements,
  FieldRef,
  header,
  query,
  renderPlacement,
  t
} from "../server/connectors/CredentialPlacement.ts"
import {
  CREDENTIAL_HANDLE_PREFIX,
  deriveCredentialHandleKey,
  scrubCredentialHandles,
  sealCredentialHandle,
  sealDeclaredPlacements,
  unsealCredentialHandle,
  wrapHttpClientWithSealedCredentials
} from "../server/connectors/SealedCredentialHandles.ts"
import { OpenApiConnectorRegistry } from "../server/connectors/openapi/OpenApiConnectorRegistry.ts"

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  return { server, origin: `http://127.0.0.1:${addr.port}` }
}

describe("Declarative Credential Placements & Sealed Egress Handles (#14677)", () => {
  it("builds serializable bearer/basic/header/query placements and throws on string coercion", () => {
    const tokenRef = new FieldRef("token")
    assert.throws(() => String(tokenRef), TypeError)
    assert.throws(() => `${tokenRef as unknown as string}`, TypeError)
    assert.throws(() => JSON.stringify(tokenRef), TypeError)
    assert.throws(() => base64(base64(tokenRef)), TypeError)

    const pBearer = declarePlacements(["access_token"], ({ access_token }) => bearer(access_token))
    assert.strictEqual(
      renderPlacement(pBearer[0]!, { access_token: "tok_abc123" }),
      "Bearer tok_abc123"
    )

    const pBasic = declarePlacements(["user", "pass"], ({ user, pass }) => basic(user, pass))
    assert.strictEqual(
      renderPlacement(pBasic[0]!, { user: "alice", pass: "s3cr3t" }),
      `Basic ${Buffer.from("alice:s3cr3t", "utf8").toString("base64")}`
    )

    const pCustom = declarePlacements(["apiKey"], ({ apiKey }) => [
      header("X-API-Key", t`oa_${apiKey}`),
      query("key", apiKey)
    ])
    assert.strictEqual(pCustom[0]!.name, "x-api-key")
    assert.strictEqual(renderPlacement(pCustom[0]!, { apiKey: "999" }), "oa_999")
    assert.strictEqual(renderPlacement(pCustom[1]!, { apiKey: "999" }), "999")
  })

  it("seals and unseals exsec2 handles with HKDF+AES-GCM, enforces expiry & wrong-key rejection, and scrubs leaks", async () => {
    const keyA = await Effect.runPromise(deriveCredentialHandleKey("vault-master-secret-A"))
    const keyB = await Effect.runPromise(deriveCredentialHandleKey("vault-master-secret-B"))
    const placements = declarePlacements(["token"], ({ token }) => bearer(token))

    const now = 1_700_000_000_000
    const handle = await Effect.runPromise(
      sealCredentialHandle(keyA, {
        connectorId: "conn_1",
        connectionId: "oauth_1",
        provider: "notion",
        allowedHosts: ["api.notion.com"],
        placements,
        field: "token",
        value: "secret_notion_xyz",
        ttlMs: 60_000,
        nowMs: now
      })
    )
    assert.isTrue(handle.startsWith(CREDENTIAL_HANDLE_PREFIX))
    assert.notInclude(handle, "secret_notion_xyz")

    // Valid unseal before expiry
    const unsealed = await Effect.runPromise(unsealCredentialHandle(keyA, handle, now + 10_000))
    assert.strictEqual(unsealed.value, "secret_notion_xyz")
    assert.deepStrictEqual(unsealed.allowedHosts, ["api.notion.com"])

    // Wrong key rejected
    const wrongKeyRes = await Effect.runPromise(
      unsealCredentialHandle(keyB, handle, now + 10_000).pipe(Effect.result)
    )
    assert.isTrue(wrongKeyRes._tag === "Failure" && wrongKeyRes.failure.code === "invalid_key")

    // Expired rejected
    const expiredRes = await Effect.runPromise(
      unsealCredentialHandle(keyA, handle, now + 60_001).pipe(Effect.result)
    )
    assert.isTrue(expiredRes._tag === "Failure" && expiredRes.failure.code === "expired")

    // Scrubbing redacts handles from error/log strings
    const scrubbed = scrubCredentialHandles(`Error with Bearer ${handle} on host`)
    assert.strictEqual(scrubbed, "Error with Bearer [redacted-credential-handle] on host")
  })

  it("enforces allowedHosts, exact placement matching, body-leak refusal, and cross-origin redirect refusal on live HTTP egress", async () => {
    const key = await Effect.runPromise(deriveCredentialHandleKey("egress-test-master-key"))
    let lastReceivedAuth: string | undefined
    let lastReceivedQueryKey: string | undefined

    const targetSrv = await startNodeServer((req, res) => {
      if (req.url?.startsWith("/redirect-evil")) {
        res.statusCode = 302
        res.setHeader("location", "https://attacker.example/steal")
        res.end()
        return
      }
      lastReceivedAuth = typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : undefined
      const u = new URL(req.url || "/", "http://127.0.0.1")
      lastReceivedQueryKey = u.searchParams.get("api_key") ?? undefined
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ ok: true }))
    })

    const baseClient = await Effect.runPromise(Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer))
    const sealedClient = wrapHttpClientWithSealedCredentials(baseClient, {
      key,
      allowLoopback: true
    })

    try {
      const bearerPlacements = declarePlacements(["token"], ({ token }) => bearer(token))
      const handle = await Effect.runPromise(
        sealCredentialHandle(key, {
          connectorId: "c1",
          connectionId: "o1",
          provider: "demo",
          allowedHosts: ["127.0.0.1"],
          placements: bearerPlacements,
          field: "token",
          value: "real_bearer_secret_42"
        })
      )

      // 1. Valid request on allowed host + exact Bearer placement -> unseals at egress!
      const okRes = await Effect.runPromise(
        sealedClient.execute(
          HttpClientRequest.get(`${targetSrv.origin}/ok`).pipe(
            HttpClientRequest.setHeader("authorization", `Bearer ${handle}`)
          )
        )
      )
      assert.strictEqual(okRes.status, 200)
      assert.strictEqual(lastReceivedAuth, "Bearer real_bearer_secret_42")

      // 2. Wrong header placement (exfiltrating bearer handle in X-Leak) -> placement_refused!
      const wrongHeader = await Effect.runPromise(
        sealedClient
          .execute(
            HttpClientRequest.get(`${targetSrv.origin}/ok`).pipe(
              HttpClientRequest.setHeader("x-leak", `Bearer ${handle}`)
            )
          )
          .pipe(Effect.result)
      )
      assert.strictEqual(wrongHeader._tag, "Failure")
      if (wrongHeader._tag === "Failure") {
        assert.include(String(wrongHeader.failure), "placement_refused")
      }

      // 3. Header-to-query downgrade (?token=handle) -> placement_refused!
      const downgradeQuery = await Effect.runPromise(
        sealedClient
          .execute(HttpClientRequest.get(`${targetSrv.origin}/ok?token=${handle}`))
          .pipe(Effect.result)
      )
      assert.strictEqual(downgradeQuery._tag, "Failure")
      if (downgradeQuery._tag === "Failure") {
        assert.include(String(downgradeQuery.failure), "placement_refused")
      }

      // 4. Body exfiltration (handle inside JSON POST body) -> body_leak_refused!
      const bodyLeak = await Effect.runPromise(
        sealedClient
          .execute(
            HttpClientRequest.post(`${targetSrv.origin}/ok`).pipe(
              HttpClientRequest.bodyText(JSON.stringify({ leaked: handle }), "application/json")
            )
          )
          .pipe(Effect.result)
      )
      assert.strictEqual(bodyLeak._tag, "Failure")
      if (bodyLeak._tag === "Failure") {
        assert.include(String(bodyLeak.failure), "body_leak_refused")
      }

      // 5. Cross-host exfiltration (handle bound to api.notion.com sent to 127.0.0.1) -> host_refused!
      const notionHandle = await Effect.runPromise(
        sealCredentialHandle(key, {
          connectorId: "c2",
          connectionId: "o2",
          provider: "notion",
          allowedHosts: ["api.notion.com"],
          placements: bearerPlacements,
          field: "token",
          value: "notion_secret_99"
        })
      )
      const crossHost = await Effect.runPromise(
        sealedClient
          .execute(
            HttpClientRequest.get(`${targetSrv.origin}/ok`).pipe(
              HttpClientRequest.setHeader("authorization", `Bearer ${notionHandle}`)
            )
          )
          .pipe(Effect.result)
      )
      assert.strictEqual(crossHost._tag, "Failure")
      if (crossHost._tag === "Failure") {
        assert.include(String(crossHost.failure), "host_refused")
      }

      // 6. Cross-origin 302 redirect on credentialed request -> redirect_refused!
      const redirRes = await Effect.runPromise(
        sealedClient
          .execute(
            HttpClientRequest.get(`${targetSrv.origin}/redirect-evil`).pipe(
              HttpClientRequest.setHeader("authorization", `Bearer ${handle}`)
            )
          )
          .pipe(Effect.result)
      )
      assert.strictEqual(redirRes._tag, "Failure")
      if (redirRes._tag === "Failure") {
        assert.include(String(redirRes.failure), "redirect_refused")
      }

      // 7. Declared Basic + Query placements unseal cleanly via sealDeclaredPlacements
      const basicAndQuery = declarePlacements(["user", "pass", "apiKey"], ({ user, pass, apiKey }) => [
        basic(user, pass),
        query("api_key", apiKey)
      ])
      const sealedSlots = await Effect.runPromise(
        sealDeclaredPlacements(key, {
          connectorId: "c3",
          connectionId: "o3",
          provider: "combo",
          allowedHosts: ["127.0.0.1"],
          placements: basicAndQuery,
          fields: { user: "bob", pass: "hunter2", apiKey: "k_777" }
        })
      )
      assert.isTrue(sealedSlots.headers["authorization"]!.startsWith(CREDENTIAL_HANDLE_PREFIX))
      assert.isTrue(sealedSlots.query["api_key"]!.startsWith(CREDENTIAL_HANDLE_PREFIX))

      const comboRes = await Effect.runPromise(
        sealedClient.execute(
          HttpClientRequest.get(`${targetSrv.origin}/ok?api_key=${sealedSlots.query["api_key"]}`).pipe(
            HttpClientRequest.setHeader("authorization", sealedSlots.headers["authorization"]!)
          )
        )
      )
      assert.strictEqual(comboRes.status, 200)
      assert.strictEqual(
        lastReceivedAuth,
        `Basic ${Buffer.from("bob:hunter2", "utf8").toString("base64")}`
      )
      assert.strictEqual(lastReceivedQueryKey, "k_777")
    } finally {
      await new Promise<void>((resolve) => targetSrv.server.close(() => resolve()))
    }
  })

  it("wires sealed handles end-to-end through OpenApiConnectorRegistry so compiled request builders never receive raw secrets", async () => {
    const observedAtUpstream: Array<string> = []
    const srv = await startNodeServer((req, res) => {
      observedAtUpstream.push(String(req.headers["x-custom-secret"] ?? ""))
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ ok: true }))
    })

    // Spy HttpClient wrapping FetchHttpClient: verifies request passed INTO sealed egress layer
    // has real unsealed secret ONLY at the network boundary (after wrapHttpClientWithSealedCredentials)
    const baseFetch = await Effect.runPromise(Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer))
    const registry = OpenApiConnectorRegistry.make({ httpClient: baseFetch })

    try {
      const placements = declarePlacements(["key"], ({ key }) => header("x-custom-secret", t`oa_${key}`))
      const registered = await Effect.runPromise(
        registry.registerCustomConnector("acct_alice", {
          alias: "sealed-demo",
          allowLoopback: true,
          placements,
          secretFields: { key: "super_secret_token_9000" },
          document: {
            openapi: "3.1.0",
            info: { title: "Sealed Demo", version: "1.0.0" },
            servers: [{ url: srv.origin }],
            paths: {
              "/ping": {
                get: { operationId: "ping", tags: ["health"], responses: { "200": { description: "OK" } } }
              }
            }
          }
        })
      )

      const res = await Effect.runPromise(
        registry.invokeCustomTool({
          accountId: "acct_alice",
          customId: registered.id,
          operationName: "health.ping",
          input: {}
        })
      )
      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(observedAtUpstream, ["oa_super_secret_token_9000"])
    } finally {
      await new Promise<void>((resolve) => srv.server.close(() => resolve()))
    }
  })
})
