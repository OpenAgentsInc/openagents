import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_USAGE,
  foldCloudEventsToSnapshot,
  PROVIDER_USAGE_LIMIT_TOOL_NAME,
  workerEventToCloudEventInput,
  type CloudChatEvent
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildHarnessMcpGatewayConfig,
  canHarnessRollbackConversation,
  CanonicalProviderEventSchema,
  classifyProviderUsageLimit,
  createAcpNormalizer,
  createClaudeStreamNormalizer,
  createCodexAppServerNormalizer,
  createTurnLifecycleSettler,
  encodeUsageLimitCloudEvent,
  getProviderCapabilities,
  normalizeOaWorkerEvent,
  parseProviderDurationMs,
  parseUsageLimitFromCloudEvent,
  prefixModelForOpenRouterLoopback,
  PROVIDER_HARNESS_CAPABILITIES,
  PROVIDER_HARNESSES,
  ProviderCapabilitiesSchema,
  ProviderHarnessSchema,
  ProviderPermissionModeSchema,
  ProviderTokenBrokerRequestSchema,
  ProviderTokenBrokerResponseSchema,
  ProviderUsageLimitSchema,
  splitCodexAdditionalContext,
  stripProviderModelPrefix,
  type CanonicalCloudEventInput
} from "@openagentsinc/shared/provider-adapter.ts"
import {
  buildSanitizedChildEnv,
  redactProviderSecrets,
  validateAwsRegion,
  validateGcpLocation,
  validateGcpProject,
  validateUpstreamModelId
} from "@openagentsinc/shared/provider-security.ts"

const toCloudEvents = (inputs: ReadonlyArray<CanonicalCloudEventInput>): Array<CloudChatEvent> =>
  inputs.map((ev, idx) => ({
    eventId: idx + 1,
    conversation: "cnv_test_adapter",
    turn: "trn_test_adapter",
    sequence: idx + 1,
    kind: ev.kind,
    text: ev.text ?? "",
    toolId: ev.toolId ?? "",
    toolName: ev.toolName ?? "",
    toolArgs: ev.toolArgs ?? "",
    diff: ev.diff ?? "",
    failed: ev.failed ?? false,
    approvalStatus: ev.approvalStatus ?? "",
    ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
    ...(ev.question !== undefined ? { question: ev.question } : {}),
    ...(ev.options !== undefined ? { options: [...ev.options] } : {}),
    compute: "sandbox",
    model: "test-model",
    costMsat: 0,
    sourceDevice: "sandbox",
    workspace: "/workspace/test",
    usage: ev.usage ?? null,
    stopReason: ev.stopReason ?? "",
    createdAtMs: ev.createdAtMs ?? 1_750_000_000_000 + idx
  }))

describe("ProviderAdapter Contract, Capabilities, Usage Limits & 6-Harness Normalizers (#28)", () => {
  it("round-trips Effect Schema codecs and strictly excludes refreshToken from ProviderTokenBrokerResponseSchema", () => {
    for (const h of PROVIDER_HARNESSES) {
      expect(Schema.decodeUnknownSync(ProviderHarnessSchema)(h)).toBe(h)
      const caps = getProviderCapabilities(h)
      const decodedCaps = Schema.decodeUnknownSync(ProviderCapabilitiesSchema)(caps)
      expect(decodedCaps).toEqual(caps)
    }

    expect(Schema.decodeUnknownSync(ProviderPermissionModeSchema)("auto-accept-edits")).toBe(
      "auto-accept-edits"
    )

    const limitSample = {
      code: "usage_limit" as const,
      provider: "anthropic" as const,
      scope: "rate_limit" as const,
      message: "Rate limit exceeded",
      httpStatus: 429,
      retryable: true,
      resetAtMs: 1_760_000_000_000,
      retryAfterMs: 30_000,
      windowKind: "session" as const
    }
    expect(Schema.decodeUnknownSync(ProviderUsageLimitSchema)(limitSample)).toEqual(limitSample)

    const brokerReq = Schema.decodeUnknownSync(ProviderTokenBrokerRequestSchema)({
      accountId: "acct_1",
      sessionId: "sess_1",
      providerAccountId: "pa_1",
      forceRefresh: true
    })
    expect(brokerReq.forceRefresh).toBe(true)

    const brokerRes = Schema.decodeUnknownSync(ProviderTokenBrokerResponseSchema)({
      token: "short_lived_access_token",
      tokenType: "Bearer",
      expiresAtMs: 1_760_000_060_000,
      provider: "openai",
      refreshToken: "should_be_stripped_not_in_schema"
    })
    expect(brokerRes.token).toBe("short_lived_access_token")
    expect("refreshToken" in brokerRes).toBe(false)

    const canonicalEv = Schema.decodeUnknownSync(CanonicalProviderEventSchema)({
      kind: CC_EV_TEXT_DELTA,
      text: "hello",
      createdAtMs: 1_760_000_000_000
    })
    expect(canonicalEv.kind).toBe("text_delta")
  })

  it("declares honest capabilities across all 6 harnesses (protecting rewind rollback gate)", () => {
    expect(PROVIDER_HARNESS_CAPABILITIES["oa-worker"]).toEqual({
      nativeFork: false,
      nativeRollback: false,
      midTurnSteer: true,
      planCard: false,
      permissionModes: ["default", "auto", "bypass"],
      supportsCloud: true,
      supportsLocal: true
    })
    expect(PROVIDER_HARNESS_CAPABILITIES["claude-code"]).toEqual({
      nativeFork: true,
      nativeRollback: false,
      midTurnSteer: true,
      planCard: true,
      permissionModes: ["default", "auto-accept-edits", "plan", "auto", "bypass"],
      supportsCloud: true,
      supportsLocal: true
    })
    expect(PROVIDER_HARNESS_CAPABILITIES["codex-app-server"]).toEqual({
      nativeFork: true,
      nativeRollback: true,
      midTurnSteer: true,
      planCard: true,
      permissionModes: ["default", "auto-accept-edits", "auto", "bypass"],
      supportsCloud: true,
      supportsLocal: true
    })
    expect(PROVIDER_HARNESS_CAPABILITIES["gemini-acp"]).toEqual({
      nativeFork: false,
      nativeRollback: false,
      midTurnSteer: false,
      planCard: false,
      permissionModes: ["default", "auto-accept-edits", "auto", "bypass"],
      supportsCloud: true,
      supportsLocal: true
    })
    expect(PROVIDER_HARNESS_CAPABILITIES["antigravity-acp"]).toEqual({
      nativeFork: false,
      nativeRollback: false,
      midTurnSteer: true,
      planCard: true,
      permissionModes: ["default", "auto-accept-edits", "plan", "auto", "bypass"],
      supportsCloud: true,
      supportsLocal: true
    })
    expect(PROVIDER_HARNESS_CAPABILITIES.acp).toEqual({
      nativeFork: false,
      nativeRollback: false,
      midTurnSteer: false,
      planCard: false,
      permissionModes: ["default", "bypass"],
      supportsCloud: true,
      supportsLocal: true
    })

    expect(canHarnessRollbackConversation("codex-app-server")).toBe(true)
    expect(canHarnessRollbackConversation("claude-code")).toBe(false)
    expect(canHarnessRollbackConversation("oa-worker")).toBe(false)
    expect(canHarnessRollbackConversation("gemini-acp")).toBe(false)
    expect(canHarnessRollbackConversation("antigravity-acp")).toBe(false)
    expect(canHarnessRollbackConversation("acp")).toBe(false)
  })

  it("classifies usage limits across Anthropic, OpenAI/Codex, Google, and RFC 7231 headers while blocking false positives and redacting secrets", () => {
    const now = Date.UTC(2026, 10, 11, 14, 0, 0) // 2026-11-11T14:00:00Z

    // 1. Anthropic 429 + ISO reset header
    const anth = classifyProviderUsageLimit({
      provider: "anthropic",
      status: 429,
      headers: { "anthropic-ratelimit-requests-reset": "2026-11-11T14:05:00Z" },
      body: { error: { type: "rate_limit_error", message: "Too many requests using sk-ant-secret99999999" } },
      nowMs: now
    })
    expect(anth).not.toBeNull()
    expect(anth?.provider).toBe("anthropic")
    expect(anth?.scope).toBe("rate_limit")
    expect(anth?.resetAtMs).toBe(Date.UTC(2026, 10, 11, 14, 5, 0))
    expect(anth?.message).not.toContain("sk-ant-secret99999999")
    expect(anth?.message).toContain("[REDACTED]")

    // 2. Anthropic 529 overloaded + gateway cooldown text
    const anth529 = classifyProviderUsageLimit({
      provider: "anthropic",
      status: 529,
      text: "Anthropic overloaded_error: reset after 1h 2m 3s",
      nowMs: now
    })
    expect(anth529?.scope).toBe("overloaded")
    expect(anth529?.resetAtMs).toBe(now + (3600 + 120 + 3) * 1000)

    // 3. Claude CLI rate_limit_info epoch seconds
    const claudeCli = classifyProviderUsageLimit({
      provider: "anthropic",
      body: { rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1_794_410_000 } },
      nowMs: now
    })
    expect(claudeCli?.resetAtMs).toBe(1_794_410_000_000)
    expect(claudeCli?.windowKind).toBe("session")

    // 4. OpenAI retry-after-ms & duration syntax
    const openaiMs = classifyProviderUsageLimit({
      provider: "openai",
      status: 429,
      headers: { "retry-after-ms": "2500", "x-ratelimit-reset-tokens": "1m30s" },
      body: { error: { code: "rate_limit_exceeded", message: "Rate limit exceeded" } },
      nowMs: now
    })
    expect(openaiMs?.resetAtMs).toBe(now + 90_000)

    // 5. Codex usageLimitExceeded + natural language "Try again at ..."
    const codexNatural = classifyProviderUsageLimit({
      provider: "openai",
      body: {
        codexErrorInfo: "usageLimitExceeded",
        message: "You hit your weekly limit. Try again at Nov 11th, 2026 3:37 PM."
      },
      nowMs: now
    })
    expect(codexNatural?.scope).toBe("quota_exhausted")
    expect(codexNatural?.windowKind).toBe("weekly")
    expect(codexNatural?.resetAtMs).toBe(Date.UTC(2026, 10, 11, 15, 37, 0))

    const codexTimeOnly = classifyProviderUsageLimit({
      provider: "openai",
      text: "Rate limit reached. Try again at 3:37 PM.",
      nowMs: now
    })
    expect(codexTimeOnly?.resetAtMs).toBe(Date.UTC(2026, 10, 11, 15, 37, 0))

    // 6. Google RESOURCE_EXHAUSTED + RetryInfo.retryDelay
    const google = classifyProviderUsageLimit({
      provider: "google",
      status: 429,
      body: {
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "Quota exceeded for Gemini API",
          details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "45.5s" }]
        }
      },
      nowMs: now
    })
    expect(google?.scope).toBe("quota_exhausted")
    expect(google?.retryAfterMs).toBe(45_500)
    expect(google?.resetAtMs).toBe(now + 45_500)

    // 7. RFC 7231 Retry-After HTTP-date & integer seconds
    const httpDate = classifyProviderUsageLimit({
      provider: "openai",
      status: 429,
      headers: { "Retry-After": "Wed, 11 Nov 2026 14:10:00 GMT" },
      nowMs: now
    })
    expect(httpDate?.resetAtMs).toBe(Date.UTC(2026, 10, 11, 14, 10, 0))

    const retryInt = classifyProviderUsageLimit({
      provider: "openai",
      status: 429,
      headers: { "Retry-After": "120" },
      nowMs: now
    })
    expect(retryInt?.resetAtMs).toBe(now + 120_000)

    // 8. False-positive guard on incidental "429"
    expect(classifyProviderUsageLimit({ text: "SyntaxError at line 429 in parser.ts" })).toBeNull()
    expect(classifyProviderUsageLimit({ text: "Server listening on port 429" })).toBeNull()
    expect(classifyProviderUsageLimit({ text: "Merged PR #429 successfully" })).toBeNull()
    expect(classifyProviderUsageLimit({ text: "Wrote 429 bytes to stdout" })).toBeNull()

    // 9. Encode / parse cloud event round-trip
    const encoded = encodeUsageLimitCloudEvent(anth!, { createdAtMs: now })
    expect(encoded.kind).toBe(CC_EV_FAILED)
    expect(encoded.stopReason).toBe("usage_limit")
    expect(encoded.toolName).toBe(PROVIDER_USAGE_LIMIT_TOOL_NAME)
    const parsedBack = parseUsageLimitFromCloudEvent(encoded)
    expect(parsedBack?.resetAtMs).toBe(anth?.resetAtMs)
    expect(parsedBack?.provider).toBe("anthropic")
  })

  it("normalizes all 6 harnesses into canonical openagents.chat.event.v2 events, enforces strict ACP purity, and folds cleanly into SessionSnapshot", () => {
    const fixedNow = () => 1_760_000_000_000

    // 1. oa-worker
    const oaEvents = [
      ...normalizeOaWorkerEvent({ kind: "turn", source: "user", text: "Check repo" }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "thought", text: "Checking files" }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "ask", command: "git status", ticket: 1 }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "command", command: "git status", exit: 0, timed_out: false, output: "clean" }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "view", path: "README.md", found: true }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "reply", text: "All clean." }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "stats", ttft_ms: 120, decode_ms: 400, output_tokens: 42 }, { now: fixedNow }),
      ...normalizeOaWorkerEvent({ kind: "ended", ending: "finished", text: "All clean." }, { now: fixedNow })
    ]
    expect(oaEvents.map((e) => e.kind)).toEqual([
      CC_EV_STARTED,
      CC_EV_THINKING_DELTA,
      CC_EV_TOOL_PROGRESS,
      CC_EV_TOOL_RESULT,
      CC_EV_TOOL_RESULT,
      CC_EV_TEXT_DELTA,
      CC_EV_USAGE,
      CC_EV_COMPLETED
    ])
    // Ensure workerEventToCloudEventInput never misclassifies `usage_limit` as completed
    const ulCloud = workerEventToCloudEventInput({
      kind: "ended",
      ending: "usage_limit",
      text: "Limit hit",
      resetAtMs: 1_760_000_090_000
    })
    expect(ulCloud?.kind).toBe(CC_EV_FAILED)
    expect(ulCloud?.stopReason).toBe("usage_limit")
    expect(parseUsageLimitFromCloudEvent(ulCloud!)?.resetAtMs).toBe(1_760_000_090_000)

    // 2. claude-code (deduplicating stream_event vs assistant snapshot!)
    const claude = createClaudeStreamNormalizer({ provider: "anthropic", now: fixedNow })
    const claudeOut: Array<CanonicalCloudEventInput> = [
      ...claude.push({ type: "system", subtype: "init" }),
      ...claude.push({
        type: "stream_event",
        parent_tool_use_id: null,
        event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } }
      }),
      ...claude.push({
        type: "stream_event",
        parent_tool_use_id: null,
        event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Plan..." } }
      }),
      ...claude.push({
        type: "stream_event",
        parent_tool_use_id: null,
        event: { type: "content_block_start", index: 1, content_block: { type: "text" } }
      }),
      ...claude.push({
        type: "stream_event",
        parent_tool_use_id: null,
        event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Running check" } }
      }),
      // Duplicate assistant snapshot blocks at indices 0 and 1 must be deduplicated, while index 2 tool_use emits!
      ...claude.push({
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Plan..." },
            { type: "text", text: "Running check" },
            { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "pnpm test" } }
          ]
        }
      }),
      ...claude.push({
        type: "control_request",
        request_id: "req_abc",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git push" } }
      }),
      ...claude.push({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok", is_error: false }] }
      }),
      ...claude.push({
        type: "result",
        subtype: "success",
        result: "Done",
        usage: { input_tokens: 100, output_tokens: 25, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 }
      })
    ]
    expect(claudeOut.filter((e) => e.kind === CC_EV_THINKING_DELTA)).toHaveLength(1)
    expect(claudeOut.filter((e) => e.kind === CC_EV_TEXT_DELTA)).toHaveLength(1)
    expect(claudeOut.filter((e) => e.kind === CC_EV_TOOL_CALL)).toHaveLength(1)
    expect(claudeOut.filter((e) => e.kind === CC_EV_TOOL_RESULT)).toHaveLength(1)
    const claudeApproval = claudeOut.find((e) => e.kind === CC_EV_APPROVAL)
    expect(claudeApproval?.ticket).toBe(1)
    expect(claude.resolveControlRequestId(1)).toBe("req_abc")

    // 3. codex-app-server
    const codex = createCodexAppServerNormalizer({ provider: "openai", now: fixedNow })
    const codexOut: Array<CanonicalCloudEventInput> = [
      ...codex.push({ method: "turn/started", params: { turnId: "t1" } }),
      ...codex.push({ method: "item/reasoning/summaryTextDelta", params: { delta: "Analyzing" } }),
      ...codex.push({ method: "item/agentMessage/delta", params: { delta: "Updating code" } }),
      ...codex.push({
        method: "item/started",
        params: { item: { id: "cmd_1", type: "commandExecution", command: ["pnpm", "check"] } }
      }),
      ...codex.push({
        id: 77,
        method: "item/commandExecution/requestApproval",
        params: { command: ["pnpm", "check"], reason: "Run typecheck" }
      }),
      ...codex.push({
        method: "item/completed",
        params: { item: { id: "cmd_1", type: "commandExecution", exitCode: 0, aggregatedOutput: "0 errors" } }
      }),
      ...codex.push({
        method: "account/rateLimits/updated",
        params: { rateLimits: { primary: { resetsAt: 1_760_000_500 } } }
      }),
      ...codex.push({
        method: "turn/completed",
        params: {
          turn: {
            status: "failed",
            error: { codexErrorInfo: "usageLimitExceeded", message: "Quota exhausted" }
          }
        }
      })
    ]
    expect(codex.resolveApprovalRequest(1)).toEqual({
      rpcId: 77,
      method: "item/commandExecution/requestApproval",
      ticket: 1
    })
    const codexTerminal = codexOut[codexOut.length - 1]!
    expect(codexTerminal.kind).toBe(CC_EV_FAILED)
    expect(codexTerminal.stopReason).toBe("usage_limit")
    expect(parseUsageLimitFromCloudEvent(codexTerminal)?.resetAtMs).toBe(1_760_000_500_000)

    // 4. gemini-acp, antigravity-acp, and strict generic acp
    const acpPermMsg = {
      id: 9,
      method: "session/request_permission",
      params: {
        toolCall: { toolCallId: "interaction_prompt_1", title: "Pick option", rawInput: { command: "choose" } },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" }
        ]
      }
    }
    const agAcp = createAcpNormalizer("antigravity-acp", { now: fixedNow })
    const gemAcp = createAcpNormalizer("gemini-acp", { now: fixedNow })
    const genericAcp = createAcpNormalizer("acp", { now: fixedNow })

    const agPerm = agAcp.push(acpPermMsg)[0]!
    const gemPerm = gemAcp.push(acpPermMsg)[0]!
    const genPerm = genericAcp.push(acpPermMsg)[0]!

    // Strict ACP purity: ONLY antigravity-acp treats `interaction_` toolCallId as question!
    expect(agPerm.question).toBe(true)
    expect(gemPerm.question).toBe(false)
    expect(genPerm.question).toBe(false)
    expect(genPerm.options).toEqual(["allow_once", "reject_once"])

    // Fold normalized events through `foldCloudEventsToSnapshot`
    const settledClaude = createTurnLifecycleSettler().observeMany([
      { kind: CC_EV_STARTED, text: "Check tests", createdAtMs: fixedNow() },
      ...claudeOut
    ])
    const snapshot = foldCloudEventsToSnapshot(
      "cnv_test_adapter",
      null,
      toCloudEvents(settledClaude),
      { defaultCwd: "/workspace/test", nowMs: fixedNow() }
    )
    expect(snapshot.status).toBe("ready")
    expect(snapshot.pendingPermit).toBeNull()
    expect(snapshot.messages.some((m) => m.role === "assistant" && m.tools.length >= 1)).toBe(true)
  })

  it("enforces TurnLifecycleSettler invariant: settles all open tools and pending approvals before emitting exactly one terminal event", () => {
    const settler = createTurnLifecycleSettler()
    const t0 = 1_760_000_000_000

    expect(
      settler.observe({ kind: CC_EV_TOOL_CALL, toolId: "t1", toolName: "Bash", toolArgs: "npm test", createdAtMs: t0 })
    ).toHaveLength(1)
    expect(
      settler.observe({
        kind: CC_EV_APPROVAL,
        approvalStatus: "requested",
        ticket: 42,
        text: "Allow push",
        toolArgs: "git push",
        options: ["allow_once", "deny"],
        createdAtMs: t0 + 1
      })
    ).toHaveLength(1)
    expect(settler.getOpenTools()).toHaveLength(1)
    expect(settler.getPendingApprovals()).toHaveLength(1)

    // Mid-tool + mid-approval Stop settles BOTH before terminal `cancelled`!
    const aborted = settler.settleOnAbort({ reason: "stopped", message: "", nowMs: t0 + 50 })
    expect(aborted.map((e) => e.kind)).toEqual([CC_EV_APPROVAL, CC_EV_TOOL_RESULT, CC_EV_CANCELLED])
    expect(aborted[0]?.approvalStatus).toBe("denied")
    expect(aborted[0]?.ticket).toBe(42)
    expect(aborted[1]?.toolId).toBe("t1")
    expect(aborted[1]?.failed).toBe(true)
    expect(aborted[2]?.stopReason).toBe("stopped")
    expect(settler.isSettled()).toBe(true)
    expect(settler.getOpenTools()).toHaveLength(0)
    expect(settler.getPendingApprovals()).toHaveLength(0)

    // Subsequent duplicate or post-terminal events are strictly dropped idempotently
    expect(settler.observe({ kind: CC_EV_TEXT_DELTA, text: "late frame" })).toEqual([])
    expect(settler.observe({ kind: CC_EV_COMPLETED, text: "duplicate end" })).toEqual([])
    expect(settler.settleOnAbort({ reason: "process_exit" })).toEqual([])
  })

  it("chunks Codex additionalContext safely within 4000 UTF-8 bytes without splitting multi-byte code points", () => {
    const multiByte = `${"日本語テスト🚀\n".repeat(450)}END_MARKER`
    const chunks = splitCodexAdditionalContext(multiByte, 4000)
    const keys = Object.keys(chunks)
    expect(keys.length).toBeGreaterThan(1)
    expect(keys[0]).toBe("oa_context_01")
    expect(keys[1]).toBe("oa_context_02")

    let reconstructed = ""
    for (const key of keys) {
      const entry = chunks[key]!
      expect(entry.kind).toBe("application")
      expect(Buffer.byteLength(entry.value, "utf8")).toBeLessThanOrEqual(4000)
      // Verify no broken surrogate pairs (UTF-8 encode/decode round-trip matches identically)
      expect(Buffer.from(entry.value, "utf8").toString("utf8")).toBe(entry.value)
      reconstructed += entry.value
    }
    expect(reconstructed).toBe(multiByte.trim())

    // Verify model prefixing & MCP config helper
    expect(prefixModelForOpenRouterLoopback("anthropic", "claude-sonnet-4-6")).toBe(
      "anthropic/claude-sonnet-4-6"
    )
    expect(stripProviderModelPrefix("anthropic/claude-sonnet-4-6")).toBe("claude-sonnet-4-6")
    const mcp = buildHarnessMcpGatewayConfig({
      gatewayUrl: "http://127.0.0.1:8787/local/gateway",
      sessionSecret: "sec_123"
    })
    expect(mcp.claudeMcpConfig.mcpServers["openagents-gateway"]?.url).toBe(
      "http://127.0.0.1:8787/local/gateway"
    )
    expect(mcp.codexMcpServers["openagents-gateway"]?.http_headers["x-oa-session-secret"]).toBe(
      "sec_123"
    )
    expect(mcp.acpMcpServers[0]?.headers[0]).toEqual({
      name: "x-oa-session-secret",
      value: "sec_123"
    })
  })

  it("rejects negative Retry-After & negative durations, keeps retryAfterMs consistent, guards ending='finished' false positives, and enforces region/project validators + expanded redaction/env scrubbing", () => {
    const now = Date.UTC(2026, 10, 29, 12, 0, 0)

    // 1. parseProviderDurationMs rejects negative or partial-negative durations while accepting compact positive ones
    expect(parseProviderDurationMs("-10s")).toBeUndefined()
    expect(parseProviderDurationMs("-5")).toBeUndefined()
    expect(parseProviderDurationMs("1m -5s")).toBeUndefined()
    expect(parseProviderDurationMs("1h2m3s")).toBe(3_723_000)
    expect(parseProviderDurationMs("250ms")).toBe(250)

    // 2. Negative Retry-After never falls through to Date.parse("-5") -> May 1, 2001
    const negRetry = classifyProviderUsageLimit({
      provider: "openai",
      status: 429,
      headers: { "Retry-After": "-5" },
      nowMs: now
    })
    expect(negRetry).not.toBeNull()
    expect(negRetry?.resetAtMs).toBeUndefined()
    expect(negRetry?.retryAfterMs).toBeUndefined()

    // 3. When anthropic-ratelimit-unified-reset increases resetAtMs, retryAfterMs updates consistently
    const unified = classifyProviderUsageLimit({
      provider: "anthropic",
      status: 429,
      headers: {
        "retry-after": "10",
        "anthropic-ratelimit-unified-reset": String(Math.floor((now + 120_000) / 1000))
      },
      nowMs: now
    })
    expect(unified?.resetAtMs).toBe(now + 120_000)
    expect(unified?.retryAfterMs).toBe(120_000)

    // 4. Successful ending='finished' mentioning rate limit / overloaded NEVER misclassifies as usage_limit
    expect(
      classifyProviderUsageLimit({
        ending: "finished",
        text: "Rate limit exceeded in tests and fixed the overloaded function."
      })
    ).toBeNull()
    const oaFinished = normalizeOaWorkerEvent({
      kind: "ended",
      ending: "finished",
      text: "I added rate limit handling and fixed the overloaded function."
    })
    expect(oaFinished).toHaveLength(1)
    expect(oaFinished[0]?.kind).toBe(CC_EV_COMPLETED)
    expect(oaFinished[0]?.stopReason).toBe("finished")

    // 5. Strict AWS region, GCP location, and GCP project validators block SSRF & traversal
    expect(validateAwsRegion("us-east-1")).toEqual({ ok: true, value: "us-east-1" })
    expect(validateAwsRegion("us-west-2")).toEqual({ ok: true, value: "us-west-2" })
    expect(validateAwsRegion("us-gov-west-1")).toEqual({ ok: true, value: "us-gov-west-1" })
    expect(validateAwsRegion("@127.0.0.1:8443/internal?").ok).toBe(false)
    expect(validateAwsRegion("x@169.254.169.254:8787/?").ok).toBe(false)
    expect(validateAwsRegion("us-east-1.evil.com").ok).toBe(false)

    expect(validateGcpLocation("us-central1")).toEqual({ ok: true, value: "us-central1" })
    expect(validateGcpLocation("global")).toEqual({ ok: true, value: "global" })
    expect(validateGcpLocation("us")).toEqual({ ok: true, value: "us" })
    expect(validateGcpLocation("eu")).toEqual({ ok: true, value: "eu" })
    expect(validateGcpLocation("europe-west4")).toEqual({ ok: true, value: "europe-west4" })
    expect(validateGcpLocation("127.0.0.1:8443/internal?").ok).toBe(false)
    expect(validateGcpLocation("x@169.254.169.254/?").ok).toBe(false)

    expect(validateGcpProject("oa-gcp")).toEqual({ ok: true, value: "oa-gcp" })
    expect(validateGcpProject("my-gcp-project")).toEqual({ ok: true, value: "my-gcp-project" })
    expect(validateGcpProject("proj-1")).toEqual({ ok: true, value: "proj-1" })
    expect(validateGcpProject("../evil").ok).toBe(false)
    expect(validateGcpProject("short").ok).toBe(false)
    expect(validateGcpProject("Bad_Caps").ok).toBe(false)

    // 6. Upgraded redactProviderSecrets redacts unprefixed headers, query keys, JSON keys, and escaped JSON
    const headerRedacted = redactProviderSecrets(
      "Rejected x-api-key: custom-key-99 and x-goog-api-key: custom-goog-99 on ?key=querysecret99"
    )
    expect(headerRedacted).not.toContain("custom-key-99")
    expect(headerRedacted).not.toContain("custom-goog-99")
    expect(headerRedacted).not.toContain("querysecret99")

    const jsonRedacted = redactProviderSecrets(
      JSON.stringify({
        clientSecret: "cs_camel_99",
        client_secret: "cs_snake_99",
        private_key: "raw_priv_99",
        bedrockApiKey: "brk_raw_99"
      })
    )
    expect(jsonRedacted).not.toContain("cs_camel_99")
    expect(jsonRedacted).not.toContain("cs_snake_99")
    expect(jsonRedacted).not.toContain("raw_priv_99")
    expect(jsonRedacted).not.toContain("brk_raw_99")

    const doubleEncoded = JSON.stringify({
      message: JSON.stringify({ "x-api-key": "custom-escaped-99", client_secret: "esc_cs_99" })
    })
    const doubleRedacted = redactProviderSecrets(doubleEncoded)
    expect(doubleRedacted).not.toContain("custom-escaped-99")
    expect(doubleRedacted).not.toContain("esc_cs_99")
    // Escaped JSON quotes remain valid JSON after redaction!
    expect(() => JSON.parse(doubleRedacted)).not.toThrow()

    // 7. Expanded SENSITIVE_PROVIDER_ENV_PATTERN strips *_TOKEN and *_PASSWORD keys
    const cleaned = buildSanitizedChildEnv({
      PATH: "/usr/bin",
      OPENAI_AUTH_TOKEN: "tok_1",
      CUSTOM_OAUTH_TOKEN: "tok_2",
      HF_TOKEN: "hf_tok_3",
      NPM_TOKEN: "npm_tok_4",
      DB_PASSWORD: "pw_5"
    })
    expect(cleaned["PATH"]).toBe("/usr/bin")
    expect(cleaned["OPENAI_AUTH_TOKEN"]).toBeUndefined()
    expect(cleaned["CUSTOM_OAUTH_TOKEN"]).toBeUndefined()
    expect(cleaned["HF_TOKEN"]).toBeUndefined()
    expect(cleaned["NPM_TOKEN"]).toBeUndefined()
    expect(cleaned["DB_PASSWORD"]).toBeUndefined()

    // 8. Strict validateUpstreamModelId matrix (R3)
    for (const validModel of [
      "claude-sonnet-4-6",
      "us.anthropic.claude-sonnet-4-6-v1:0",
      "claude-3-5-sonnet-v2@20241022",
      "gemini-2.5-pro",
      "gpt-5.4"
    ]) {
      expect(validateUpstreamModelId(validModel)).toEqual({ ok: true, value: validModel })
    }
    for (const invalidModel of [
      "..",
      ".",
      "foo..bar",
      "../../../evil",
      "claude?foo=bar",
      "claude#frag",
      "claude%2f..%2fsecret",
      "claude/extra",
      "",
      "a".repeat(129)
    ]) {
      expect(validateUpstreamModelId(invalidModel).ok).toBe(false)
    }

    // 9. Quoted & double-escaped secret redaction matrix (R3)
    expect(redactProviderSecrets('client_secret="q_val_1"')).not.toContain("q_val_1")
    expect(redactProviderSecrets("client_secret='q_val_2'")).not.toContain("q_val_2")
    expect(redactProviderSecrets('client_secret=\\"q_val_3\\"')).not.toContain("q_val_3")
    const doubleQuotedJson = JSON.stringify({
      message: JSON.stringify({ error: 'client_secret="q_val_4" & x-api-key: "q_key_5"' })
    })
    const doubleQuotedRedacted = redactProviderSecrets(doubleQuotedJson)
    expect(doubleQuotedRedacted).not.toContain("q_val_4")
    expect(doubleQuotedRedacted).not.toContain("q_key_5")
    expect(() => {
      const outer = JSON.parse(doubleQuotedRedacted) as { message: string }
      JSON.parse(outer.message)
    }).not.toThrow()
    expect(redactProviderSecrets("Rejected x-api-key: 'q_key_6'")).not.toContain("q_key_6")
    expect(redactProviderSecrets('Rejected x-api-key: "q_key_7"')).not.toContain("q_key_7")
    expect(redactProviderSecrets('Rejected authorization: "q_auth_8"')).not.toContain("q_auth_8")
    // Empty quoted secret must remain uncorrupted
    expect(redactProviderSecrets('client_secret=""')).toBe('client_secret=""')
  })

  it("classifies Antigravity single-line soft quota exhaustion even when ACP turn ending is end_turn (#14343)", () => {
    const now = Date.UTC(2026, 11, 4, 6, 0, 0)
    const soft = classifyProviderUsageLimit({
      provider: "google",
      ending: "end_turn",
      text: "⚠️ Individual quota reached on gemini-3.1-pro. Quota resets in 1h 30m.",
      nowMs: now
    })
    expect(soft).not.toBeNull()
    expect(soft?.scope).toBe("quota_exhausted")
    expect(soft?.retryable).toBe(true)
    expect(soft?.retryAfterMs).toBe(90 * 60_000)
    expect(soft?.resetAtMs).toBe(now + 90 * 60_000)

    // Normal multiline assistant output with end_turn must never trigger false positives
    expect(
      classifyProviderUsageLimit({
        provider: "google",
        ending: "end_turn",
        text: "⚠️ Individual quota reached\nMore lines of regular prose.",
        nowMs: now
      })
    ).toBeNull()
  })
})
