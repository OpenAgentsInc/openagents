import http from "node:http"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Exit, Layer, Schema } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import {
  buildMcpAppCsp,
  buildMcpAppInitializeResponse,
  extractMcpAppUiMeta,
  MCP_APP_MIME_TYPE,
  MCP_APPS_EXTENSION_ID,
  OPENAGENTS_STATUS_APP_URI,
  parseMcpAppBridgeMessage,
  prepareSandboxedMcpAppHtml
} from "../mcp/ext/Apps.ts"
import {
  buildElicitationInputResponse,
  makeElicitationCompleteNotification,
  McpElicitationCoordinator,
  parseInputRequiredRequests,
  validateElicitationFormContent
} from "../mcp/ext/Elicitation.ts"
import {
  MCP_EVENTS_EXTENSION_ID,
  McpEvents,
  signWebhookPayload,
  validateWebhookUrl,
  verifyWebhookSignature
} from "../mcp/ext/Events.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import {
  createDpopProof,
  generateDpopKeyPair,
  ID_JAG_TOKEN_TYPE,
  JWT_BEARER_CLIENT_ASSERTION_TYPE,
  JWT_BEARER_GRANT_TYPE,
  requestClientCredentialsToken,
  runEnterpriseManagedAuth,
  TOKEN_EXCHANGE_GRANT_TYPE,
  verifyDpopProof
} from "../mcp/OAuthExtensions.ts"
import { ALL_MCP_SCOPES, signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { MCP_REQUEST_STATE_EXPIRED_CODE, McpRequestState } from "../mcp/RequestState.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { McpAppFrame } from "@openagentsinc/ui/ai"
import { McpElicitationCard } from "@openagentsinc/ui/ai"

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

const readHttpBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks).toString("utf8")
}

describe("Phase 3: MCP 2026-07-28 Full Extensions (Elicitation, Apps, Events, M2M, Enterprise ID-JAG, DPoP & Effect UI)", () => {
  it.effect("ElicitationCoordinator seals/resumes form & URL-mode MRTR elicitation with validation and single-use replay rejection", () =>
    Effect.gen(function*() {
      const coord = yield* McpElicitationCoordinator
      const StateSchema = Schema.Struct({
        deployTarget: Schema.String,
        step: Schema.Number
      })
      const requestedSchema = {
        type: "object" as const,
        required: ["environment", "replicas"],
        properties: {
          environment: {
            type: "string" as const,
            title: "Environment",
            enum: ["staging", "production"]
          },
          replicas: {
            type: "integer" as const,
            title: "Replicas",
            minimum: 1,
            maximum: 10
          },
          dryRun: {
            type: "boolean" as const,
            title: "Dry run",
            default: false
          }
        }
      }
      const binding = { accountId: "acct_alice", toolName: "deploy_service" }

      // 1. Pause for Form Elicitation
      const paused = yield* coord.pauseForForm({
        binding,
        state: { deployTarget: "api", step: 1 },
        message: "Confirm deployment parameters",
        requestedSchema
      })
      assert.strictEqual(paused.resultType, "input_required")
      const parsedReqs = parseInputRequiredRequests(paused.inputRequests)
      assert.strictEqual(parsedReqs.length, 1)
      assert.strictEqual(parsedReqs[0]!.kind, "elicitation_form")

      // Validation rejects out-of-range integer
      const badVal = yield* Effect.exit(
        validateElicitationFormContent(requestedSchema, {
          environment: "staging",
          replicas: 99
        })
      )
      assert.isTrue(Exit.isFailure(badVal))

      // 2. Resume with valid form response
      const inputResponses = buildElicitationInputResponse("elicitation", {
        action: "accept",
        content: { environment: "production", replicas: 3, dryRun: true }
      })
      const resumed = yield* coord.resumeForm({
        binding,
        requestState: paused.requestState,
        stateSchema: StateSchema,
        requestedSchema,
        inputResponses
      })
      assert.strictEqual(resumed.action, "accept")
      if (resumed.action === "accept") {
        assert.deepStrictEqual(resumed.state, { deployTarget: "api", step: 1 })
        assert.deepStrictEqual(resumed.content, {
          environment: "production",
          replicas: 3,
          dryRun: true
        })
      }

      // 3. Replaying the exact same requestState fails with -32020
      const replayErr = yield* coord
        .resumeForm({
          binding,
          requestState: paused.requestState,
          stateSchema: StateSchema,
          requestedSchema,
          inputResponses
        })
        .pipe(Effect.flip)
      assert.strictEqual((replayErr as { code?: number }).code, MCP_REQUEST_STATE_EXPIRED_CODE)

      // 4. URL-mode elicitation blocks insecure remote HTTP, allows HTTPS, and generates elicitationId
      const badUrl = yield* Effect.exit(
        coord.pauseForUrl({
          binding,
          state: { deployTarget: "api", step: 2 },
          url: "http://evil.example/consent",
          message: "Authorize billing"
        })
      )
      assert.isTrue(Exit.isFailure(badUrl))

      const urlPaused = yield* coord.pauseForUrl({
        binding,
        state: { deployTarget: "api", step: 2 },
        url: "https://auth.partner.example/consent",
        message: "Complete partner OAuth consent"
      })
      assert.isDefined(urlPaused.elicitationId)
      const completeNotif = makeElicitationCompleteNotification(urlPaused.elicitationId!)
      assert.strictEqual(completeNotif.method, "notifications/elicitation/complete")
      assert.strictEqual(completeNotif.params.elicitationId, urlPaused.elicitationId)
    }).pipe(
      Effect.provide(
        McpElicitationCoordinator.layer.pipe(
          Layer.provide(McpRequestState.layer({ secret: "elicit-unit-test-secret-012345" }))
        )
      )
    )
  )

  it("MCP Apps (io.modelcontextprotocol/ui) enforces strict CSP injection, metadata extraction, and JSON-RPC AppBridge codec", () => {
    const meta = extractMcpAppUiMeta({
      _meta: {
        ui: {
          resourceUri: OPENAGENTS_STATUS_APP_URI,
          prefersBorder: true,
          csp: {
            connectDomains: ["https://api.openagents.com", "http://insecure.bad", "javascript:alert(1)"],
            resourceDomains: ["https://cdn.openagents.com"]
          }
        }
      }
    })
    assert.isNotNull(meta)
    assert.strictEqual(meta!.resourceUri, OPENAGENTS_STATUS_APP_URI)

    const csp = buildMcpAppCsp(meta!.csp)
    assert.include(csp, "default-src 'none'")
    assert.include(csp, "connect-src https://api.openagents.com")
    assert.notInclude(csp, "insecure.bad")
    assert.notInclude(csp, "javascript:")

    const prepared = prepareSandboxedMcpAppHtml("<html><head><title>App</title></head><body>Hi</body></html>", meta!.csp)
    assert.include(prepared, 'http-equiv="Content-Security-Policy"')
    assert.include(prepared, "https://api.openagents.com")

    assert.isNull(
      parseMcpAppBridgeMessage({
        jsonrpc: "2.0",
        id: "init-1",
        method: "ui/initialize",
        params: { protocolVersion: "2026-07-28" }
      })
    )
    const bridgeMsg = parseMcpAppBridgeMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "init-1",
        method: "ui/initialize",
        params: { protocolVersion: "2026-07-28" }
      })
    )
    assert.isNotNull(bridgeMsg)
    const initResp = buildMcpAppInitializeResponse("init-1", { theme: "dark" })
    assert.strictEqual(initResp.result.protocolVersion, "2026-07-28")
    assert.strictEqual(initResp.result.hostContext.theme, "dark")
  })

  it("OAuthExtensions supports M2M private_key_jwt client_credentials, Enterprise RFC 8693 ID-JAG, and RFC 9449 DPoP with use_dpop_nonce retry & replay detection", async () => {
    const dpopKeys = generateDpopKeyPair()
    const clientKeys = generateDpopKeyPair()
    const seenServerJtis = new Set<string>()
    let requiredNonce = "dpop_nonce_round_1"
    let dpopAttempts = 0

    // Mock IdP (RFC 8693 Token Exchange) + Mock MCP AS (private_key_jwt + JWT Bearer ID-JAG + DPoP nonce)
    const authSrv = await startNodeServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1")
      const raw = await readHttpBody(req)
      const form = new URLSearchParams(raw)

      if (u.pathname === "/idp/token") {
        assert.strictEqual(form.get("grant_type"), TOKEN_EXCHANGE_GRANT_TYPE)
        assert.strictEqual(form.get("requested_token_type"), ID_JAG_TOKEN_TYPE)
        assert.strictEqual(form.get("subject_token"), "idp_user_id_token_xyz")
        res.setHeader("content-type", "application/json")
        res.end(
          JSON.stringify({
            access_token: "signed_id_jag_assertion_abc",
            issued_token_type: ID_JAG_TOKEN_TYPE,
            token_type: "N_A",
            expires_in: 60
          })
        )
        return
      }

      if (u.pathname === "/mcp-as/token") {
        const dpopHeader = req.headers["dpop"]
        if (typeof dpopHeader === "string") {
          dpopAttempts += 1
          const verified = await Effect.runPromise(
            verifyDpopProof({
              proofJwt: dpopHeader,
              expectedMethod: "POST",
              expectedUrl: `${authSrv.origin}/mcp-as/token`,
              expectedNonce: requiredNonce,
              seenJtis: seenServerJtis
            }).pipe(Effect.result)
          )
          if (verified._tag === "Failure") {
            res.statusCode = 400
            res.setHeader("content-type", "application/json")
            res.setHeader("dpop-nonce", requiredNonce)
            res.end(JSON.stringify({ error: "use_dpop_nonce", error_description: "DPoP nonce required" }))
            return
          }
          assert.strictEqual(verified.success.jkt, dpopKeys.jkt)
        }

        const grantType = form.get("grant_type")
        if (grantType === "client_credentials") {
          assert.strictEqual(form.get("client_assertion_type"), JWT_BEARER_CLIENT_ASSERTION_TYPE)
          assert.isTrue((form.get("client_assertion") ?? "").split(".").length === 3)
          res.setHeader("content-type", "application/json")
          res.end(
            JSON.stringify({
              access_token: "m2m_dpop_bound_token_123",
              token_type: "DPoP",
              expires_in: 300,
              scope: "mcp:read mcp:write"
            })
          )
          return
        }

        if (grantType === JWT_BEARER_GRANT_TYPE) {
          assert.strictEqual(form.get("assertion"), "signed_id_jag_assertion_abc")
          res.setHeader("content-type", "application/json")
          res.end(
            JSON.stringify({
              access_token: "enterprise_id_jag_mcp_token_456",
              token_type: "DPoP",
              expires_in: 600,
              scope: "mcp:read"
            })
          )
          return
        }
      }

      res.statusCode = 404
      res.end()
    })

    try {
      // 1. M2M client_credentials with RFC 10070 private_key_jwt + DPoP nonce retry!
      const m2mToken = await Effect.runPromise(
        requestClientCredentialsToken({
          tokenEndpoint: `${authSrv.origin}/mcp-as/token`,
          resourceUrl: "https://openagents.com/mcp",
          clientId: "oa-routine-bot",
          auth: {
            kind: "private_key_jwt",
            privateKey: clientKeys.privateKey,
            kid: "key-1"
          },
          scopes: ["mcp:read", "mcp:write"],
          dpopKeyPair: dpopKeys
        }).pipe(Effect.provide(FetchHttpClient.layer))
      )
      assert.strictEqual(m2mToken.accessToken, "m2m_dpop_bound_token_123")
      assert.strictEqual(m2mToken.tokenType, "DPoP")
      assert.strictEqual(dpopAttempts, 2) // 1st failed with use_dpop_nonce, 2nd retried automatically with nonce!

      // 2. Enterprise-Managed Authorization (RFC 8693 ID-JAG -> JWT Bearer -> DPoP MCP access token)
      const entToken = await Effect.runPromise(
        runEnterpriseManagedAuth({
          idpTokenEndpoint: `${authSrv.origin}/idp/token`,
          mcpAsIssuer: authSrv.origin,
          mcpTokenEndpoint: `${authSrv.origin}/mcp-as/token`,
          resourceUrl: "https://openagents.com/mcp",
          subjectToken: "idp_user_id_token_xyz",
          idpClientId: "enterprise-idp-app",
          mcpClientId: "oa-enterprise-mcp-client",
          scopes: ["mcp:read"],
          dpopKeyPair: dpopKeys
        }).pipe(Effect.provide(FetchHttpClient.layer))
      )
      assert.strictEqual(entToken.accessToken, "enterprise_id_jag_mcp_token_456")

      // 3. DPoP proof verifier enforces ath binding & blocks single-use jti replay
      const proof = createDpopProof({
        keyPair: dpopKeys,
        method: "POST",
        url: "https://openagents.com/mcp?ignored=query",
        accessToken: "m2m_dpop_bound_token_123"
      })
      const replaySet = new Set<string>()
      const okProof = await Effect.runPromise(
        verifyDpopProof({
          proofJwt: proof,
          expectedMethod: "POST",
          expectedUrl: "https://openagents.com/mcp",
          accessToken: "m2m_dpop_bound_token_123",
          expectedJkt: dpopKeys.jkt,
          seenJtis: replaySet
        })
      )
      assert.strictEqual(okProof.jkt, dpopKeys.jkt)

      const replayExit = await Effect.runPromise(
        Effect.exit(
          verifyDpopProof({
            proofJwt: proof,
            expectedMethod: "POST",
            expectedUrl: "https://openagents.com/mcp",
            accessToken: "m2m_dpop_bound_token_123",
            seenJtis: replaySet
          })
        )
      )
      assert.isTrue(Exit.isFailure(replayExit))
    } finally {
      authSrv.server.close()
    }
  })

  it("POST /mcp serves io.modelcontextprotocol/events (SEP-3415), io.modelcontextprotocol/ui App resource, signed webhooks, SSRF guard, and RFC 9449 DPoP auth", async () => {
    // SSRF guard blocks AWS/GCP metadata & RFC 1918 private networks
    const ssrfExit = await Effect.runPromise(
      Effect.exit(validateWebhookUrl("https://169.254.169.254/latest/meta-data"))
    )
    assert.isTrue(Exit.isFailure(ssrfExit))
    const privateNetExit = await Effect.runPromise(
      Effect.exit(validateWebhookUrl("https://10.0.0.5/hook"))
    )
    assert.isTrue(Exit.isFailure(privateNetExit))

    // Webhook HMAC-SHA256 signing & replay verification
    const nowMs = Date.now()
    const tsSec = Math.floor(nowMs / 1000)
    const sig = signWebhookPayload("whsec_test_123", tsSec, '{"hello":"world"}')
    assert.isTrue(
      verifyWebhookSignature({
        secret: "whsec_test_123",
        signatureHeader: sig,
        rawBody: '{"hello":"world"}',
        nowMs
      })
    )
    assert.isFalse(
      verifyWebhookSignature({
        secret: "whsec_test_123",
        signatureHeader: sig,
        rawBody: '{"hello":"tampered"}',
        nowMs
      })
    )

    // Live POST /mcp with McpEvents + DPoP + MCP App resource + signed webhook delivery
    const secret = "phase3-live-mcp-secret-0123456789!"
    const eventsStore = McpEvents.makeMemory({ allowLoopbackWebhooks: true })
    const receivedWebhooks: Array<{ readonly body: string; readonly sig: string | undefined }> = []
    const webhookSink = await startNodeServer(async (req, res) => {
      const body = await readHttpBody(req)
      receivedWebhooks.push({ body, sig: req.headers["x-mcp-signature-256"] as string | undefined })
      res.statusCode = 200
      res.end("ok")
    })

    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(McpEvents, eventsStore),
      SessionEventStore.layerMemory,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const routesLayer = Layer.mergeAll(
      makeMcpHttpRoutes({ allowLoopbackWebhooks: true }),
      HttpServer.layerServices
    ).pipe(Layer.provide(controlPlane), Layer.provide(HttpServer.layerServices))
    const web = HttpRouter.toWebHandler(routesLayer)
    const mcpSrv = await startNodeServer(async (req, res) => {
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${mcpSrv.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await web.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    try {
      const mcpUrl = `${mcpSrv.origin}/mcp`
      const token = signMcpAccessToken(
        { accountId: "acct_phase3", aud: mcpUrl, scopes: ALL_MCP_SCOPES },
        secret
      )

      // 1. Discover extensions + read MCP App resource via effect@4.1.7 McpClient
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          assert.isDefined(client.capabilities.extensions?.[MCP_EVENTS_EXTENSION_ID])
          assert.isDefined(client.capabilities.extensions?.[MCP_APPS_EXTENSION_ID])
          const appResource = yield* client.readResource({ uri: OPENAGENTS_STATUS_APP_URI })
          assert.strictEqual(appResource.contents.length, 1)
          assert.strictEqual(appResource.contents[0]!.mimeType, MCP_APP_MIME_TYPE)
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "phase3-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: mcpUrl,
              headers: { authorization: `Bearer ${token}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      // 2. DPoP-authenticated POST /mcp (events/subscribe) rejects missing proof and accepts valid proof!
      const dpopKeys = generateDpopKeyPair()
      const missingProofRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `DPoP ${token}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "events/subscribe"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "events/subscribe",
          params: { eventTypes: ["turn.*"] }
        })
      })
      assert.strictEqual(missingProofRes.status, 401)

      const validProof = createDpopProof({
        keyPair: dpopKeys,
        method: "POST",
        url: mcpUrl,
        accessToken: token
      })
      const subRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `DPoP ${token}`,
          dpop: validProof,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "events/subscribe"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "events/subscribe",
          params: {
            eventTypes: ["turn.*"],
            webhookUrl: `${webhookSink.origin}/hook`,
            webhookSecret: "whsec_live_456"
          }
        })
      })
      assert.strictEqual(subRes.status, 200)
      const subBody = (await subRes.json()) as { result: { subscriptionId: string; hasWebhookSecret: boolean } }
      assert.isTrue(subBody.result.subscriptionId.startsWith("evsub_"))
      assert.isTrue(subBody.result.hasWebhookSecret)

      // 3. Publish event -> signed webhook delivered & verified, cursor pagination works, inbound webhook receiver verifies HMAC
      const pub = await Effect.runPromise(
        eventsStore.publishEvent({
          accountId: "acct_phase3",
          eventType: "turn.completed",
          payload: { conversationId: "conv_99", status: "completed" },
          idempotencyKey: "turn_99_done"
        })
      )
      assert.isFalse(pub.deduplicated)
      assert.strictEqual(pub.deliveries.length, 1)
      assert.isTrue(pub.deliveries[0]!.ok)
      assert.strictEqual(receivedWebhooks.length, 1)
      assert.isTrue(
        verifyWebhookSignature({
          secret: "whsec_live_456",
          signatureHeader: receivedWebhooks[0]!.sig,
          rawBody: receivedWebhooks[0]!.body
        })
      )

      // Inbound signed webhook endpoint
      const inboundBody = JSON.stringify({ eventType: "routine.triggered", payload: { id: "r1" } })
      const inboundSig = signWebhookPayload("whsec_live_456", Math.floor(Date.now() / 1000), inboundBody)
      const badInbound = await fetch(
        `${mcpSrv.origin}/api/mcp/events/webhook/${subBody.result.subscriptionId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-mcp-signature-256": "t=1,v1=deadbeef" },
          body: inboundBody
        }
      )
      assert.strictEqual(badInbound.status, 401)

      const goodInbound = await fetch(
        `${mcpSrv.origin}/api/mcp/events/webhook/${subBody.result.subscriptionId}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-mcp-signature-256": inboundSig,
            "x-mcp-event-id": "ext_evt_1"
          },
          body: inboundBody
        }
      )
      assert.strictEqual(goodInbound.status, 202)

      // List events via POST /mcp events/list
      const listEvRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "events/list"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "events/list", params: { limit: 10 } })
      })
      assert.strictEqual(listEvRes.status, 200)
      const listEvBody = (await listEvRes.json()) as { result: { events: Array<{ eventType: string }> } }
      assert.strictEqual(listEvBody.result.events.length, 2)
    } finally {
      webhookSink.server.close()
      mcpSrv.server.close()
      await web.dispose()
    }
  })

  it.effect("@effect/ui McpElicitationCard validates form fields & emits Accepted/Declined events, and McpAppFrame renders strict sandboxed iframe", () =>
    Effect.gen(function*() {
      const emitted: Array<{ readonly _tag: string; readonly requestKey: string; readonly contentJson?: string }> = []

      const HarnessMessage = UiSchema.TaggedEnum({
        AcceptedCard: { requestKey: Schema.String, contentJson: Schema.String },
        DeclinedCard: { requestKey: Schema.String },
        CancelledCard: { requestKey: Schema.String }
      })

      const Harness = Html.component({
        name: "McpElicitationHarness",
        model: Schema.Struct({ lastEvent: Schema.String }),
        message: HarnessMessage,
        restore: false
      }).make({
        init: () => ({ lastEvent: "" }),
        update: {
          AcceptedCard: ($, { requestKey, contentJson }) => {
            emitted.push({ _tag: "Accepted", requestKey, contentJson })
            return $.evolve({ lastEvent: `accepted:${contentJson}` })
          },
          DeclinedCard: ($, { requestKey }) => {
            emitted.push({ _tag: "Declined", requestKey })
            return $.evolve({ lastEvent: "declined" })
          },
          CancelledCard: ($, { requestKey }) => {
            emitted.push({ _tag: "Cancelled", requestKey })
            return $.evolve({ lastEvent: "cancelled" })
          }
        },
        view: (h, model) =>
          h.div.children(
            McpElicitationCard(h, {
              props: {
                requestKey: "elicit_1",
                mode: "form",
                title: "Deploy Confirmation",
                message: "Specify target branch and replicas",
                fields: [
                  { name: "branch", type: "string", title: "Branch", required: true },
                  { name: "replicas", type: "integer", title: "Replicas", defaultValue: "2", required: true },
                  { name: "dryRun", type: "boolean", title: "Dry Run", defaultValue: "false" }
                ]
              },
              onEmit: {
                Accepted: (ev) => HarnessMessage.AcceptedCard(ev),
                Declined: (ev) => HarnessMessage.DeclinedCard(ev),
                Cancelled: (ev) => HarnessMessage.CancelledCard(ev)
              }
            }),
            h.div.attrs({ "data-testid": "harness-last" }).children(model.lastEvent)
          )
      })

      // 1. HtmlPlay drives McpElicitationCard on TestHost: empty submit -> validation error -> fill -> Accepted -> Decline
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.click(Locator.testId("mcp-elicit-accept"))
        assert.strictEqual(emitted.length, 0)
        yield* play.expect(Locator.text("Branch is required.")).toExist()

        yield* play.type(Locator.testId("mcp-elicit-input-branch"), "main")
        yield* play.click(Locator.testId("mcp-elicit-accept"))
        assert.strictEqual(emitted.length, 1)
        assert.strictEqual(emitted[0]!._tag, "Accepted")
        assert.deepStrictEqual(JSON.parse(emitted[0]!.contentJson!), {
          branch: "main",
          replicas: 2,
          dryRun: false
        })

        yield* play.click(Locator.testId("mcp-elicit-decline"))
        assert.strictEqual(emitted.length, 2)
        assert.strictEqual(emitted[1]!._tag, "Declined")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))

      // 2. SSR render McpAppFrame -> verifies sandbox="allow-scripts" (NO allow-same-origin) + injected CSP
      const rendered = yield* HtmlServer.renderToHtml(McpAppFrame, {
        title: "Status App",
        html: "<html><head></head><body><p>Hello MCP App</p></body></html>",
        csp: { connectDomains: ["https://api.openagents.com"] }
      })
      assert.include(rendered.html, 'sandbox="allow-scripts"')
      assert.notInclude(rendered.html, "allow-same-origin")
      assert.include(rendered.html, "Content-Security-Policy")
      assert.include(rendered.html, "https://api.openagents.com")
    })
  )
})
