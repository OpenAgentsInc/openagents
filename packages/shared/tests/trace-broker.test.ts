import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import { generateNostrKeypair } from "../src/nip-schnorr.ts"
import { sha256Hex } from "../src/sha256.ts"
import {
  buildAndSignTraceSaleAgreement,
  buildTraceUsageGrant,
  extractAtifValuationFeatures,
  isPsionicVersionAtLeast04,
  isPsionicVersionAtLeast05,
  isRfc4122Uuid,
  normalizeSparkTransferId,
  scoreTraceValuation,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  TRACE_SALE_AGREEMENT_KIND,
  verifyTraceSaleAgreement,
  type BrokerQuoteV1
} from "../src/trace-broker.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "../../..")

describe("trace-broker shared contracts & v0.5 gate", () => {
  it("gates Trace Seller strictly to Psionic Code >= 0.5.0 (0.3.x and 0.4.x are excluded)", () => {
    expect(isPsionicVersionAtLeast04("0.3.99")).toBe(false)
    expect(isPsionicVersionAtLeast04("0.4.0-rc.1")).toBe(true)

    expect(isPsionicVersionAtLeast05("0.2.0")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.3.0-rc.5")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.3.0-rc.6")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.3.0")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.3.99")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.4.0-alpha.0")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.4.0-rc.1")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.4.0")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.4.99")).toBe(false)
    expect(isPsionicVersionAtLeast05("0.5.0-alpha.0")).toBe(true)
    expect(isPsionicVersionAtLeast05("0.5.0-rc.1")).toBe(true)
    expect(isPsionicVersionAtLeast05("0.5.0")).toBe(true)
    expect(isPsionicVersionAtLeast05("v0.5.2")).toBe(true)
    expect(isPsionicVersionAtLeast05("1.0.0")).toBe(true)
  })

  it("pins exact SHA-256 of docs/data/TRACE-PURCHASE-TERMS-v1.md", () => {
    const onDisk = fs.readFileSync(
      path.join(repoRoot, "docs/data/TRACE-PURCHASE-TERMS-v1.md"),
      "utf8"
    )
    expect(sha256Hex(onDisk)).toBe(TRACE_PURCHASE_TERMS_V1_SHA256)
  })

  propTest(
    "normalizeSparkTransferId produces canonical lowercase RFC-4122 UUIDs and is idempotent",
    property(
      gen.string({ minLength: 1, maxLength: 80 }).filter((s) => s.trim().length > 0),
      (raw, cx) => {
        const first = normalizeSparkTransferId(raw)
        const second = normalizeSparkTransferId(first)
        cx.collect(isRfc4122Uuid(raw.trim()) ? "already-uuid" : "arbitrary-id")
        expect(isRfc4122Uuid(first)).toBe(true)
        expect(first).toBe(first.toLowerCase())
        expect(second).toBe(first)
      }
    )
  )

  propTest(
    "scoreTraceValuation enforces minimum length floor and public/provenance monotonicity",
    property(
      gen.int({ min: 1, max: 20 }),
      gen.int({ min: 0, max: 12 }),
      gen.bool(),
      gen.bool(),
      (stepCount, toolCallCount, hasPass, hasRecovery, cx) => {
        const features = {
          stepCount,
          turnCount: Math.max(1, Math.floor(stepCount / 2)),
          toolCallCount,
          failedToolCallCount: hasRecovery ? 1 : 0,
          uniqueToolCount: Math.min(toolCallCount, 4),
          editedFileCount: toolCallCount >= 2 ? 2 : 0,
          subagentCount: 0,
          promptTokens: stepCount * 200,
          completionTokens: stepCount * 80,
          hasVerifiedPassAfterEdit: hasPass && toolCallCount >= 2,
          hasErrorRecoveryArc: hasRecovery && hasPass && toolCallCount >= 2,
          noveltySignals: ["effect-v4"]
        }
        const privSelf = scoreTraceValuation({
          features,
          visibility: "private",
          provenance: "self_reported"
        })
        const privVerified = scoreTraceValuation({
          features,
          visibility: "private",
          provenance: "openagents_verified"
        })
        const pubVerified = scoreTraceValuation({
          features,
          visibility: "public",
          provenance: "openagents_verified"
        })

        if (stepCount < 4 || toolCallCount < 2) {
          cx.collect("rejected-short")
          expect(privSelf.accepted).toBe(false)
          expect(privSelf.payoutSats).toBe(0)
          expect(pubVerified.payoutSats).toBe(0)
        } else {
          cx.collect("accepted")
          expect(privSelf.accepted).toBe(true)
          expect(privVerified.payoutSats).toBeGreaterThanOrEqual(privSelf.payoutSats)
          expect(pubVerified.payoutSats).toBeGreaterThanOrEqual(privVerified.payoutSats)
        }
      }
    )
  )

  it("extracts error-recovery arcs & subagents from native ATIF-v2.0 (and archival ATIF-v1.8) and verifies BIP-340 signed agreements", () => {
    const v2Jsonl = [
      JSON.stringify({
        type: "meta",
        meta: {
          schema_version: "ATIF-v2.0",
          document_type: "trajectories",
          create_time: "2026-12-18T18:05:00Z"
        }
      }),
      JSON.stringify({
        type: "session",
        session_id: "sess_v2_1",
        session: {
          start_time: "2026-12-18T18:00:00Z",
          end_time: "2026-12-18T18:05:00Z",
          final_metrics: {
            total_steps: 5,
            total_input_tokens: 1500,
            total_output_tokens: 520,
            total_llm_calls: 4
          }
        }
      }),
      JSON.stringify({
        type: "trajectory",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_root",
        trajectory: {
          ancestor_trajectory_ids: [],
          child_trajectory_ids: ["traj_v2_sub_1"],
          trajectory_depth: 0,
          status: "completed",
          start_time: "2026-12-18T18:00:00Z",
          end_time: "2026-12-18T18:05:00Z",
          step_count: 4,
          first_step_id: 1,
          agent: {
            name: "psionic-code",
            version: "0.4.0",
            model: { name: "psionic/qwen4-35b-a3b", provider: "openagents" }
          },
          environments: [{ name: "host", os: "darwin", cwd: "/workspace" }],
          final_metrics: {
            total_steps: 4,
            total_input_tokens: 1200,
            total_output_tokens: 450,
            total_llm_calls: 3
          },
          extensions: { "com.openagents.trace": { source_harness: "openagents" } }
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_root",
        step: {
          step_id: 1,
          source: "user",
          start_time: "2026-12-18T18:00:00Z",
          end_time: "2026-12-18T18:00:00Z",
          content: [{ type: "text", text: "Fix the failing Effect service test" }]
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_root",
        step: {
          step_id: 2,
          source: "agent",
          start_time: "2026-12-18T18:01:00Z",
          end_time: "2026-12-18T18:01:05Z",
          content: [
            { type: "text", text: "Running vitest first with Context.Service" },
            { type: "action", action_id: "call_1" },
            { type: "action", action_id: "call_sub" }
          ],
          actions: [
            {
              action_id: "call_1",
              type: "tool",
              name: "bash",
              arguments: { command: "pnpm test" },
              errored: true,
              output: [{ type: "text", text: "FAIL src/service.test.ts - exited with code 1" }],
              canonical: {
                type: "shell_command",
                shell_command: { command: "pnpm test", exit_code: 1 }
              }
            },
            {
              action_id: "call_sub",
              type: "tool",
              name: "invoke_subagent",
              arguments: { prompt: "Inspect service" },
              output: [{ type: "text", text: "Found bug" }],
              canonical: {
                type: "subagent",
                subagent: { trajectory_id: "traj_v2_sub_1", agent_name: "explore" }
              }
            }
          ],
          metrics: { input_tokens: 400, output_tokens: 150, response_id: "req_cloud_v2_1" }
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_root",
        step: {
          step_id: 3,
          source: "agent",
          start_time: "2026-12-18T18:02:00Z",
          end_time: "2026-12-18T18:02:03Z",
          content: [
            { type: "text", text: "Applying Effect.gen fix" },
            { type: "action", action_id: "call_2" }
          ],
          actions: [
            {
              action_id: "call_2",
              type: "tool",
              name: "edit_file",
              arguments: { path: "src/service.ts" },
              output: [{ type: "text", text: "Updated src/service.ts" }],
              canonical: {
                type: "file_write",
                file_write: { path: "src/service.ts", operation: "edit" }
              }
            }
          ],
          metrics: { input_tokens: 400, output_tokens: 150 }
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_root",
        step: {
          step_id: 4,
          source: "agent",
          start_time: "2026-12-18T18:03:00Z",
          end_time: "2026-12-18T18:03:05Z",
          content: [
            { type: "text", text: "Re-running vitest" },
            { type: "action", action_id: "call_3" }
          ],
          actions: [
            {
              action_id: "call_3",
              type: "tool",
              name: "bash",
              arguments: { command: "pnpm test" },
              output: [{ type: "text", text: "PASS src/service.test.ts (3 tests)" }],
              canonical: {
                type: "shell_command",
                shell_command: { command: "pnpm test", exit_code: 0 }
              }
            }
          ],
          metrics: { input_tokens: 400, output_tokens: 150 }
        }
      }),
      JSON.stringify({
        type: "trajectory",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_sub_1",
        trajectory: {
          parent_trajectory_id: "traj_v2_root",
          parent_reason: "subagent",
          parent_step_id: 2,
          parent_action_id: "call_sub",
          ancestor_trajectory_ids: ["traj_v2_root"],
          trajectory_depth: 1,
          status: "completed",
          step_count: 1,
          first_step_id: 1,
          agent: { name: "psionic-code", role: "explore" },
          final_metrics: { total_steps: 1, total_input_tokens: 300, total_output_tokens: 70 }
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: "sess_v2_1",
        trajectory_id: "traj_v2_sub_1",
        step: {
          step_id: 1,
          source: "agent",
          content: [{ type: "text", text: "Inspected src/service.ts" }]
        }
      })
    ].join("\n")

    const v2Extracted = extractAtifValuationFeatures(v2Jsonl)
    expect(v2Extracted.features.hasVerifiedPassAfterEdit).toBe(true)
    expect(v2Extracted.features.hasErrorRecoveryArc).toBe(true)
    expect(v2Extracted.features.editedFileCount).toBe(1)
    expect(v2Extracted.features.subagentCount).toBe(1)
    expect(v2Extracted.cloudRequestIds).toEqual(["req_cloud_v2_1"])
    expect(v2Extracted.features.noveltySignals).toContain("subagent-orchestration")

    const sampleAtif = JSON.stringify({
      schema_version: "ATIF-v1.8",
      session_id: "sess_test_1",
      trajectory_id: "traj_test_1",
      created_at: "2026-12-18T18:00:00Z",
      state: "ended",
      agent: {
        name: "psionic-code",
        version: "0.4.0",
        model_name: "psionic/qwen4-35b-a3b",
        extra: {}
      },
      steps: [
        { step_id: 1, source: "user", message: "Fix the failing Effect service test" },
        {
          step_id: 2,
          source: "agent",
          message: "Running vitest first",
          extra: { requestId: "req_cloud_1" },
          tool_calls: [
            {
              tool_call_id: "call_1",
              function_name: "bash",
              arguments: { command: "pnpm test" }
            }
          ],
          observation: {
            results: [
              {
                source_call_id: "call_1",
                content: "FAIL src/service.test.ts - exited with code 1"
              }
            ]
          }
        },
        {
          step_id: 3,
          source: "agent",
          message: "Applying Effect.gen fix",
          tool_calls: [
            {
              tool_call_id: "call_2",
              function_name: "edit_file",
              arguments: { path: "src/service.ts" }
            }
          ],
          observation: {
            results: [{ source_call_id: "call_2", content: "Updated src/service.ts" }]
          }
        },
        {
          step_id: 4,
          source: "agent",
          message: "Re-running vitest",
          tool_calls: [
            {
              tool_call_id: "call_3",
              function_name: "bash",
              arguments: { command: "pnpm test" }
            }
          ],
          observation: {
            results: [{ source_call_id: "call_3", content: "PASS src/service.test.ts (3 tests)" }]
          }
        }
      ],
      final_metrics: {
        total_prompt_tokens: 1200,
        total_completion_tokens: 450,
        total_steps: 4,
        extra: {}
      },
      extra: {}
    })

    const extracted = extractAtifValuationFeatures(sampleAtif)
    expect(extracted.features.hasVerifiedPassAfterEdit).toBe(true)
    expect(extracted.features.hasErrorRecoveryArc).toBe(true)
    expect(extracted.cloudRequestIds).toEqual(["req_cloud_1"])

    const seller = generateNostrKeypair()
    const { usageGrant, prohibitions } = buildTraceUsageGrant("private")
    const quote: BrokerQuoteV1 = {
      quoteId: "quote_test_001",
      sellerAccountId: "acc_seller_1",
      sellerPubkeyHex: seller.pubkeyHex,
      visibility: "private",
      attribution: "none",
      termsVersion: TRACE_PURCHASE_TERMS_VERSION,
      termsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
      usageGrant,
      prohibitions: [...prohibitions],
      perTraceOffers: [
        {
          trajectoryId: extracted.trajectoryId,
          stepsDigest: extracted.stepsDigest,
          artifactSha256: extracted.artifactSha256,
          accepted: true,
          payoutSats: 480,
          provenance: "openagents_verified",
          scoreBreakdown: {
            outcomeScore: 1,
            recoveryScore: 1,
            complexityScore: 0.27,
            noveltyScore: 0.35,
            provenanceMultiplier: 1,
            visibilityMultiplier: 1
          }
        }
      ],
      totalPayoutSats: 480,
      expiresAtMs: Date.now() + 600_000,
      brokerSignature: "sig_stub"
    }

    const paymentHash = sha256Hex("preimage_secret_1")
    const { signedEvent } = buildAndSignTraceSaleAgreement({
      quote,
      bolt11: "lnbc4800n1ptestinvoice000000000000000000",
      paymentHash,
      traces: [
        {
          trajectoryId: extracted.trajectoryId,
          stepsDigest: extracted.stepsDigest,
          artifactSha256: extracted.artifactSha256,
          byteLength: extracted.byteLength,
          payoutSats: 480
        }
      ],
      privateKeyHex: seller.privateKeyHex
    })

    expect(signedEvent.kind).toBe(TRACE_SALE_AGREEMENT_KIND)
    const verified = verifyTraceSaleAgreement(signedEvent, quote)
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.agreement.usageGrant.publicDisplayOnOpenAgents).toBe(false)
      expect(verified.agreement.prohibitions.length).toBe(1)
    }

    // Tamper visibility on quote -> must fail verification
    const publicGrants = buildTraceUsageGrant("public")
    const mismatchedQuote: BrokerQuoteV1 = {
      ...quote,
      visibility: "public",
      usageGrant: publicGrants.usageGrant,
      prohibitions: [...publicGrants.prohibitions]
    }
    const rejected = verifyTraceSaleAgreement(signedEvent, mismatchedQuote)
    expect(rejected.ok).toBe(false)
  })
})
