// @vitest-environment happy-dom
// Firm reason: 6 (Approved apps/web TypeScript Effect v4 Vitest suite for Agent Q programmatic UI sync & oa-desktop CLI)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"
import { runAgentQSubcommand } from "../standalone/oa-desktop/agent-q.ts"

const testLayer = Layer.mergeAll(
  TestHost.layer(),
  StartAppMagicAuth.toLayer(() => Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))),
  VerifyAppMagicAuth.toLayer(() =>
    Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true, accountId: "u1", email: "a@b.c", label: "U" } }))
  ),
  StartAppOAuth.toLayer(() =>
    Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true, accountId: "u1", email: "a@b.c", label: "U" } }))
  ),
  HydrateAppConvex.toLayer(({ accountId }) =>
    Effect.succeed(AppMsg.ConvexHydrated({ result: { accountId, conversationId: "", conversations: [], messages: [] } }))
  ),
  LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
    Effect.succeed(AppMsg.ConversationLoaded({ result: { accountId, conversationId, gen, ok: true, messages: [] } }))
  ),
  SetAppConversation.toLayer(() => Effect.void),
  SaveAppUserMessage.toLayer(() => Effect.void),
  SaveAppAssistantTurn.toLayer(() => Effect.void),
  SubmitAppPrompt.toLayer(({ conversationId, text }) =>
    Effect.succeed(
      AppMsg.SubmitAck({
        accepted: text.trim().length > 0,
        ...(conversationId ? { conversationId } : {})
      })
    )
  ),
  InterruptAppTurn.toLayer(() => Effect.void),
  PickAppCwd.toLayer(() => Effect.void),
  ProcessAppImages.layer,
  SetAppCwd.toLayer(() => Effect.void),
  CheckAppUpdate.toLayer(() => Effect.void),
  ApplyAppUpdate.toLayer(() => Effect.void),
  ScheduleAppStreamFlush.layer,
  ScheduleAppFadeSettle.layer
)

describe("Agent Q Programmatic UI Component Sync & oa-desktop agent-q CLI", () => {
  it.effect(
    "renders programmatic_prompt live in mounted OpenAgentsApp (unlocking local_only mode) while keeping headless turns isolated",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const play = yield* HtmlPlay.make(OpenAgentsApp, {})
        dispatchAppWorkerEvent({
          kind: "auth",
          state: "signed_out",
          accountId: "",
          email: "",
          label: ""
        })
        yield* TestHost.settle

        // Programmatic foreground turn unlocks local_only mode, selects Agent Q, and renders prompt + live reply
        dispatchAppWorkerEvent(
          {
            kind: "programmatic_prompt",
            conversationId: "qconv_fg_1",
            text: "Fix parser.ts and run vitest",
            model: "agent-q/agent-q",
            title: "Fix parser.ts",
            focusConversation: true
          },
          1_000
        )
        yield* TestHost.settle
        yield* play.expect(Locator.text("Fix parser.ts and run vitest")).toExist()

        dispatchAppWorkerEvent(
          {
            kind: "reply",
            conversationId: "qconv_fg_1",
            text: "Parser fixed and verified."
          },
          1_500
        )
        dispatchAppWorkerEvent(
          {
            kind: "ended",
            conversationId: "qconv_fg_1",
            ending: "finished",
            text: "Parser fixed and verified."
          },
          2_000
        )
        yield* TestHost.settle
        yield* play.expect(Locator.text("Parser fixed and verified.")).toExist()

        // Headless programmatic turn (`focusConversation: false`) does NOT clobber foreground chat
        dispatchAppWorkerEvent(
          {
            kind: "programmatic_prompt",
            conversationId: "qconv_bg_2",
            text: "HIDDEN_BACKGROUND_AUDIT_PROMPT",
            model: "agent-q/agent-q",
            title: "Background audit",
            focusConversation: false
          },
          3_000
        )
        yield* TestHost.settle
        yield* play.expect(Locator.text("Parser fixed and verified.")).toExist()
        yield* play.expect(Locator.text("HIDDEN_BACKGROUND_AUDIT_PROMPT")).toBeAbsent()

        // Programmatic UI sync switches foreground to the background thread on demand
        dispatchAppWorkerEvent(
          {
            kind: "programmatic_ui_sync",
            conversationId: "qconv_bg_2"
          },
          3_500
        )
        yield* TestHost.settle
        yield* play.expect(Locator.text("HIDDEN_BACKGROUND_AUDIT_PROMPT")).toExist()
      }).pipe(Effect.provide(testLayer))
  )

  it.effect(
    "executes oa-desktop agent-q status, run, ledger, and ui commands via discovery manifest",
    () =>
      Effect.promise(async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cli-agentq-test-"))
        try {
          const manifestPath = path.join(tmpDir, "desktop-control.json")
          fs.writeFileSync(
            manifestPath,
            JSON.stringify({
              version: 1,
              pid: process.pid,
              baseUrl: "http://127.0.0.1:49123",
              bearerToken: "secret_tok_123"
            }),
            { mode: 0o600 }
          )

          const calls: Array<{ method: string; url: string; body: string }> = []
          const fakeFetch: typeof fetch = async (input, init) => {
            const url = String(input)
            const method = init?.method ?? "GET"
            const body = typeof init?.body === "string" ? init.body : ""
            calls.push({ method, url, body })
            if (url.endsWith("/v1/status")) {
              return new Response(
                JSON.stringify({
                  ok: true,
                  pid: process.pid,
                  hostMode: "desktop",
                  selectedModel: "agent-q/agent-q",
                  activeCwd: "/workspace/demo",
                  activeConversationId: "qconv_active",
                  sessionCount: 1
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url.endsWith("/v1/agent-q/sessions") && method === "POST") {
              return new Response(
                JSON.stringify({ ok: true, session: { id: "qconv_cli_1" } }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url.endsWith("/v1/agent-q/sessions/qconv_cli_1/turns")) {
              return new Response(
                JSON.stringify({ ok: true, reply: "pong from agent-q cli" }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url.endsWith("/v1/agent-q/ledger")) {
              return new Response(
                JSON.stringify({ ok: true, epochLedgerXml: "<epoch_ledger epoch=\"0\"/>" }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url.endsWith("/v1/ui/control")) {
              return new Response(
                JSON.stringify({ ok: true, selectedModel: "agent-q/agent-q" }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url.endsWith("/v1/agent-q/delegates")) {
              return new Response(
                JSON.stringify({
                  ok: true,
                  enabledTargets: ["antigravity", "claude"],
                  antigravity: { ready: true, detectedVersion: "1.5.17", authMode: "oauth_personal" },
                  claude: { ready: true, detectedVersion: "2.1.337", authMode: "local_cli" }
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url.endsWith("/v1/agent-q/delegate") && method === "POST") {
              return new Response(
                JSON.stringify({
                  ok: true,
                  summaryText: "Applied verified patch via Antigravity.",
                  receipt: {
                    handle: "sub-01",
                    patchLandingStatus: "applied_cleanly",
                    changedFiles: ["src/index.ts"],
                    costUsd: 0
                  }
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200 })
          }

          let out = ""
          let err = ""
          const codeStatus = await runAgentQSubcommand(["status", "--control-file", manifestPath], {
            fetchImpl: fakeFetch,
            stdout: (s) => {
              out += s
            },
            stderr: (s) => {
              err += s
            }
          })
          assert.strictEqual(codeStatus, 0)
          assert.strictEqual(err, "")
          assert.isTrue(out.includes("model=agent-q/agent-q"))

          out = ""
          const codeRun = await runAgentQSubcommand(
            ["run", "Check", "tests", "--headless", "--infer-invite-stdin", "--control-file", manifestPath],
            {
              fetchImpl: fakeFetch,
              readStdin: async () => "oat1_test_invite_from_stdin_1234567890\n",
              stdout: (s) => {
                out += s
              },
              stderr: (s) => {
                err += s
              }
            }
          )
          assert.strictEqual(codeRun, 0)
          assert.strictEqual(out.trim(), "pong from agent-q cli")
          assert.isTrue(
            calls.some(
              (c) =>
                c.url.endsWith("/v1/agent-q/infer/connect") &&
                c.body.includes("oat1_test_invite_from_stdin_1234567890")
            )
          )

          out = ""
          const codeInferStatus = await runAgentQSubcommand(
            ["infer", "status", "--json", "--control-file", manifestPath],
            {
              fetchImpl: fakeFetch,
              stdout: (s) => {
                out += s
              },
              stderr: (s) => {
                err += s
              }
            }
          )
          assert.strictEqual(codeInferStatus, 0)
          assert.isTrue(calls.some((c) => c.url.endsWith("/v1/agent-q/infer/status")))

          out = ""
          const codeLedger = await runAgentQSubcommand(["ledger", "--control-file", manifestPath], {
            fetchImpl: fakeFetch,
            stdout: (s) => {
              out += s
            }
          })
          assert.strictEqual(codeLedger, 0)
          assert.isTrue(out.includes("<epoch_ledger"))

          out = ""
          const codeUi = await runAgentQSubcommand(
            ["ui", "select-model", "agent-q/agent-q", "--control-file", manifestPath],
            {
              fetchImpl: fakeFetch,
              stdout: (s) => {
                out += s
              }
            }
          )
          assert.strictEqual(codeUi, 0)
          assert.isTrue(calls.some((c) => c.url.endsWith("/v1/ui/control")))

          out = ""
          const codeDelegates = await runAgentQSubcommand(
            ["delegates", "--control-file", manifestPath],
            {
              fetchImpl: fakeFetch,
              stdout: (s) => {
                out += s
              }
            }
          )
          assert.strictEqual(codeDelegates, 0)
          assert.isTrue(out.includes("Enabled targets: antigravity, claude"))
          assert.isTrue(out.includes("version=1.5.17"))

          out = ""
          const codeDelegate = await runAgentQSubcommand(
            [
              "delegate",
              "agy",
              "Fix",
              "src/index.ts",
              "--mode",
              "worktree_patch",
              "--verify",
              "pnpm test",
              "--control-file",
              manifestPath
            ],
            {
              fetchImpl: fakeFetch,
              stdout: (s) => {
                out += s
              }
            }
          )
          assert.strictEqual(codeDelegate, 0)
          assert.isTrue(out.includes("[sub-01 · antigravity · applied_cleanly · $0.00]"))
          assert.isTrue(out.includes("Changed files: src/index.ts"))
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      })
  )
})
