import { assert, describe, it } from "@effect/vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "openapi-contract-test-secret-32-bytes!!"

interface JsonSchemaObject {
  readonly type?: string | ReadonlyArray<string>
  readonly required?: ReadonlyArray<string>
  readonly properties?: Record<string, JsonSchemaObject>
  readonly items?: JsonSchemaObject
  readonly oneOf?: ReadonlyArray<JsonSchemaObject>
  readonly $ref?: string
}

const resolveRef = (
  schemas: Record<string, JsonSchemaObject>,
  schema: JsonSchemaObject
): JsonSchemaObject => {
  if (!schema.$ref) return schema
  const prefix = "#/components/schemas/"
  assert.isTrue(schema.$ref.startsWith(prefix), `Unsupported $ref: ${schema.$ref}`)
  const name = schema.$ref.slice(prefix.length)
  const target = schemas[name]
  assert.isDefined(target, `Missing schema component ${name}`)
  return target!
}

const assertMatchesOpenApiObject = (
  label: string,
  value: unknown,
  rawSchema: JsonSchemaObject,
  schemas: Record<string, JsonSchemaObject>
) => {
  const schema = resolveRef(schemas, rawSchema)
  assert.isObject(value, `${label} must be an object`)
  assert.isFalse(Array.isArray(value), `${label} must not be an array`)
  const rec = value as Record<string, unknown>

  for (const reqKey of schema.required ?? []) {
    assert.isTrue(
      Object.prototype.hasOwnProperty.call(rec, reqKey),
      `${label} missing required OpenAPI field "${reqKey}"`
    )
  }

  const declaredProps = schema.properties ?? {}
  for (const actualKey of Object.keys(rec)) {
    assert.isTrue(
      Object.prototype.hasOwnProperty.call(declaredProps, actualKey),
      `${label} returned undocumented field "${actualKey}" not declared in OpenAPI schema`
    )
  }
}

const makeContractApp = () => {
  const auth = Auth.make({
    mode: "required",
    sessionSecret: TEST_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })
  const baseServices = Layer.mergeAll(
    Layer.succeed(Auth, auth),
    Layer.succeed(SyncTokenService, SyncTokenService.makeEphemeral()),
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    WorkspaceService.layerFromEnv
  )
  const coreServices = SessionHub.layer.pipe(Layer.provideMerge(baseServices))
  const appLayer = Layer.mergeAll(AgentReadyRoutes, ApiRoutes).pipe(
    Layer.provide(coreServices),
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(appLayer)
}

describe("Issue #14232: OpenAPI Contract Drift, /api/auth/refresh RFC 9457, security.txt & /ask RateLimit", () => {
  it("validates live /api/health, /api/auth/me, /api/v1/conversations, and /api/v1/usage/summary against /openapi.json", async () => {
    const { handler, dispose } = makeContractApp()
    try {
      const openApiRes = await handler(new Request("https://openagents.com/openapi.json"))
      assert.strictEqual(openApiRes.status, 200)
      const spec = (await openApiRes.json()) as {
        paths: Record<string, Record<string, { operationId?: string; description?: string }>>
        components: { schemas: Record<string, JsonSchemaObject> }
      }
      const schemas = spec.components.schemas

      // All newly documented live paths exist with unique operationIds
      for (const requiredPath of [
        "/api/health",
        "/api/auth/me",
        "/api/auth/refresh",
        "/api/auth/logout",
        "/api/auth/revoke",
        "/api/auth/workos/magic/start",
        "/api/auth/workos/magic/verify",
        "/api/auth/workos/exchange",
        "/api/v1/conversations",
        "/api/v1/usage/summary",
        "/api/credits/status",
        "/api/workspace/tree",
        "/api/briefings",
        "/ask"
      ]) {
        assert.isDefined(spec.paths[requiredPath], `OpenAPI missing path ${requiredPath}`)
      }
      assert.isUndefined(spec.paths["/api/credits/claim"], "OpenAPI must not advertise disabled /api/credits/claim")
      assert.isDefined(spec.paths["/ask"]?.["get"])
      assert.isDefined(spec.paths["/ask"]?.["post"])

      // Stale fields must be gone from OpenAPI schemas
      const healthProps = schemas["HealthResponse"]!.properties!
      assert.isUndefined(healthProps["storageMode"])
      assert.isUndefined(healthProps["backendMode"])
      assert.isUndefined(healthProps["activeSessions"])

      const convProps = schemas["ConversationSummary"]!.properties!
      assert.isUndefined(convProps["model"])
      assert.isUndefined(convProps["updatedAt"])

      const authMeProps = schemas["AuthMeResponse"]!.properties!
      assert.isUndefined(authMeProps["authRequired"])
      assert.isUndefined(authMeProps["email"])
      assert.isUndefined(authMeProps["label"])

      // 1. Live unauthenticated GET /api/health matches HealthResponse exactly
      const healthRes = await handler(new Request("https://openagents.com/api/health"))
      assert.strictEqual(healthRes.status, 200)
      const healthBody = await healthRes.json()
      assertMatchesOpenApiObject("GET /api/health", healthBody, schemas["HealthResponse"]!, schemas)

      // 2. Live unauthenticated GET /api/auth/me matches AuthMeResponse exactly
      const unauthMeRes = await handler(new Request("https://openagents.com/api/auth/me"))
      assert.strictEqual(unauthMeRes.status, 200)
      const unauthMeBody = await unauthMeRes.json()
      assertMatchesOpenApiObject(
        "GET /api/auth/me (unauthenticated)",
        unauthMeBody,
        schemas["AuthMeResponse"]!,
        schemas
      )

      // 3. Live authenticated GET /api/auth/me matches AuthMeResponse + AuthPrincipal + GitHubConnectionSummary
      const accessToken = signNativeAccessToken(
        {
          accountId: "wos_user_contract_1",
          kind: "person",
          label: "Contract User",
          sessionId: "ses_contract_1",
          workosUserId: "user_contract_1",
          email: "contract@openagents.com"
        },
        TEST_SECRET
      )
      const authMeRes = await handler(
        new Request("https://openagents.com/api/auth/me", {
          headers: { authorization: `Bearer ${accessToken}` }
        })
      )
      assert.strictEqual(authMeRes.status, 200)
      const authMeBody = (await authMeRes.json()) as Record<string, unknown>
      assertMatchesOpenApiObject(
        "GET /api/auth/me (authenticated)",
        authMeBody,
        schemas["AuthMeResponse"]!,
        schemas
      )
      assertMatchesOpenApiObject(
        "GET /api/auth/me.principal",
        authMeBody["principal"],
        schemas["AuthPrincipal"]!,
        schemas
      )
      assertMatchesOpenApiObject(
        "GET /api/auth/me.github",
        authMeBody["github"],
        schemas["GitHubConnectionSummary"]!,
        schemas
      )
      assertMatchesOpenApiObject(
        "GET /api/auth/me.credits",
        authMeBody["credits"],
        schemas["AuthMeCreditsSummary"]!,
        schemas
      )

      // 4. Live POST + GET /api/v1/conversations matches ConversationDetailResponse / ConversationListResponse / ConversationSummary
      const createRes = await handler(
        new Request("https://openagents.com/api/v1/conversations", {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ title: "OpenAPI Contract Thread" })
        })
      )
      assert.strictEqual(createRes.status, 201)
      const createdBody = (await createRes.json()) as {
        schema: string
        conversation: Record<string, unknown>
      }
      assertMatchesOpenApiObject(
        "POST /api/v1/conversations",
        createdBody,
        schemas["ConversationDetailResponse"]!,
        schemas
      )
      assertMatchesOpenApiObject(
        "POST /api/v1/conversations.conversation",
        createdBody.conversation,
        schemas["ConversationSummary"]!,
        schemas
      )

      const listRes = await handler(
        new Request("https://openagents.com/api/v1/conversations", {
          headers: { authorization: `Bearer ${accessToken}` }
        })
      )
      assert.strictEqual(listRes.status, 200)
      const listBody = (await listRes.json()) as {
        schema: string
        conversations: Array<Record<string, unknown>>
      }
      assertMatchesOpenApiObject(
        "GET /api/v1/conversations",
        listBody,
        schemas["ConversationListResponse"]!,
        schemas
      )
      assert.strictEqual(listBody.conversations.length, 1)
      assertMatchesOpenApiObject(
        "GET /api/v1/conversations[0]",
        listBody.conversations[0],
        schemas["ConversationSummary"]!,
        schemas
      )

      // 5. Live GET /api/v1/usage/summary matches UsageSummaryResponse
      const usageRes = await handler(
        new Request("https://openagents.com/api/v1/usage/summary", {
          headers: { authorization: `Bearer ${accessToken}` }
        })
      )
      assert.strictEqual(usageRes.status, 200)
      const usageBody = await usageRes.json()
      assertMatchesOpenApiObject(
        "GET /api/v1/usage/summary",
        usageBody,
        schemas["UsageSummaryResponse"]!,
        schemas
      )
    } finally {
      await dispose()
    }
  })

  it("returns clean RFC 9457 application/problem+json on malformed POST /api/auth/refresh with zero SchemaError leak", async () => {
    const { handler, dispose } = makeContractApp()
    try {
      for (const rawBody of [
        "{}",
        JSON.stringify({ refresh_token: "" }),
        JSON.stringify({ refresh_token: "   " }),
        JSON.stringify({ refresh_token: 42 }),
        "not-valid-json"
      ]) {
        const res = await handler(
          new Request("https://openagents.com/api/auth/refresh", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: rawBody
          })
        )
        assert.strictEqual(res.status, 400)
        assert.include(res.headers.get("content-type") ?? "", "application/problem+json")
        const text = await res.text()
        assert.notInclude(text, "SchemaError")
        assert.notInclude(text, "Missing key")
        const body = JSON.parse(text) as Record<string, unknown>
        assert.strictEqual(body["type"], "https://openagents.com/docs/api#errors")
        assert.strictEqual(body["title"], "Invalid request")
        assert.strictEqual(body["status"], 400)
        assert.strictEqual(body["code"], "invalid_request")
        assert.isString(body["detail"])
        assert.strictEqual(body["instance"], "https://openagents.com/api/auth/refresh")
        assert.isString(body["resolution"])
      }
    } finally {
      await dispose()
    }
  })

  it("serves RFC 9116 /.well-known/security.txt and /security.txt", async () => {
    const { handler, dispose } = makeContractApp()
    try {
      for (const path of ["/.well-known/security.txt", "/security.txt"]) {
        const res = await handler(new Request(`https://openagents.com${path}`))
        assert.strictEqual(res.status, 200)
        assert.include(res.headers.get("content-type") ?? "", "text/plain")
        const text = await res.text()
        assert.include(text, "Contact: mailto:security@openagents.com")
        assert.include(
          text,
          "Contact: https://github.com/OpenAgentsInc/openagents/security/advisories/new"
        )
        assert.include(text, "Preferred-Languages: en")
        assert.include(text, "Canonical: https://openagents.com/.well-known/security.txt")
        assert.include(text, "Expires: 2027-12-01T00:00:00.000Z")
      }
    } finally {
      await dispose()
    }
  })

  it("emits live IETF RateLimit headers and enforces 429 Problem Details on GET /ask and POST /ask", async () => {
    const { handler, dispose } = makeContractApp()
    try {
      const getAsk1 = await handler(
        new Request("https://openagents.com/ask?query=MCP", {
          headers: { "x-forwarded-for": "198.51.100.77" }
        })
      )
      assert.strictEqual(getAsk1.status, 200)
      assert.strictEqual(getAsk1.headers.get("ratelimit-policy"), '"public-ask";q=60;w=60')
      assert.strictEqual(getAsk1.headers.get("ratelimit-limit"), "60")
      assert.strictEqual(getAsk1.headers.get("ratelimit-remaining"), "59")
      assert.isAbove(Number(getAsk1.headers.get("ratelimit-reset")), 0)

      const postAsk2 = await handler(
        new Request("https://openagents.com/ask", {
          method: "POST",
          headers: {
            "x-forwarded-for": "198.51.100.77",
            "content-type": "application/json"
          },
          body: JSON.stringify({ query: { text: "What is OpenAgents?" } })
        })
      )
      assert.strictEqual(postAsk2.status, 200)
      assert.strictEqual(postAsk2.headers.get("ratelimit-remaining"), "58")

      // Exhaust remaining 58 requests -> 61st returns 429 Problem Details + Retry-After
      for (let i = 0; i < 58; i++) {
        const r = await handler(
          new Request("https://openagents.com/ask?query=docs", {
            headers: { "x-forwarded-for": "198.51.100.77" }
          })
        )
        assert.strictEqual(r.status, 200)
      }
      const blocked = await handler(
        new Request("https://openagents.com/ask?query=docs", {
          headers: { "x-forwarded-for": "198.51.100.77" }
        })
      )
      assert.strictEqual(blocked.status, 429)
      assert.include(blocked.headers.get("content-type") ?? "", "application/problem+json")
      assert.strictEqual(blocked.headers.get("ratelimit-remaining"), "0")
      assert.isAbove(Number(blocked.headers.get("retry-after")), 0)
    } finally {
      await dispose()
    }
  })
})
