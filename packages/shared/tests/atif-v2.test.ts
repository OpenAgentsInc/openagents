import { describe, expect, it } from "vitest"
import {
  ATIF_EXT_HARBOR_V1,
  ATIF_EXT_OPENAGENTS_TRACE,
  ATIF_EXT_SYSTEMONE,
  ATIF_V2_SCHEMA_VERSION,
  consolidateAtifEvents,
  detectAtifFormat,
  downgradeV2RecordsToV1Document,
  inferCanonicalAction,
  normalizeInclusiveStepMetrics,
  parseAndValidateAtif,
  parseAtifJsonlRecords,
  upgradeAnyAtifToV2Jsonl
} from "../src/atif-traces.ts"
import {
  convertConversationImport,
  detectConversationImportFormat
} from "../src/atif-conversation-import.ts"

const HARBOR_REFERENCE_EVENTS_JSONL = [
  '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events","create_time":"2026-10-30T18:00:00Z"}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-0","timestamp":"2026-10-30T18:00:00Z","trajectory":{"agent":{"name":"claude-code","version":"2.0.15","model":{"name":"claude-sonnet-4-5","provider":"anthropic"}},"environments":[{"os":"linux","cwd":"/workspace"}]}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-1","timestamp":"2026-10-30T18:00:01Z","step":{"source":"user","content":[{"text":"Run pytest on auth."}]}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-2","timestamp":"2026-10-30T18:00:02Z","response_id":"msg_01","step":{"source":"agent","content":[{"reasoning":{"text":"I\'ll run pytest on test_auth.py."}}],"metrics":{"input_tokens":1200,"output_tokens":0,"cache_read_tokens":1000}}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-3","timestamp":"2026-10-30T18:00:03Z","response_id":"msg_01","step":{"source":"agent","content":[{"text":"Running pytest now."},{"action_id":"toolu_01"}],"actions":[{"action_id":"toolu_01","type":"tool","name":"Bash","arguments":{"command":"pytest test_auth.py"},"canonical":{"shell_command":{"cwd":"/workspace","command":"pytest test_auth.py"}}}],"stop_reason":"tools","metrics":{"input_tokens":1200,"output_tokens":45,"cache_read_tokens":1000,"cost_usd":0.0015,"cost_source":"reported"}}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-4","timestamp":"2026-10-30T18:00:04Z","action":{"action_id":"toolu_01","output":[{"text":"1 passed in 0.12s"}],"canonical":{"shell_command":{"exit_code":0}},"end_time":"2026-10-30T18:00:04Z"}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-5","timestamp":"2026-10-30T18:00:05Z","response_id":"msg_bad","step":{"source":"agent","content":[{"text":" accidental extra edit..."}],"stop_reason":"cancelled","metrics":{"input_tokens":1300,"output_tokens":10,"cache_read_tokens":1200}}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-6","branch":{"after_event_id":"ev-4"},"timestamp":"2026-10-30T18:00:06Z","response_id":"msg_02","step":{"source":"agent","content":[{"text":"All auth tests pass."}],"stop_reason":"completed","metrics":{"input_tokens":1300,"output_tokens":20,"cache_read_tokens":1200,"cost_usd":0.0008,"cost_source":"reported"}}}}',
  '{"type":"event","session_id":"sess-1","trajectory_id":"traj-1","event":{"event_id":"ev-7","timestamp":"2026-10-30T18:00:06Z","trajectory":{"status":"completed"}}}',
  '{"type":"extension","session_id":"sess-1","trajectory_id":"traj-1","extension":{"namespace":"com.example.annotation","data":{"id":"ann-1","step_id":3,"key":"accuracy","verdict":"POSITIVE","score":1.0}}}'
].join("\n")

describe("ATIF v2.0 Core, 3-Phase Consolidation & Migration (#14834)", () => {
  it("matches Harbor RFC 0004 reference session.atif-e.jsonl -> session.atif.jsonl consolidation", () => {
    expect(detectAtifFormat(HARBOR_REFERENCE_EVENTS_JSONL)).toBe("v2_events")
    const parsed = parseAtifJsonlRecords(HARBOR_REFERENCE_EVENTS_JSONL)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const consolidated = consolidateAtifEvents(parsed.records, {
      createTime: "2026-10-30T18:00:07Z"
    })
    expect(consolidated).toHaveLength(9)
    expect(consolidated[0]?.type).toBe("meta")
    if (consolidated[0]?.type === "meta") {
      expect(consolidated[0].meta.schema_version).toBe("ATIF-v2.0")
      expect(consolidated[0].meta.document_type).toBe("trajectories")
      expect(consolidated[0].meta.manifest?.trajectories).toHaveLength(2)
    }

    // Session rollup: 4 native steps (3 trunk + 1 retry), cost omitted because retry omitted cost_usd
    const sess = consolidated[1]
    expect(sess?.type).toBe("session")
    if (sess?.type === "session") {
      expect(sess.session.final_metrics).toEqual({
        total_input_tokens: 3800,
        total_output_tokens: 75,
        total_cache_read_tokens: 3400,
        total_steps: 4,
        total_llm_calls: 3,
        total_duration_ms: 5000
      })
    }

    // Trunk trajectory (`traj-1`): 3 steps, all-or-nothing cost included ($0.0023)
    const trunk = consolidated[2]
    expect(trunk?.type).toBe("trajectory")
    if (trunk?.type === "trajectory") {
      expect(trunk.trajectory_id).toBe("traj-1")
      expect(trunk.trajectory.child_trajectory_ids).toEqual(["traj-1#retry-1"])
      expect(trunk.trajectory.final_metrics?.total_cost_usd).toBe(0.0023)
      expect(trunk.trajectory.final_metrics?.cost_source).toBe("reported")
    }

    // Folded Step 2 (`ev-2` + `ev-3` + `R2` `ev-4` action update)
    const step2 = consolidated[4]
    expect(step2?.type).toBe("step")
    if (step2?.type === "step") {
      expect(step2.step.step_id).toBe(2)
      expect(step2.step.event_ids).toEqual(["ev-2", "ev-3"])
      expect(step2.step.end_time).toBe("2026-10-30T18:00:04Z")
      expect(step2.step.actions?.[0]?.event_ids).toEqual(["ev-3", "ev-4"])
      expect(step2.step.actions?.[0]?.canonical).toEqual({
        type: "shell_command",
        shell_command: {
          cwd: "/workspace",
          command: "pytest test_auth.py",
          exit_code: 0
        }
      })
      expect(step2.step.metrics?.response_id).toBe("msg_01")
    }

    // Extracted off-trunk Delta retry branch (`traj-1#retry-1`)
    const retryTraj = consolidated[6]
    expect(retryTraj?.type).toBe("trajectory")
    if (retryTraj?.type === "trajectory") {
      expect(retryTraj.trajectory_id).toBe("traj-1#retry-1")
      expect(retryTraj.trajectory.parent_trajectory_id).toBe("traj-1")
      expect(retryTraj.trajectory.parent_reason).toBe("retry")
      expect(retryTraj.trajectory.parent_step_id).toBe(2)
      expect(retryTraj.trajectory.parent_steps_excluded).toBe(true)
      expect(retryTraj.trajectory.status).toBe("cancelled")
      expect(retryTraj.trajectory.first_step_id).toBe(3)
    }

    // Pass-through extension record
    expect(consolidated[8]?.type).toBe("extension")

    // `parseAndValidateAtif` accepts `.atif-e.jsonl` directly and emits consolidated ATIF-v2.0
    const validated = parseAndValidateAtif(HARBOR_REFERENCE_EVENTS_JSONL)
    expect(validated.ok).toBe(true)
    if (validated.ok) {
      expect(validated.parsed.schemaVersion).toBe(ATIF_V2_SCHEMA_VERSION)
      expect(validated.parsed.sourceHarness).toBe("claude")
      expect(validated.parsed.stepCount).toBe(3)
      expect(validated.parsed.toolCallCount).toBe(1)
    }
  })

  it("upgrades archival ATIF-v1.8 JSON with subagents & System One spans to ATIF-v2.0 and round-trips", () => {
    const v1Doc = {
      schema_version: "ATIF-v1.8",
      session_id: "sess-oa-1",
      trajectory_id: "sess-oa-1",
      agent: {
        name: "psionic-code",
        version: "0.2.0",
        model_name: "google/gemini-4-neon",
        extra: { provider: "openagents", reasoning_effort: "high" }
      },
      steps: [
        {
          step_id: 1,
          timestamp: "2026-12-18T10:00:00Z",
          source: "user",
          message: "Check auth and spawn subagent"
        },
        {
          step_id: 2,
          timestamp: "2026-12-18T10:00:02Z",
          source: "agent",
          model_name: "google/gemini-4-neon",
          reasoning_content: "Delegating search.",
          message: "Spawning subagent.",
          tool_calls: [
            {
              tool_call_id: "call_sub_1",
              function_name: "agent",
              arguments: { subagent_type: "explore", prompt: "Find auth" }
            }
          ],
          observation: {
            results: [
              {
                source_call_id: "call_sub_1",
                content: "Found src/auth.ts",
                subagent_trajectory_ref: [
                  { session_id: "sub-1", trajectory_id: "sub-1", extra: { agent: "explore" } }
                ]
              }
            ]
          },
          metrics: { prompt_tokens: 900, completion_tokens: 120, cached_tokens: 400, cost_usd: 0.004 }
        }
      ],
      subagent_trajectories: [
        {
          schema_version: "ATIF-v1.8",
          session_id: "sub-1",
          trajectory_id: "sub-1",
          agent: { name: "psionic-code-subagent", version: "0.2.0", model_name: "google/gemini-4-carbon" },
          steps: [
            { step_id: 1, source: "user", message: "Find auth" },
            { step_id: 2, source: "agent", message: "Found src/auth.ts" }
          ]
        }
      ],
      extra: {
        source_harness: "openagents",
        cwd: "/work/openagents",
        git_branch: "main",
        policy_manifest_digest: "a".repeat(64),
        component_spans: [{ spanId: "sp_1", kind: "doom_loop" }]
      }
    }

    const up = upgradeAnyAtifToV2Jsonl(JSON.stringify(v1Doc, null, 2))
    expect(up.ok).toBe(true)
    if (!up.ok) return
    expect(up.detectedKind).toBe("v1_json")

    const trajs = up.records.filter((r) => r.type === "trajectory")
    expect(trajs).toHaveLength(2)
    const rootTraj = trajs[0]!
    const childTraj = trajs[1]!
    if (rootTraj.type === "trajectory" && childTraj.type === "trajectory") {
      expect(rootTraj.trajectory.child_trajectory_ids).toEqual(["sub-1"])
      expect(rootTraj.trajectory.environments?.[0]?.cwd).toBe("/work/openagents")
      expect(rootTraj.trajectory.environments?.[0]?.vcs?.branch).toBe("main")
      expect(rootTraj.trajectory.extensions?.[ATIF_EXT_SYSTEMONE]?.["policy_manifest_digest"]).toBe(
        "a".repeat(64)
      )
      expect(rootTraj.trajectory.extensions?.[ATIF_EXT_OPENAGENTS_TRACE]?.["source_harness"]).toBe(
        "openagents"
      )
      expect(rootTraj.trajectory.extensions?.[ATIF_EXT_HARBOR_V1]?.["schema_version"]).toBe(
        "ATIF-v1.8"
      )

      expect(childTraj.trajectory.parent_trajectory_id).toBe("sess-oa-1")
      expect(childTraj.trajectory.parent_reason).toBe("subagent")
      expect(childTraj.trajectory.parent_action_id).toBe("call_sub_1")
      expect(childTraj.trajectory.parent_step_id).toBe(2)
      expect(childTraj.trajectory.ancestor_trajectory_ids).toEqual(["sess-oa-1"])
    }

    const downgraded = downgradeV2RecordsToV1Document(up.records)
    expect(downgraded["schema_version"]).toBe("ATIF-v1.8")
    expect(Array.isArray(downgraded["subagent_trajectories"])).toBe(true)
    expect((downgraded["subagent_trajectories"] as Array<unknown>).length).toBe(1)

    // Cloud conversation importer accepts native ATIF v2.0 `.atif.jsonl`
    expect(detectConversationImportFormat(up.jsonl)).toBe("atif_jsonl")
    const imported = convertConversationImport(up.jsonl)
    expect(imported.ok).toBe(true)
    if (imported.ok) {
      expect(imported.plan.source).toBe("openagents")
      expect(imported.plan.workspace).toBe("/work/openagents")
      expect(imported.plan.importedTurns).toBe(1)
    }
  })

  it("enforces cross-provider inclusive token normalization and 16 KiB preview truncation", () => {
    const anth = normalizeInclusiveStepMetrics(
      { inputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 200, outputTokens: 50 },
      "anthropic"
    )
    expect(anth).toEqual({
      input_tokens: 1100,
      output_tokens: 50,
      cache_read_tokens: 800,
      cache_write_tokens: 200
    })

    const gem = normalizeInclusiveStepMetrics(
      { inputTokens: 500, toolUsePromptTokens: 40, cacheReadTokens: 300, outputTokens: 60, reasoningTokens: 90 },
      "gemini"
    )
    expect(gem).toEqual({
      input_tokens: 540,
      output_tokens: 150,
      cache_read_tokens: 300,
      reasoning_tokens: 90
    })

    const canonShell = inferCanonicalAction({
      name: "run_command",
      arguments: { CommandLine: "pnpm test" },
      outputText: "Command exited with code 0",
      cwd: "/repo"
    })
    expect(canonShell).toEqual({
      type: "shell_command",
      shell_command: { cwd: "/repo", command: "pnpm test", exit_code: 0 }
    })

    // Codex array shell, apply_patch header extraction, write/append enum, and bare glob directory
    expect(
      inferCanonicalAction({
        name: "shell",
        arguments: { command: ["bash", "-lc", "git status -sb"] }
      })
    ).toEqual({
      type: "shell_command",
      shell_command: { command: "git status -sb" }
    })
    expect(
      inferCanonicalAction({
        name: "apply_patch",
        arguments: { patch: "*** Begin Patch\n*** Update File: src/app.ts\n@@\n" }
      })
    ).toEqual({
      type: "file_write",
      file_write: { path: "src/app.ts", operation: "edit" }
    })
    expect(
      inferCanonicalAction({
        name: "write_file",
        arguments: { Path: "/repo/out.txt", Append: true }
      })
    ).toEqual({
      type: "file_write",
      file_write: { path: "/repo/out.txt", operation: "append" }
    })
    expect(
      inferCanonicalAction({
        name: "glob",
        arguments: { pattern: "**/*.ts" }
      })
    ).toEqual({
      type: "file_list",
      file_list: { directory: ".", glob_pattern: "**/*.ts" }
    })
    expect(inferCanonicalAction({ name: "bash", arguments: {} })).toBeUndefined()

    // Oversized > 16 KiB step text truncates inline to 16 KiB with `urn:sha256:` blob metadata
    const huge = "x".repeat(24_000)
    const hugeEvents = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}',
      `{"type":"event","trajectory_id":"t-big","event":{"event_id":"e1","timestamp":"2026-12-18T00:00:00Z","step":{"source":"user","content":[{"text":"${huge}"}]}}}`
    ].join("\n")
    const upHuge = upgradeAnyAtifToV2Jsonl(hugeEvents)
    expect(upHuge.ok).toBe(true)
    if (upHuge.ok) {
      const stepRec = upHuge.records.find((r) => r.type === "step")
      expect(stepRec?.type).toBe("step")
      if (stepRec?.type === "step") {
        const part = stepRec.step.content?.[0]
        expect(part?.text?.length).toBe(16 * 1024)
        expect(part?.modified_fields?.["text"]?.truncation?.original_bytes).toBe(24_000)
        expect(part?.modified_fields?.["text"]?.truncation?.blob?.digest).toMatch(
          /^urn:sha256:[0-9a-f]{64}$/
        )
      }
    }
  })
})
