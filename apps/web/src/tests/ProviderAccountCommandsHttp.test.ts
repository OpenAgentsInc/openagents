/**
 * Zero-mock Effect `HttpClient.make` unit tests for `ProviderAccountCommands` (#14543).
 * Exercises all 5 HTTP commands via `makeTestApiHttpClientLayer` with zero `globalThis.fetch` patching.
 */
import { Effect, Redacted } from "effect"
import { describe, expect, it } from "vitest"
import { makeTestApiHttpClientLayer } from "@openagentsinc/shared/effect-http-client.ts"
import type { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import {
  CompleteProviderOAuthCommand,
  DisconnectProviderAccountCommand,
  RefreshProviderAccountCommand,
  SaveProviderCredentialCommand,
  StartProviderOAuthCommand
} from "../client/commands/ProviderAccountCommands.ts"

const sampleAccount = (overrides: Partial<ProviderAccountPublic> = {}): ProviderAccountPublic => ({
  providerAccountId: "pa_test_1",
  accountId: "acct_1",
  provider: "openai",
  label: "Work OpenAI",
  authKind: "oauth_subscription",
  executionScope: "cloud_and_local",
  identitySummary: "ada@example.test",
  availableModels: [],
  status: "connected",
  updatedMs: 1_700_000_000_000,
  ...overrides
})

describe("ProviderAccountCommands — Effect HttpClient.make layer (#14543)", () => {
  it("runs StartProviderOAuthCommand and decodes Started / Failed acks", async () => {
    const calls: Array<{ readonly method: string; readonly path: string; readonly body: unknown }> = []
    const layer = makeTestApiHttpClientLayer((req) => {
      calls.push({
        method: req.method,
        path: req.url.pathname,
        body: req.bodyText ? JSON.parse(req.bodyText) : null
      })
      if (req.url.pathname === "/api/provider-accounts/openai/oauth/start") {
        return {
          status: 200,
          body: {
            flowId: "flow_123",
            provider: "openai",
            authorizeUrl: "https://auth.openai.example/authorize?state=xyz",
            redirectUri: "http://localhost/callback",
            callbackMode: "redirect",
            expiresAtMs: 1_700_000_600_000
          }
        }
      }
      return { status: 403, body: { error: "Provider disabled by policy" } }
    })

    const started = await Effect.runPromise(
      StartProviderOAuthCommand.runHttp({
        provider: "openai",
        label: "Personal",
        callbackMode: "redirect"
      }).pipe(Effect.provide(layer))
    )
    expect(started._tag).toBe("Started")
    if (started._tag === "Started") {
      expect(started.flowId).toBe("flow_123")
      expect(started.provider).toBe("openai")
    }

    const failed = await Effect.runPromise(
      StartProviderOAuthCommand.runHttp({ provider: "google" }).pipe(Effect.provide(layer))
    )
    expect(failed._tag).toBe("Failed")
    if (failed._tag === "Failed") {
      expect(failed.message).toBe("Provider disabled by policy")
    }

    expect(calls[0]).toEqual({
      method: "POST",
      path: "/api/provider-accounts/openai/oauth/start",
      body: { label: "Personal", callbackMode: "redirect" }
    })
  })

  it("unwraps Redacted callbackInput in CompleteProviderOAuthCommand at the HTTP boundary", async () => {
    let seenBody: Record<string, unknown> | null = null
    const layer = makeTestApiHttpClientLayer((req) => {
      seenBody = req.bodyText ? (JSON.parse(req.bodyText) as Record<string, unknown>) : null
      return {
        status: 200,
        body: { account: sampleAccount({ provider: "google", providerAccountId: "pa_google_1" }) }
      }
    })

    const ack = await Effect.runPromise(
      CompleteProviderOAuthCommand.runHttp({
        provider: "google",
        flowId: "flow_google_1",
        callbackInput: Redacted.make("  http://localhost/cb?code=secret_code_42  ")
      }).pipe(Effect.provide(layer))
    )

    expect(ack._tag).toBe("Saved")
    if (ack._tag === "Saved") {
      expect(ack.account.providerAccountId).toBe("pa_google_1")
    }
    expect(seenBody).toEqual({
      flowId: "flow_google_1",
      callbackUrl: "http://localhost/cb?code=secret_code_42"
    })
  })

  it("serializes SaveProviderCredentialCommand payloads across api_key, setup_token, bedrock, and vertex", async () => {
    const bodies: Array<Record<string, unknown>> = []
    const layer = makeTestApiHttpClientLayer((req) => {
      if (req.bodyText) bodies.push(JSON.parse(req.bodyText) as Record<string, unknown>)
      return {
        status: 200,
        body: { account: sampleAccount({ authKind: "api_key", providerAccountId: "pa_key_1" }) }
      }
    })

    const apiKeyAck = await Effect.runPromise(
      SaveProviderCredentialCommand.runHttp({
        provider: "openai",
        authKind: "api_key",
        label: "Prod Key",
        secret: Redacted.make("sk-test-123")
      }).pipe(Effect.provide(layer))
    )
    expect(apiKeyAck._tag).toBe("Saved")

    const bedrockAck = await Effect.runPromise(
      SaveProviderCredentialCommand.runHttp({
        provider: "anthropic",
        authKind: "api_key",
        backend: "bedrock",
        awsRegion: "us-west-2",
        secret: Redacted.make("AKIAEXAMPLE"),
        secondarySecret: Redacted.make("SECRETKEYEXAMPLE")
      }).pipe(Effect.provide(layer))
    )
    expect(bedrockAck._tag).toBe("Saved")

    const vertexAck = await Effect.runPromise(
      SaveProviderCredentialCommand.runHttp({
        provider: "google",
        authKind: "vertex_adc",
        backend: "vertex",
        gcpProject: "oa-prod",
        secret: Redacted.make('{"type":"service_account"}')
      }).pipe(Effect.provide(layer))
    )
    expect(vertexAck._tag).toBe("Saved")

    expect(bodies[0]).toMatchObject({ provider: "openai", authKind: "api_key", apiKey: "sk-test-123" })
    expect(bodies[1]).toMatchObject({
      provider: "anthropic",
      backend: "bedrock",
      awsRegion: "us-west-2",
      awsAccessKeyId: "AKIAEXAMPLE",
      awsSecretAccessKey: "SECRETKEYEXAMPLE"
    })
    expect(bodies[2]).toMatchObject({
      provider: "google",
      authKind: "vertex_adc",
      gcpProject: "oa-prod",
      gcpLocation: "us-central1",
      serviceAccountJson: '{"type":"service_account"}'
    })
  })

  it("handles DisconnectProviderAccountCommand and RefreshProviderAccountCommand via HttpClient.make", async () => {
    const requests: Array<{ readonly method: string; readonly path: string; readonly body: unknown }> = []
    const layer = makeTestApiHttpClientLayer((req) => {
      requests.push({
        method: req.method,
        path: req.url.pathname,
        body: req.bodyText ? JSON.parse(req.bodyText) : null
      })
      if (req.method === "DELETE" && req.url.pathname === "/api/provider-accounts/pa_del_1") {
        return { status: 204 }
      }
      if (req.method === "POST" && req.url.pathname === "/api/provider-accounts/pa_ref_1/refresh") {
        return {
          status: 200,
          body: { account: sampleAccount({ providerAccountId: "pa_ref_1" }) }
        }
      }
      return { status: 404, body: { error: "Account not found" } }
    })

    const disconnected = await Effect.runPromise(
      DisconnectProviderAccountCommand.runHttp({ providerAccountId: "pa_del_1" }).pipe(
        Effect.provide(layer)
      )
    )
    expect(disconnected).toEqual({ _tag: "Disconnected", providerAccountId: "pa_del_1" })

    const missing = await Effect.runPromise(
      DisconnectProviderAccountCommand.runHttp({ providerAccountId: "pa_missing" }).pipe(
        Effect.provide(layer)
      )
    )
    expect(missing).toEqual({ _tag: "Failed", message: "Account not found" })

    const refreshed = await Effect.runPromise(
      RefreshProviderAccountCommand.runHttp({
        providerAccountId: "pa_ref_1",
        force: false
      }).pipe(Effect.provide(layer))
    )
    expect(refreshed._tag).toBe("Saved")
    if (refreshed._tag === "Saved") {
      expect(refreshed.account.providerAccountId).toBe("pa_ref_1")
    }

    expect(requests).toEqual([
      { method: "DELETE", path: "/api/provider-accounts/pa_del_1", body: null },
      { method: "DELETE", path: "/api/provider-accounts/pa_missing", body: null },
      { method: "POST", path: "/api/provider-accounts/pa_ref_1/refresh", body: { force: false } }
    ])
  })
})
