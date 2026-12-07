// @vitest-environment happy-dom
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter } from "effect/http"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ApprovalCard } from "../client/components/ApprovalCard.ts"
import { DiagnosticsSettingsPanel } from "../client/components/DiagnosticsSettingsPanel.ts"
import {
  DiagnosticsOtlpMutationAck,
  DiagnosticsQuery,
  UpdateOtlpConfigCommand
} from "../client/queries/DiagnosticsQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { Auth } from "../server/Auth.ts"
import {
  loadManagedPolicyFile,
  loadManagedPolicyFromEnv,
  ManagedPolicy,
  ManagedPolicyError
} from "../server/ManagedPolicy.ts"
import { DiagnosticsRoutes } from "../server/routes/diagnosticsRoutes.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  computeResourcePressure,
  type DiagnosticsSnapshot
} from "@openagentsinc/shared/diagnostics.ts"
import {
  createTranslator,
  getActiveLocale,
  setActiveLocale,
  subscribeLocale,
  t
} from "@openagentsinc/shared/i18n.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SecretRequestItem, SecretSourceSummary } from "@openagentsinc/shared/secrets.ts"
import type { PendingPermit } from "@openagentsinc/shared/wire.ts"
import { SecretRequestCard } from "@openagentsinc/ui/ai"

const sampleDiagnostics: DiagnosticsSnapshot = {
  checkedAtMs: 1_795_884_600_000,
  connections: [
    { id: "convex", status: "healthy", detail: "Convex real-time sync connected", latencyMs: 14 },
    { id: "sandbox", status: "healthy", detail: "cloud · oa-worker (2 active)", latencyMs: 28 },
    {
      id: "desktop",
      status: "healthy",
      detail: "1 of 2 online",
      latencyMs: null,
      onlineCount: 1,
      totalCount: 2
    }
  ],
  recentTraces: [
    {
      traceId: "trc_01JXYZ9876543210ABCDEF1234",
      source: "openagents",
      model: "claude-opus-4-6",
      stepCount: 12,
      hasError: false,
      createdAtMs: 1_795_884_500_000
    }
  ],
  resources: {
    cpuCount: 8,
    loadAvg1m: 11.2,
    loadAvg5m: 9.4,
    loadPerCore: 1.4,
    totalMemoryBytes: 32 * 1024 * 1024 * 1024,
    freeMemoryBytes: 3 * 1024 * 1024 * 1024,
    usedMemoryPct: 91,
    processRssBytes: 420 * 1024 * 1024,
    uptimeSeconds: 7_320,
    pressureLevel: "elevated",
    pressureReasons: ["RAM 91%", "CPU load 1.40/core"]
  },
  otlp: {
    enabled: true,
    endpoint: "https://otel.openagents.internal/v1/traces",
    protocol: "http/protobuf",
    serviceName: "openagents-control-plane",
    sampleRate: 1,
    hasAuthHeaders: true,
    lockedByPolicy: false
  },
  policy: {
    managed: true,
    source: "/etc/openagents/policy.json",
    organization: "OpenAgents Enterprise",
    fingerprint: "a1b2c3d4e5f6",
    maxRuntimeMode: "ask",
    allowedProviders: ["claude", "gemini"],
    disableWebhooks: true,
    disablePreviewTunnel: true,
    lockedSettings: ["executionMode"]
  }
}

describe("ManagedPolicy fail-closed enforcement & DiagnosticsRoutes", () => {
  it("fails closed on malformed policy.json, enforces ceilings/lockouts, and treats ENOENT as unmanaged", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-policy-test-"))
    try {
      // 1. Missing file -> unmanaged
      const missing = await Effect.runPromise(
        loadManagedPolicyFile(path.join(tmpDir, "missing.json"))
      )
      expect(missing.summary.managed).toBe(false)
      expect(missing.clampRuntimeMode("auto")).toBe("auto")
      expect(missing.isBypassAllowed()).toBe(true)

      // 2. Malformed JSON -> fail-closed ManagedPolicyError
      const badJsonPath = path.join(tmpDir, "malformed.json")
      await fs.writeFile(badJsonPath, "{not valid json", "utf8")
      const badJson = await Effect.runPromise(Effect.result(loadManagedPolicyFile(badJsonPath)))
      expect(badJson._tag).toBe("Failure")
      if (badJson._tag === "Failure") {
        expect(badJson.failure).toBeInstanceOf(ManagedPolicyError)
        expect(badJson.failure.reason).toContain("Malformed policy JSON")
      }

      // 3. Invalid schema (unknown maxRuntimeMode) -> fail-closed ManagedPolicyError
      const badSchemaPath = path.join(tmpDir, "bad-schema.json")
      await fs.writeFile(
        badSchemaPath,
        JSON.stringify({ organization: "Acme", maxRuntimeMode: "godmode" }),
        "utf8"
      )
      const badSchema = await Effect.runPromise(
        Effect.result(loadManagedPolicyFile(badSchemaPath))
      )
      expect(badSchema._tag).toBe("Failure")

      // 4. Valid policy.json enforces maxRuntimeMode, allowedProviders, webhooks, tunnel, lockedSettings
      const goodPath = path.join(tmpDir, "policy.json")
      await fs.writeFile(
        goodPath,
        JSON.stringify({
          organization: "Acme Security",
          maxRuntimeMode: "ask",
          allowedProviders: ["claude", "openai"],
          disableWebhooks: true,
          disablePreviewTunnel: true,
          lockedSettings: ["telemetry.otlpEndpoint", "executionMode"]
        }),
        "utf8"
      )
      const loaded = await Effect.runPromise(loadManagedPolicyFile(goodPath))
      expect(loaded.summary.managed).toBe(true)
      expect(loaded.summary.organization).toBe("Acme Security")
      expect(loaded.summary.fingerprint).toMatch(/^[0-9a-f]{12}$/)
      expect(loaded.clampRuntimeMode("auto")).toBe("ask")
      expect(loaded.clampRuntimeMode("plan")).toBe("plan")
      expect(loaded.isBypassAllowed()).toBe(false)
      expect(loaded.isProviderAllowed("claude")).toBe(true)
      expect(loaded.isProviderAllowed("deepseek")).toBe(false)
      expect(loaded.isWebhooksAllowed()).toBe(false)
      expect(loaded.isPreviewTunnelAllowed()).toBe(false)
      expect(loaded.isSettingLocked("telemetry.otlpEndpoint")).toBe(true)

      const envLoaded = await Effect.runPromise(
        loadManagedPolicyFromEnv({
          OA_POLICY_ORGANIZATION: "Env Org",
          OA_POLICY_MAX_RUNTIME_MODE: "plan",
          OA_POLICY_ALLOWED_PROVIDERS: "gemini,claude",
          OA_POLICY_DISABLE_WEBHOOKS: "true",
          OA_POLICY_LOCKED_SETTINGS: "telemetry"
        })
      )
      expect(envLoaded.summary.organization).toBe("Env Org")
      expect(envLoaded.clampRuntimeMode("auto")).toBe("plan")
      expect(envLoaded.isSettingLocked("telemetry.otlpEndpoint")).toBe(true)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it("enforces ManagedPolicy OTLP lockouts via DiagnosticsRoutes HTTP API", async () => {
    const fakeHub = {
      health: () =>
        Effect.succeed({
          ok: true,
          controlPlaneOk: true,
          storageMode: "convex" as const,
          backendMode: "cloud" as const,
          worker: { label: "oa-worker" },
          activeSessions: 1,
          cachedRepos: []
        })
    } as unknown as typeof SessionHub.Service

    const lockedPolicy = ManagedPolicy.layerFromDocument(
      {
        organization: "Locked Corp",
        maxRuntimeMode: "ask",
        lockedSettings: ["telemetry.otlpEndpoint"]
      },
      "test:locked"
    ).pipe(Layer.orDie)

    const { handler, dispose } = HttpRouter.toWebHandler(
      DiagnosticsRoutes.pipe(
        Layer.provide(
          Layer.mergeAll(
            Auth.layerDev("acct_diag"),
            Layer.succeed(SessionHub, fakeHub),
            lockedPolicy
          )
        )
      )
    )

    try {
      const getRes = await handler(new Request("http://localhost/api/diagnostics"))
      expect(getRes.status).toBe(200)
      const diag = (await getRes.json()) as DiagnosticsSnapshot
      expect(diag.policy.managed).toBe(true)
      expect(diag.policy.organization).toBe("Locked Corp")
      expect(diag.otlp.lockedByPolicy).toBe(true)

      const putRes = await handler(
        new Request("http://localhost/api/diagnostics/otlp", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            enabled: true,
            endpoint: "https://collector.example.com/v1/traces",
            protocol: "http/json"
          })
        })
      )
      expect(putRes.status).toBe(403)
      const errBody = (await putRes.json()) as { code: string }
      expect(errBody.code).toBe("policy_locked")
    } finally {
      await dispose()
    }
  })

  it("computes CPU/RAM pressure levels accurately and supports typed i18n catalog interpolation & locale switching", () => {
    const normal = computeResourcePressure({
      cpuCount: 8,
      loadAvg1m: 2.0,
      totalMemoryBytes: 16e9,
      freeMemoryBytes: 8e9
    })
    expect(normal.pressureLevel).toBe("normal")

    const critical = computeResourcePressure({
      cpuCount: 4,
      loadAvg1m: 9.2,
      totalMemoryBytes: 16e9,
      freeMemoryBytes: 1e9
    })
    expect(critical.pressureLevel).toBe("critical")
    expect(critical.pressureReasons.length).toBe(2)

    const seen: Array<string> = []
    const unsub = subscribeLocale((loc) => seen.push(loc))
    try {
      setActiveLocale("en")
      expect(t("diagnostics.connections.onlineCount", { online: 2, total: 3 })).toBe("2 of 3 online")
      setActiveLocale("es")
      expect(getActiveLocale()).toBe("es")
      expect(t("settings.nav.diagnostics")).toBe("Diagnósticos")
      // Partial catalog falls back deterministically to English
      expect(t("diagnostics.connections.onlineCount", { online: 2, total: 3 })).toBe("2 of 3 online")
      expect(createTranslator("ja")("common.save")).toBe("保存")
      expect(seen).toContain("es")
    } finally {
      setActiveLocale("en")
      unsub()
    }
  })
})

describe("Diagnostics UI, SecretRequestCard & PushHooksApprovalDetails (@effect/ui Play + SSR)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "renders DiagnosticsSettingsPanel under /settings/diagnostics with live health, pressure warning, policy, trace copy, OTLP save, and locale switching",
    () =>
      Effect.gen(function*() {
        setActiveLocale("en")
        const savedOtlpCalls: Array<{ enabled: boolean; endpoint: string; protocol: string }> = []

        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          DiagnosticsQuery.toLayer(() => Effect.succeed(sampleDiagnostics)),
          UpdateOtlpConfigCommand.toLayer(({ enabled, endpoint, protocol, sampleRate }) =>
            Effect.sync(() => {
              savedOtlpCalls.push({ enabled, endpoint, protocol })
              return DiagnosticsOtlpMutationAck.Saved({
                otlp: {
                  enabled,
                  endpoint,
                  protocol,
                  serviceName: "openagents-control-plane",
                  sampleRate: sampleRate ?? 1,
                  hasAuthHeaders: true,
                  lockedByPolicy: false
                }
              })
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(DiagnosticsSettingsPanel, {
            signedIn: true,
            workosEnabled: true
          })
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId("account-diagnostics-panel")).toExist()
          yield* play.expect(Locator.testId("diagnostics-conn-convex")).toHaveAttribute("data-status", "healthy")
          yield* play.expect(Locator.testId("diagnostics-conn-sandbox")).toHaveAttribute("data-status", "healthy")
          yield* play.expect(Locator.testId("diagnostics-conn-desktop")).toHaveAttribute("data-status", "healthy")
          yield* play.expect(Locator.testId("diagnostics-resources-section")).toHaveAttribute(
            "data-pressure",
            "elevated"
          )
          yield* play.expect(Locator.testId("diagnostics-policy-section")).toHaveAttribute(
            "data-managed",
            "true"
          )
          yield* play.expect(
            Locator.testId("diagnostics-trace-trc_01JXYZ9876543210ABCDEF1234")
          ).toExist()

          // Copy trace ID
          yield* play.click(
            Locator.testId("diagnostics-copy-trace-trc_01JXYZ9876543210ABCDEF1234")
          )
          yield* TestClock.adjust("20 millis")
          yield* play.expect(
            Locator.testId("diagnostics-copy-trace-trc_01JXYZ9876543210ABCDEF1234")
          ).toHaveText("Copied")

          // Save OTLP config
          yield* play.click(Locator.className("oa-advanced-trigger"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(
            Locator.testId("diagnostics-otlp-endpoint-input"),
            "https://collector.acme.dev/v1/traces"
          )
          yield* play.click(Locator.testId("diagnostics-otlp-save-btn"))
          yield* TestClock.adjust("40 millis")
          expect(savedOtlpCalls.length).toBe(1)
          expect(savedOtlpCalls[0]?.endpoint).toBe("https://collector.acme.dev/v1/traces")

          // Switch display language via i18n locale switcher -> panel data-locale updates
          yield* play.click(Locator.testId("diagnostics-locale-control"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.text("Español"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("account-diagnostics-panel")).toHaveAttribute(
            "data-locale",
            "es"
          )
          setActiveLocale("en")
        }).pipe(Effect.provide(testLayer))

        // SSR of App at /settings/diagnostics renders Diagnostics tab & panel cleanly
        const ssrRes = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/settings/diagnostics" }),
              TestHost.layer(),
              SessionCommandsNoop,
              SessionStream.layerSsr,
              WorkspaceQueriesSsr
            )
          )
        )
        expect(ssrRes.html).toContain("settings-page")
        expect(ssrRes.html).toContain("settings-nav-diagnostics")
        expect(ssrRes.html).toContain("account-diagnostics-panel")
      })
  )

  it.effect(
    "renders monochrome SecretRequestCard for direct masked input and 1Password op:// references, clearing secrets on submit",
    () =>
      Effect.gen(function*() {
        const pendingItem: SecretRequestItem = {
          id: "req_stripe_1",
          sessionId: "sess_1",
          label: "Stripe Secret Key",
          reason: "Required to verify webhook signatures at https://dashboard.stripe.com/apikeys.",
          delivery: "memory",
          status: "pending",
          createdAtMs: 1_795_884_600_000
        }
        const opSource: SecretSourceSummary = {
          id: "op_cli",
          kind: "one_password_cli",
          label: "1Password",
          referencePlaceholder: "op://vault/item/field",
          invalidReferenceMessage: "Use a 1Password reference like op://vault/item/field."
        }

        const emitted: Array<string> = []

        const HarnessModel = Schema.Struct({
          status: Schema.Literals(["pending", "saved", "declined"]),
          lastEvent: Schema.NullOr(Schema.String)
        })
        const HarnessMsg = UiSchema.TaggedEnum({
          GotDirect: { secret: Schema.String },
          GotRef: { providerId: Schema.String, reference: Schema.String },
          GotDeclined: {}
        })
        const Harness = Html.component({
          name: "SecretRequestHarness",
          props: Schema.Struct({}),
          model: HarnessModel,
          message: HarnessMsg
        }).make({
          init: () => ({ status: "pending", lastEvent: null }),
          update: {
            GotDirect: ($, { secret }) => {
              emitted.push(`direct:${secret}`)
              return $.evolve({ status: "saved", lastEvent: "direct" })
            },
            GotRef: ($, { providerId, reference }) => {
              emitted.push(`ref:${providerId}:${reference}`)
              return $.evolve({ status: "saved", lastEvent: reference })
            },
            GotDeclined: ($) => {
              emitted.push("declined")
              return $.evolve({ status: "declined", lastEvent: "declined" })
            }
          },
          view: (h, model) =>
            SecretRequestCard(h, {
              key: "card",
              props: {
                item: { ...pendingItem, status: model.status },
                sources: [opSource]
              },
              onEmit: {
                SubmittedDirect: ({ values }) =>
                  HarnessMsg.GotDirect({ secret: values["default"] ?? "" }),
                SubmittedReference: ({ providerId, reference }) =>
                  HarnessMsg.GotRef({ providerId, reference }),
                Declined: () => HarnessMsg.GotDeclined()
              }
            })
        })

        // 1. Direct masked input + reveal toggle + submit
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})
          yield* TestClock.adjust("20 millis")

          yield* play.expect(Locator.testId("secret-request-card-req_stripe_1")).toHaveAttribute(
            "data-secret-status",
            "pending"
          )
          yield* play.expect(Locator.testId("secret-external-link")).toExist()
          yield* play.expect(Locator.testId("secret-field-default")).toHaveAttribute("type", "password")

          // Toggle reveal switches password -> text
          yield* play.click(Locator.testId("secret-toggle-reveal-default"))
          yield* TestClock.adjust("10 millis")
          yield* play.expect(Locator.testId("secret-field-default")).toHaveAttribute("type", "text")

          yield* play.type(Locator.testId("secret-field-default"), "sk_live_direct_abc")
          yield* play.click(Locator.testId("secret-save-btn"))
          yield* TestClock.adjust("20 millis")

          expect(emitted).toEqual(["direct:sk_live_direct_abc"])
          yield* play.expect(Locator.testId("secret-request-card-req_stripe_1")).toHaveAttribute(
            "data-secret-status",
            "saved"
          )
        }).pipe(Effect.provide(TestHost.layer()))

        // 2. 1Password op:// reference mode validation & submission
        emitted.length = 0
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})
          yield* TestClock.adjust("20 millis")

          yield* play.click(Locator.text("1Password"))
          yield* TestClock.adjust("10 millis")
          yield* play.expect(Locator.testId("secret-reference-input")).toExist()

          // Invalid reference shows error and does not emit
          yield* play.type(Locator.testId("secret-reference-input"), "not-a-valid-op-ref")
          yield* play.click(Locator.testId("secret-save-btn"))
          yield* TestClock.adjust("10 millis")
          expect(emitted).toEqual([])

          // Valid op:// reference emits SubmittedReference
          yield* play.type(
            Locator.testId("secret-reference-input"),
            "op://Production/Stripe/api_key"
          )
          yield* play.click(Locator.testId("secret-save-btn"))
          yield* TestClock.adjust("20 millis")
          expect(emitted).toEqual(["ref:op_cli:op://Production/Stripe/api_key"])
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "renders PushHooksApprovalDetails inside ApprovalCard when a permit carries pushHooks metadata",
    () =>
      Effect.gen(function*() {
        const permit: PendingPermit = {
          ticket: 99,
          kind: "permit",
          question: false,
          title: "Approve repository Git push hooks",
          command: "git push origin feat/security (2 hooks, sha256:abcdef123456)",
          options: [],
          pushHooks: {
            branch: "feat/security",
            remote: "origin",
            files: ["/repo/.husky/pre-push"],
            commands: [{ name: "lint-check", command: "pnpm check", events: ["pre-push"] }],
            digest: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890"
          }
        }

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ApprovalCard, {
            sessionId: "sess_hooks",
            permit
          })
          yield* TestClock.adjust("20 millis")

          yield* play.expect(Locator.testId("push-hooks-approval-details")).toExist()
          yield* play.expect(Locator.testId("push-hooks-approval-details")).toHaveAttribute(
            "data-hook-digest",
            permit.pushHooks!.digest
          )
          yield* play.expect(Locator.testId("approve-allow")).toExist()
          yield* play.expect(Locator.testId("approve-deny")).toExist()
        }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), SessionCommandsNoop)))
      })
  )
})
