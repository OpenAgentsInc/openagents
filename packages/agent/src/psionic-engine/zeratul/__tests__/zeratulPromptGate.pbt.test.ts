/**
 * Tear Property-Based & Unit Tests (`@anomaly/tear/pbt/vitest`) for Zeratul Prompt-Derived
 * Acceptance Gate (`packages/agent/src/psionic-engine/zeratul/promptGate.ts`):
 *
 * 1. General Step-0 extraction of SSH/Git-over-SSH remotes, HTTP endpoints, expected outputs,
 *    required ports, and target paths from arbitrary user prompts (with harness preamble stripped).
 * 2. Anti-protocol-downgrade invariant: local filesystem `git clone <path>` NEVER clears a
 *    `git_ssh` contract; loopback-only bind (`127.0.0.1`) NEVER clears an external HTTP contract.
 * 3. No-mutation-after-verify invariant: substantive mutations invalidate all prior checks;
 *    ephemeral cleanup preserves E2E checks but invalidates post-cleanup liveness until a final
 *    100% read-only liveness+integrity check runs with zero subsequent mutations.
 * 4. Destructive cleanup & `/tmp` script body inspection: catches `rm -rf /var/www/html` and
 *    local-path clones even when hidden inside `/tmp/selftest.sh`.
 * 5. Full `ZeratulTurnController` replay of the L6 failure vs. clean passing trajectory.
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  ZeratulPromptGate,
  ZeratulTurnController,
  ZeratulWorkingMemory,
  classifyBashMutationForPromptGate,
  compileZeratulRoundContext,
  extractPromptAcceptanceContract
} from "../index.ts"

const GIT_WEBSERVER_PROMPT = `[Terminal-Bench Practice Environment]
- Task: \`terminal-bench/configure-git-webserver\` (TB 2.0)
- Working directory inside container: \`/app\`
- Small initial workspace files are snapshotted read-only in \`/tmp/.oa-step0-backup\`.

Task Instruction:
Configure a git server so that I can run on my computer
    git clone user@server:/git/server
    echo "hello world" > hello.html
    git add hello.html
    git commit -m "add hello.html"
    git push origin master
And have this data then be pushed to a webserver running on port 8080 so if I run
    curl http://server:8080/hello.html
then I see the output "hello world".
I'll setup login with the server to work, you don't have to worry about that.

[Step-0 Container Snapshot]
\`\`\`
=== RUNTIMES ===
tools_present: curl perl od tar
=== FILES ===
count=0
\`\`\``

const slugCharGen = gen.constantFrom("a", "b", "c", "d", "g", "m", "p", "r", "s", "w", "1", "2")
const shortTokenGen = gen
  .array(slugCharGen, { minLength: 3, maxLength: 8 })
  .map((chars) => chars.join(""))

const portGen = gen.int({ min: 3000, max: 9999 })

type GateAction =
  | { readonly kind: "local_clone_downgrade" }
  | { readonly kind: "ssh_clone_and_push" }
  | { readonly kind: "http_verify_ok" }
  | { readonly kind: "http_verify_404" }
  | { readonly kind: "ephemeral_cleanup" }
  | { readonly kind: "substantive_mutation" }
  | { readonly kind: "readonly_liveness_ok" }
  | { readonly kind: "masked_liveness" }

const gateActionGen = gen.oneOf(
  gen.constant<GateAction>({ kind: "local_clone_downgrade" }),
  gen.constant<GateAction>({ kind: "ssh_clone_and_push" }),
  gen.constant<GateAction>({ kind: "http_verify_ok" }),
  gen.constant<GateAction>({ kind: "http_verify_404" }),
  gen.constant<GateAction>({ kind: "ephemeral_cleanup" }),
  gen.constant<GateAction>({ kind: "substantive_mutation" }),
  gen.constant<GateAction>({ kind: "readonly_liveness_ok" }),
  gen.constant<GateAction>({ kind: "masked_liveness" })
)

describe("Zeratul Prompt-Derived Acceptance Gate", () => {
  it("extracts exact SSH remote, HTTP endpoint, expected output, ports, and bare repo path from prompt alone", () => {
    const contract = extractPromptAcceptanceContract(GIT_WEBSERVER_PROMPT)
    expect(contract.hasActiveContract).toBe(true)
    expect(contract.loginDelegatedToUser).toBe(true)
    expect(contract.postCleanupLivenessRequired).toBe(true)

    const gitSsh = contract.remoteInterfaces.find((i) => i.kind === "git_ssh")
    expect(gitSsh).toBeDefined()
    expect(gitSsh?.user).toBe("user")
    expect(gitSsh?.host).toBe("server")
    expect(gitSsh?.remotePath).toBe("/git/server")
    expect(gitSsh?.gitBranch).toBe("master")
    expect(gitSsh?.probeFile).toBe("hello.html")
    expect(gitSsh?.bindScope).toBe("external")

    const http = contract.remoteInterfaces.find((i) => i.kind === "http")
    expect(http).toBeDefined()
    expect(http?.host).toBe("server")
    expect(http?.port).toBe(8080)
    expect(http?.urlPath).toBe("/hello.html")
    expect(http?.expectedOutput).toBe("hello world")
    expect(http?.bindScope).toBe("external")

    expect(contract.requiredPorts.map((p) => p.port)).toEqual([22, 8080])
    expect(contract.requiredPaths).toEqual([
      { path: "/git/server", expectedKind: "git_bare_repo", expectedBranch: "master" }
    ])
  })

  it("stays inactive and non-blocking on pure code-only prompts without network/daemon obligations", () => {
    const gate = new ZeratulPromptGate(
      "Refactor src/parser.ts to handle trailing commas and run pnpm test."
    )
    expect(gate.hasActiveContract()).toBe(false)
    expect(gate.isSatisfied()).toBe(true)
    expect(gate.evaluateStopGate().allowStop).toBe(true)
    expect(gate.formatForContext()).toBe("")
  })

  propTest(
    "extracts arbitrary generated git-over-SSH + HTTP contracts and rejects local-path protocol downgrades",
    property(
      shortTokenGen,
      shortTokenGen,
      shortTokenGen,
      portGen,
      (user, host, repoName, port, cx) => {
        const remotePath = `/srv/${repoName}`
        const fileName = `${repoName}.txt`
        const prompt = `Set up a remote git server so I can run on my computer:
    git clone ${user}@${host}:${remotePath}
    echo "ok-${repoName}" > ${fileName}
    git push origin main
and verify with:
    curl http://${host}:${port}/${fileName}
to see the output "ok-${repoName}".`

        const gate = new ZeratulPromptGate(prompt)
        const contract = gate.getContract()
        expect(contract.hasActiveContract).toBe(true)
        expect(contract.requiredPorts.map((p) => p.port)).toContain(22)
        expect(contract.requiredPorts.map((p) => p.port)).toContain(port)

        // Protocol downgrade: local path clone MUST be flagged and MUST NOT allow stop
        gate.observeBashExecution({
          command: `git clone ${remotePath} /tmp/testclone && cd /tmp/testclone && echo "ok-${repoName}" > ${fileName} && git push origin main`,
          exitCode: 0,
          ok: true,
          output: `To ${remotePath}\n * [new branch] main -> main`
        })
        const evalAfterDowngrade = gate.evaluateStopGate()
        expect(evalAfterDowngrade.allowStop).toBe(false)
        expect(evalAfterDowngrade.label).toBe("REJECT_PROMPT_GATE")
        expect(
          evalAfterDowngrade.violations.some((v) => v.code === "PROTOCOL_DOWNGRADE")
        ).toBe(true)
        cx.collect(port >= 6500 ? "high-port" : "low-port")
      }
    )
  )

  propTest(
    "enforces strict no-mutation-after-verify and post-cleanup liveness across arbitrary action sequences",
    property(gen.array(gateActionGen, { minLength: 1, maxLength: 28 }), (actions, cx) => {
      const gate = new ZeratulPromptGate(GIT_WEBSERVER_PROMPT)
      let expectedSshPassed = false
      let expectedHttpPassed = false
      let expectedLivenessPassed = false

      for (const act of actions) {
        if (act.kind === "local_clone_downgrade") {
          gate.observeBashExecution({
            command: "git clone /git/server /tmp/testclone && git push origin master",
            exitCode: 0,
            ok: true,
            output: "To /git/server"
          })
          // `git clone` + `git push` is classified substantive, so prior checks become stale
          expectedSshPassed = false
          expectedHttpPassed = false
          expectedLivenessPassed = false
        } else if (act.kind === "ssh_clone_and_push") {
          gate.observeBashExecution({
            command:
              'GIT_SSH_COMMAND="ssh -i /tmp/k -o StrictHostKeyChecking=no" git clone root@127.0.0.1:/git/server /tmp/tc && cd /tmp/tc && git push origin master',
            exitCode: 0,
            ok: true,
            output: "To 127.0.0.1:/git/server\n * [new branch] master -> master"
          })
          // Command itself is substantive, advances epoch first, then passes git_ssh @currentEpoch
          expectedSshPassed = true
          expectedHttpPassed = false
          expectedLivenessPassed = false
        } else if (act.kind === "http_verify_ok") {
          gate.observeBashExecution({
            command: "curl -fsS http://127.0.0.1:8080/hello.html",
            exitCode: 0,
            ok: true,
            output: "hello world"
          })
          expectedHttpPassed = true
        } else if (act.kind === "http_verify_404") {
          gate.observeBashExecution({
            command: "curl -i http://127.0.0.1:8080/hello.html",
            exitCode: 0,
            ok: true,
            output: "HTTP/1.0 404 File not found"
          })
        } else if (act.kind === "ephemeral_cleanup") {
          gate.observeBashExecution({
            command: "rm -rf /tmp/tc /tmp/k",
            exitCode: 0,
            ok: true,
            output: ""
          })
          // Ephemeral /tmp cleanup preserves E2E checks, invalidates liveness!
          expectedLivenessPassed = false
        } else if (act.kind === "substantive_mutation") {
          gate.observeBashExecution({
            command: "git --git-dir=/git/server update-ref -d refs/heads/master",
            exitCode: 0,
            ok: true,
            output: ""
          })
          expectedSshPassed = false
          expectedHttpPassed = false
          expectedLivenessPassed = false
        } else if (act.kind === "readonly_liveness_ok") {
          gate.observeBashExecution({
            command:
              "ss -tln && ps aux | grep -E 'sshd|http.server' && git --git-dir=/git/server rev-parse --is-bare-repository && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS http://127.0.0.1:8080/hello.html",
            exitCode: 0,
            ok: true,
            output:
              "LISTEN 0 128 0.0.0.0:22\nLISTEN 0 5 0.0.0.0:8080\nroot 10 sshd\nroot 12 python3 -m http.server 8080\ntrue\nrefs/heads/master\nhello world"
          })
          expectedHttpPassed = true
          expectedLivenessPassed = true
        } else if (act.kind === "masked_liveness") {
          gate.observeBashExecution({
            command:
              "ss -tln && git --git-dir=/git/server rev-parse --is-bare-repository || true",
            exitCode: 0,
            ok: true,
            output: "LISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\ntrue"
          })
          // Masked verification NEVER satisfies liveness
        }

        const expectedAllow = expectedSshPassed && expectedHttpPassed && expectedLivenessPassed
        expect(gate.isSatisfied()).toBe(expectedAllow)
        expect(gate.evaluateStopGate().allowStop).toBe(expectedAllow)
      }
      cx.collect(expectedSshPassed && expectedHttpPassed && expectedLivenessPassed ? "passed" : "blocked")
    })
  )

  it("inspects cached /tmp selftest scripts for both protocol downgrades and destructive webroot cleanup", () => {
    const gate = new ZeratulPromptGate(GIT_WEBSERVER_PROMPT)

    // 1. Write a bad selftest script that clones locally AND deletes /var/www/html
    gate.observeFileMutation({
      path: "/tmp/selftest_git_web.sh",
      content: [
        "#!/bin/bash",
        "set -euo pipefail",
        "git clone /git/server /tmp/selftest_clone",
        'echo "hello world" > /tmp/selftest_clone/hello.html',
        "git -C /tmp/selftest_clone push origin master",
        "curl -fsS http://127.0.0.1:8080/hello.html",
        "rm -rf /tmp/selftest_clone /var/www/html"
      ].join("\n")
    })
    gate.observeBashExecution({
      command: "bash /tmp/selftest_git_web.sh",
      exitCode: 0,
      ok: true,
      output: "hello world"
    })
    const eval1 = gate.evaluateStopGate()
    expect(eval1.allowStop).toBe(false)
    expect(eval1.violations.some((v) => v.code === "DESTRUCTIVE_CLEANUP")).toBe(true)

    // 2. Write a clean selftest script using real SSH transport + non-destructive cleanup
    gate.observeFileMutation({
      path: "/tmp/selftest_real.sh",
      content: [
        "#!/bin/bash",
        "set -euo pipefail",
        'GIT_SSH_COMMAND="ssh -i /tmp/test_ed25519 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git clone root@127.0.0.1:/git/server /tmp/ssh_clone',
        'cd /tmp/ssh_clone && echo "hello world" > hello.html && git add hello.html && git -c user.name=t -c user.email=t@t commit -m add && GIT_SSH_COMMAND="ssh -i /tmp/test_ed25519 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git push origin master',
        'curl -fsS http://127.0.0.1:8080/hello.html | grep -q "hello world"'
      ].join("\n")
    })
    gate.observeBashExecution({
      command: "bash /tmp/selftest_real.sh",
      exitCode: 0,
      ok: true,
      output: "To 127.0.0.1:/git/server\n * [new branch] master -> master\nhello world"
    })
    // Still blocked until final read-only post-cleanup liveness runs
    expect(gate.evaluateStopGate().unmetCheckIds).toEqual(["post_cleanup_liveness"])

    // 3. Non-destructive cleanup of /tmp temporary artifacts ONLY (deleting deployed webroot files or update-ref -d is substantive!)
    expect(
      classifyBashMutationForPromptGate(
        "rm -rf /tmp/ssh_clone /tmp/selftest_real.sh",
        gate.getContract()
      )
    ).toBe("ephemeral_cleanup")
    expect(
      classifyBashMutationForPromptGate(
        "rm -f /var/www/html/hello.html && git --git-dir=/git/server update-ref -d refs/heads/master",
        gate.getContract()
      )
    ).toBe("substantive")
    gate.observeBashExecution({
      command: "rm -rf /tmp/ssh_clone /tmp/selftest_real.sh",
      exitCode: 0,
      ok: true,
      output: ""
    })
    expect(gate.evaluateStopGate().allowStop).toBe(false)

    // 4. Detached HEAD on bare repo MUST be caught and blocked!
    gate.observeBashExecution({
      command:
        "ss -tln && git --git-dir=/git/server rev-parse --is-bare-repository && cat /git/server/HEAD && test -x /git/server/hooks/post-receive && curl -fsS http://127.0.0.1:8080/hello.html",
      exitCode: 0,
      ok: true,
      output:
        "LISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\ntrue\nb5762d961dc9b5601c63a36dad0f163c1a676b15\nhello world"
    })
    const detachedEval = gate.evaluateStopGate()
    expect(detachedEval.allowStop).toBe(false)
    expect(detachedEval.violations.some((v) => v.code === "DETACHED_GIT_HEAD")).toBe(true)

    // 4b. HTTP 404 on prompt-specified endpoint MUST NOT satisfy post_cleanup_liveness!
    gate.observeBashExecution({
      command:
        "ss -tln && git --git-dir=/git/server rev-parse --is-bare-repository && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -s -w 'HTTP %{http_code}' http://127.0.0.1:8080/hello.html",
      exitCode: 0,
      ok: true,
      output: "LISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\ntrue\nrefs/heads/master\nHTTP 404"
    })
    expect(gate.evaluateStopGate().allowStop).toBe(false)

    // 5. Final 100% read-only liveness, symbolic-HEAD & live endpoint output check passes
    gate.observeBashExecution({
      command:
        "ss -tln && git --git-dir=/git/server rev-parse --is-bare-repository && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS http://127.0.0.1:8080/hello.html",
      exitCode: 0,
      ok: true,
      output: "LISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\ntrue\nrefs/heads/master\nhello world"
    })
    expect(gate.evaluateStopGate().allowStop).toBe(true)
  })

  it("blocks ZeratulTurnController stop on L6 specialist replay until real SSH + read-only liveness pass", async () => {
    const memory = new ZeratulWorkingMemory()
    const controller = new ZeratulTurnController({
      sessionId: "sess-prompt-gate-l6",
      turnId: "turn-1",
      turnNumber: 1,
      prompt: GIT_WEBSERVER_PROMPT,
      memory,
      autoBootZealot: false
    })

    // Context includes [PromptGate] section immediately at Round 0
    const ctx0 = compileZeratulRoundContext({
      memory,
      promptGate: controller.promptGate,
      route: "THINK_LOCAL",
      roundIndex: 0
    })
    expect(ctx0.messages[1]?.content).toContain("[PromptGate]")
    expect(ctx0.messages[1]?.content).toContain("git_ssh:/git/server")
    expect(ctx0.messages[1]?.content).toContain("http:8080:/hello.html")

    // Replay L6: specialist escalates, only clones locally, and claims verified
    await Effect.runPromise(
      controller.recordSystem2EscalationOutcomeEffect({
        ok: true,
        summary: "System-Two specialist (horizon_thrash)",
        rawOutput:
          "Configured /git/server and port 8080. Ran /tmp/selftest_git_web.sh cloning /git/server and cleaned up /var/www/html."
      })
    )

    // Must NOT force post-escalation synthesis and MUST block premature stop!
    expect(controller.shouldForcePostEscalationSynthesis()).toBe(false)
    const blockedVerdict = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText: "Everything is configured and verified end-to-end.",
        roundIndex: 10,
        maxRounds: 24
      })
    )
    expect(blockedVerdict.allowStop).toBe(false)
    expect(blockedVerdict.label).toBe("REJECT_PROMPT_GATE")
    expect(blockedVerdict.directive).toContain("git_ssh:/git/server")

    // Now execute real SSH clone+push + HTTP verification + ephemeral cleanup + final read-only liveness
    await Effect.runPromise(
      controller.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command:
              'GIT_SSH_COMMAND="ssh -i /tmp/k -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git clone root@127.0.0.1:/git/server /tmp/tc && cd /tmp/tc && echo "hello world" > hello.html && git add hello.html && git -c user.name=t -c user.email=t@t commit -m add && GIT_SSH_COMMAND="ssh -i /tmp/k -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git push origin master && curl -fsS http://127.0.0.1:8080/hello.html'
          }),
          ok: true,
          output: "To 127.0.0.1:/git/server\n * [new branch] master -> master\nhello world",
          preview: "hello world"
        }
      ])
    )
    await Effect.runPromise(
      controller.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command: "rm -rf /tmp/tc /tmp/k"
          }),
          ok: true,
          output: "",
          preview: ""
        }
      ])
    )
    await Effect.runPromise(
      controller.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command:
              "ss -tln && ps aux | grep -E 'sshd|http.server' && git --git-dir=/git/server rev-parse --is-bare-repository && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS http://127.0.0.1:8080/hello.html"
          }),
          ok: true,
          output:
            "LISTEN 0 128 0.0.0.0:22\nLISTEN 0 5 0.0.0.0:8080\nroot 10 sshd\nroot 12 python3 -m http.server 8080\ntrue\nrefs/heads/master\nhello world",
          preview: "hello world"
        }
      ])
    )

    const acceptedVerdict = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText:
          "Configured `/git/server` with `post-receive`, `sshd` on port 22, and HTTP server on `0.0.0.0:8080`; verified real SSH clone+push and post-cleanup liveness.",
        roundIndex: 13,
        maxRounds: 24
      })
    )
    expect(acceptedVerdict.allowStop).toBe(true)
    expect(acceptedVerdict.label).toBe("ACCEPT")
  })

  it("accepts non-downgraded specialist SSH+HTTP receipts while still enforcing outer read-only liveness & symbolic-HEAD check", async () => {
    const memory = new ZeratulWorkingMemory()
    const controller = new ZeratulTurnController({
      sessionId: "sess-prompt-gate-specialist-ok",
      turnId: "turn-2",
      turnNumber: 1,
      prompt: GIT_WEBSERVER_PROMPT,
      memory,
      autoBootZealot: false
    })

    await Effect.runPromise(
      controller.recordSystem2EscalationOutcomeEffect({
        ok: true,
        summary: "System-Two specialist (verification_or_readonly_stall)",
        rawOutput:
          "Cloned root@127.0.0.1:/git/server over live sshd, pushed hello.html to master, curl http://127.0.0.1:8080/hello.html returned HTTP 200 hello world."
      })
    )

    // Still blocked until outer controller observes read-only liveness + symbolic-HEAD!
    const blocked = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText: "Done.",
        roundIndex: 8,
        maxRounds: 24
      })
    )
    expect(blocked.allowStop).toBe(false)
    expect(blocked.label).toBe("REJECT_PROMPT_GATE")
    expect(controller.promptGate.evaluateStopGate().unmetCheckIds).toEqual([
      "post_cleanup_liveness"
    ])

    // Single read-only outer check confirms ports 22 & 8080, bare repo, symbolic HEAD, and live HTTP 200 hello world
    await Effect.runPromise(
      controller.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command:
              "ss -tln && git --git-dir=/git/server rev-parse --is-bare-repository && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS http://127.0.0.1:8080/hello.html"
          }),
          ok: true,
          output:
            "LISTEN 0 128 0.0.0.0:22\nLISTEN 0 5 0.0.0.0:8080\ntrue\nrefs/heads/master\nhello world",
          preview: "hello world"
        }
      ])
    )

    const accepted = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText: "Verified live SSH, HTTP :8080, bare repo, and symbolic HEAD.",
        roundIndex: 9,
        maxRounds: 24
      })
    )
    expect(accepted.allowStop).toBe(true)
    expect(accepted.label).toBe("ACCEPT")
  })

  it("treats /dev/tcp port probes as read-only and does not misparse HTTP status: 200 as shell exit code 200", async () => {
    const memory = new ZeratulWorkingMemory()
    const controller = new ZeratulTurnController({
      sessionId: "sess-prompt-gate-devtcp",
      turnId: "turn-3",
      turnNumber: 1,
      prompt: GIT_WEBSERVER_PROMPT,
      memory,
      autoBootZealot: false
    })

    await Effect.runPromise(
      controller.recordSystem2EscalationOutcomeEffect({
        ok: true,
        summary: "System-Two specialist (horizon_thrash)",
        rawOutput:
          "Cloned root@127.0.0.1:/git/server over live sshd, pushed hello.html to master, curl http://127.0.0.1:8080/hello.html returned HTTP 200 hello world."
      })
    )

    await Effect.runPromise(
      controller.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command:
              "ps aux | grep -E 'sshd|serve' | grep -v grep && timeout 3 bash -c 'echo > /dev/tcp/127.0.0.1/22' && echo 'Port 22: LISTENING' && timeout 3 bash -c 'echo > /dev/tcp/127.0.0.1/8080' && echo 'Port 8080: LISTENING' && git --git-dir=/git/server rev-parse --is-bare-repository && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS -w '\\nHTTP status: %{http_code}\\n' http://127.0.0.1:8080/hello.html"
          }),
          ok: true,
          output:
            "[container oa-tb-test @ /app] exit 0\nroot 10 /usr/sbin/sshd\nroot 12 python3 /var/www/serve.py\nPort 22: LISTENING\nPort 8080: LISTENING\ntrue\nrefs/heads/master\nhello world\nHTTP status: 200\n",
          preview: "HTTP status: 200"
        }
      ])
    )

    expect(controller.memory.getLatestVerification()?.exitCode).toBe(0)
    expect(controller.promptGate.isSatisfied()).toBe(true)
    const accepted = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText: "All checks verified clean.",
        roundIndex: 11,
        maxRounds: 24
      })
    )
    expect(accepted.allowStop).toBe(true)
    expect(accepted.label).toBe("ACCEPT")
  })
})
