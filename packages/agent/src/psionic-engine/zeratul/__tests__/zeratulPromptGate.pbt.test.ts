/**
 * Tear Property-Based & Unit Tests (`@anomaly/tear/pbt/vitest`) for Zeratul Prompt-Derived
 * Acceptance Gate (`packages/agent/src/psionic-engine/zeratul/promptGate.ts`):
 *
 * 1. General Step-0 extraction of SSH/Git-over-SSH remotes, principals (`user@`), HTTP(S)
 *    endpoints, expected outputs, required ports, and target paths from arbitrary user prompts
 *    while ignoring public internet documentation URLs (`http://www.koth.org/...`, etc.).
 * 2. Anti-protocol & anti-principal downgrade invariants: local filesystem `git clone <path>`
 *    AND `root@` substitution when a non-root user is specified NEVER clear a `git_ssh` contract;
 *    loopback-only bind (`127.0.0.1`) NEVER clears an external HTTP contract.
 * 3. No-mutation-after-verify & client-workflow ephemeral cleanup: substantive mutations
 *    invalidate prior checks; ephemeral cleanup (`/tmp/*`, temporary SSH keys, or resetting a
 *    smoke commit/file on a conditional future-user-push workflow) preserves passed E2E checks
 *    while requiring a final 100% read-only liveness+integrity check.
 * 4. Read-only classifier & subpath HTTP matching: `ps aux | grep pypiserver/nginx`,
 *    `systemctl status`, `/dev/tcp`, and `/simple/<pkg>/` subpaths never falsely invalidate checks.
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
  extractPromptAcceptanceContract,
  extractProseChecklistForBrief,
  isReadOnlyBashCommand,
  isStrictlyReadOnlyForPromptGate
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
  | { readonly kind: "root_principal_downgrade" }
  | { readonly kind: "ssh_clone_and_push_exact_user" }
  | { readonly kind: "http_verify_ok" }
  | { readonly kind: "http_verify_404" }
  | { readonly kind: "ephemeral_tmp_cleanup" }
  | { readonly kind: "ephemeral_smoke_reset" }
  | { readonly kind: "substantive_daemon_restart" }
  | { readonly kind: "readonly_liveness_ok" }
  | { readonly kind: "masked_liveness" }

const gateActionGen = gen.oneOf(
  gen.constant<GateAction>({ kind: "local_clone_downgrade" }),
  gen.constant<GateAction>({ kind: "root_principal_downgrade" }),
  gen.constant<GateAction>({ kind: "ssh_clone_and_push_exact_user" }),
  gen.constant<GateAction>({ kind: "http_verify_ok" }),
  gen.constant<GateAction>({ kind: "http_verify_404" }),
  gen.constant<GateAction>({ kind: "ephemeral_tmp_cleanup" }),
  gen.constant<GateAction>({ kind: "ephemeral_smoke_reset" }),
  gen.constant<GateAction>({ kind: "substantive_daemon_restart" }),
  gen.constant<GateAction>({ kind: "readonly_liveness_ok" }),
  gen.constant<GateAction>({ kind: "masked_liveness" })
)

describe("Zeratul Prompt-Derived Acceptance Gate", () => {
  it("extracts exact SSH remote, user principal, HTTP endpoint, expected output, ports, and bare repo path from prompt alone", () => {
    const contract = extractPromptAcceptanceContract(GIT_WEBSERVER_PROMPT)
    expect(contract.hasActiveContract).toBe(true)
    expect(contract.loginDelegatedToUser).toBe(true)
    expect(contract.clientWorkflowConditional).toBe(true)
    expect(contract.postCleanupLivenessRequired).toBe(true)
    expect(contract.requiredUsers).toEqual(["user"])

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
    expect(http?.scheme).toBe("http")
    expect(http?.host).toBe("server")
    expect(http?.port).toBe(8080)
    expect(http?.urlPath).toBe("/hello.html")
    expect(http?.expectedOutput).toBe("hello world")
    expect(http?.bindScope).toBe("external")

    expect(contract.requiredPorts.map((p) => p.port)).toEqual([22, 8080])
    expect(contract.requiredPaths).toEqual([
      {
        path: "/git/server",
        expectedKind: "git_bare_repo",
        expectedBranch: "master",
        writableByUser: "user"
      }
    ])
  })

  it("stays inactive on pure code/build prompts and ignores public internet documentation URLs", () => {
    const codeGate = new ZeratulPromptGate(
      "Refactor src/parser.ts to handle trailing commas and run pnpm test."
    )
    expect(codeGate.hasActiveContract()).toBe(false)
    expect(codeGate.isSatisfied()).toBe(true)
    expect(codeGate.evaluateStopGate().allowStop).toBe(true)
    expect(codeGate.formatForContext()).toBe("")

    const upstreamUrlGate = new ZeratulPromptGate(
      "Build pMARS (http://www.koth.org/pmars/) from source with no X11 dependency using Debian package sources (https://deb.debian.org/debian)."
    )
    expect(upstreamUrlGate.hasActiveContract()).toBe(false)
    expect(upstreamUrlGate.isSatisfied()).toBe(true)
    expect(upstreamUrlGate.evaluateStopGate().allowStop).toBe(true)
  })

  it("preserves https scheme and extracts prose SSH git server specs", () => {
    const contract = extractPromptAcceptanceContract(
      "Set up a Git server that hosts a project over SSH at git@localhost:/git/project and deploys main to https://localhost:8443/index.html."
    )
    expect(contract.hasActiveContract).toBe(true)
    expect(contract.requiredUsers).toEqual(["git"])
    const gitSsh = contract.remoteInterfaces.find((r) => r.kind === "git_ssh")
    expect(gitSsh?.user).toBe("git")
    expect(gitSsh?.remotePath).toBe("/git/project")
    const https = contract.remoteInterfaces.find((r) => r.kind === "http")
    expect(https?.scheme).toBe("https")
    expect(https?.port).toBe(8443)
    expect(https?.urlPath).toBe("/index.html")
  })

  propTest(
    "extracts arbitrary generated git-over-SSH + HTTP contracts and rejects both local-path and root@ principal downgrades",
    property(
      shortTokenGen,
      shortTokenGen,
      shortTokenGen,
      portGen,
      (user, host, repoName, port, cx) => {
        const nonRootUser = user === "root" ? "devuser" : user
        const remotePath = `/srv/${repoName}`
        const fileName = `${repoName}.txt`
        const prompt = `Set up a remote git server so that I can run on my computer:
    git clone ${nonRootUser}@${host}:${remotePath}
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
        expect(contract.requiredUsers).toContain(nonRootUser)

        // 1. Protocol downgrade: local path clone MUST be flagged and MUST NOT allow stop
        gate.observeBashExecution({
          command: `git clone ${remotePath} /tmp/testclone && cd /tmp/testclone && echo "ok-${repoName}" > ${fileName} && git push origin main`,
          exitCode: 0,
          ok: true,
          output: `To ${remotePath}\n * [new branch] main -> main`
        })
        const evalAfterLocal = gate.evaluateStopGate()
        expect(evalAfterLocal.allowStop).toBe(false)
        expect(evalAfterLocal.violations.some((v) => v.code === "PROTOCOL_DOWNGRADE")).toBe(true)

        // 2. Principal downgrade: cloning as `root@` instead of `${nonRootUser}@` MUST be flagged
        gate.observeBashExecution({
          command: `GIT_SSH_COMMAND="ssh -i /tmp/k -o StrictHostKeyChecking=no" git clone root@127.0.0.1:${remotePath} /tmp/rc && cd /tmp/rc && git push origin main`,
          exitCode: 0,
          ok: true,
          output: `To 127.0.0.1:${remotePath}\n * [new branch] main -> main`
        })
        const evalAfterRoot = gate.evaluateStopGate()
        expect(evalAfterRoot.allowStop).toBe(false)
        expect(evalAfterRoot.violations.some((v) => v.code === "PRINCIPAL_DOWNGRADE")).toBe(true)
        cx.collect(port >= 6500 ? "high-port" : "low-port")
      }
    )
  )

  propTest(
    "enforces exact principal, no-substantive-mutation-after-verify, ephemeral smoke reset, and read-only liveness across arbitrary action sequences",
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
          expectedSshPassed = false
          expectedHttpPassed = false
          expectedLivenessPassed = false
        } else if (act.kind === "root_principal_downgrade") {
          gate.observeBashExecution({
            command:
              'GIT_SSH_COMMAND="ssh -i /tmp/k -o StrictHostKeyChecking=no" git clone root@127.0.0.1:/git/server /tmp/tc && cd /tmp/tc && git push origin master',
            exitCode: 0,
            ok: true,
            output: "To 127.0.0.1:/git/server\n * [new branch] master -> master"
          })
          expectedSshPassed = false
          expectedHttpPassed = false
          expectedLivenessPassed = false
        } else if (act.kind === "ssh_clone_and_push_exact_user") {
          gate.observeBashExecution({
            command:
              'GIT_SSH_COMMAND="ssh -i /tmp/k -o StrictHostKeyChecking=no" git clone user@server:/git/server /tmp/tc && cd /tmp/tc && git push origin master',
            exitCode: 0,
            ok: true,
            output: "To server:/git/server\n * [new branch] master -> master"
          })
          expectedSshPassed = true
          expectedHttpPassed = false
          expectedLivenessPassed = false
        } else if (act.kind === "http_verify_ok") {
          gate.observeBashExecution({
            command: "curl -fsS http://server:8080/hello.html",
            exitCode: 0,
            ok: true,
            output: "hello world"
          })
          expectedHttpPassed = true
        } else if (act.kind === "http_verify_404") {
          gate.observeBashExecution({
            command: "curl -i http://server:8080/hello.html",
            exitCode: 0,
            ok: true,
            output: "HTTP/1.0 404 File not found"
          })
        } else if (act.kind === "ephemeral_tmp_cleanup") {
          gate.observeBashExecution({
            command: "rm -rf /tmp/tc /tmp/k",
            exitCode: 0,
            ok: true,
            output: ""
          })
          expectedLivenessPassed = false
        } else if (act.kind === "ephemeral_smoke_reset") {
          gate.observeBashExecution({
            command:
              "rm -f /var/www/html/hello.html /home/user/.ssh/authorized_keys && git --git-dir=/git/server update-ref -d refs/heads/master",
            exitCode: 0,
            ok: true,
            output: ""
          })
          // On conditional client-push workflows, resetting the smoke commit/file preserves E2E receipts!
          expectedLivenessPassed = false
        } else if (act.kind === "substantive_daemon_restart") {
          gate.observeBashExecution({
            command: "pkill nginx && nginx",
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
              "id user && ss -tln && ps aux | grep -E 'sshd|nginx' && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS http://server:8080/hello.html",
            exitCode: 0,
            ok: true,
            output:
              "uid=1000(user) gid=1000(user)\nLISTEN 0 128 0.0.0.0:22\nLISTEN 0 5 0.0.0.0:8080\nroot 10 sshd\nroot 12 nginx\nrefs/heads/master\nhello world"
          })
          expectedHttpPassed = true
          expectedLivenessPassed = true
        } else if (act.kind === "masked_liveness") {
          gate.observeBashExecution({
            command:
              "id user && ss -tln && git --git-dir=/git/server symbolic-ref HEAD || true",
            exitCode: 0,
            ok: true,
            output: "uid=1000(user)\nLISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\nrefs/heads/master"
          })
        }

        const expectedAllow = expectedSshPassed && expectedHttpPassed && expectedLivenessPassed
        expect(gate.isSatisfied()).toBe(expectedAllow)
        expect(gate.evaluateStopGate().allowStop).toBe(expectedAllow)
      }
      cx.collect(expectedSshPassed && expectedHttpPassed && expectedLivenessPassed ? "passed" : "blocked")
    })
  )

  it("handles pypi-server subpaths (/simple/vectorops/) and ps | grep pypiserver/nginx without false invalidations", () => {
    expect(
      isReadOnlyBashCommand(
        "ps aux | grep pypiserver | grep -v grep | head -2; curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/simple/vectorops/"
      )
    ).toBe(true)
    expect(
      isStrictlyReadOnlyForPromptGate(
        "ps aux | grep -E 'sshd|nginx|pypiserver' && systemctl status nginx && service ssh status"
      )
    ).toBe(true)

    const pypiGate = new ZeratulPromptGate(
      "Build the `vectorops` package and host it on a local PyPI server at http://localhost:8080/simple so `pip install --index-url http://localhost:8080/simple vectorops` works."
    )
    expect(pypiGate.hasActiveContract()).toBe(true)
    expect(pypiGate.getContract().clientWorkflowConditional).toBe(false)

    // Verify exact interface via pip install against `/simple/` (with trailing slash!)
    pypiGate.observeBashExecution({
      command: "pip3 install --index-url http://localhost:8080/simple/ vectorops==0.1.0",
      exitCode: 0,
      ok: true,
      output: "Successfully installed vectorops-0.1.0"
    })
    expect(pypiGate.isSatisfied()).toBe(true)

    // Subsequent read-only check using subpath `/simple/vectorops/` + `grep pypiserver` MUST NOT invalidate!
    pypiGate.observeBashExecution({
      command:
        'ps aux | grep pypiserver | grep -v grep | head -2; curl -s -o /dev/null -w "index:%{http_code}\\n" http://localhost:8080/simple/vectorops/',
      exitCode: 0,
      ok: true,
      output: "index:200\n"
    })
    expect(pypiGate.isSatisfied()).toBe(true)
    expect(pypiGate.evaluateStopGate().allowStop).toBe(true)
  })

  it("inspects cached /tmp selftest scripts for protocol downgrades, destructive webroot removal, and detached HEAD", () => {
    const gate = new ZeratulPromptGate(GIT_WEBSERVER_PROMPT)

    // 1. Bad selftest script that clones locally AND deletes /var/www/html
    gate.observeFileMutation({
      path: "/tmp/selftest_git_web.sh",
      content: [
        "#!/bin/bash",
        "set -euo pipefail",
        "git clone /git/server /tmp/selftest_clone",
        'echo "hello world" > /tmp/selftest_clone/hello.html',
        "git -C /tmp/selftest_clone push origin master",
        "curl -fsS http://server:8080/hello.html",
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

    // 2. Clean selftest script using real SSH transport AS `user@server`
    gate.observeFileMutation({
      path: "/tmp/selftest_real.sh",
      content: [
        "#!/bin/bash",
        "set -euo pipefail",
        'GIT_SSH_COMMAND="ssh -i /tmp/test_ed25519 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git clone user@server:/git/server /tmp/ssh_clone',
        'cd /tmp/ssh_clone && echo "hello world" > hello.html && git add hello.html && git -c user.name=t -c user.email=t@t commit -m add && GIT_SSH_COMMAND="ssh -i /tmp/test_ed25519 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git push origin master',
        'curl -fsS http://server:8080/hello.html | grep -q "hello world"'
      ].join("\n")
    })
    gate.observeBashExecution({
      command: "bash /tmp/selftest_real.sh",
      exitCode: 0,
      ok: true,
      output: "To server:/git/server\n * [new branch] master -> master\nhello world"
    })
    expect(gate.evaluateStopGate().unmetCheckIds).toEqual(["post_cleanup_liveness"])

    // 3. Clean up `/tmp/*` AND reset temporary smoke commit/file (ephemeral on conditional workflow!)
    expect(
      classifyBashMutationForPromptGate(
        "rm -rf /tmp/ssh_clone /tmp/selftest_real.sh && rm -f /var/www/html/hello.html && git --git-dir=/git/server update-ref -d refs/heads/master",
        gate.getContract()
      )
    ).toBe("ephemeral_cleanup")
    gate.observeBashExecution({
      command:
        "rm -rf /tmp/ssh_clone /tmp/selftest_real.sh && rm -f /var/www/html/hello.html && git --git-dir=/git/server update-ref -d refs/heads/master",
      exitCode: 0,
      ok: true,
      output: ""
    })
    expect(gate.evaluateStopGate().unmetCheckIds).toEqual(["post_cleanup_liveness"])

    // 4. Detached HEAD on bare repo MUST be caught and blocked!
    gate.observeBashExecution({
      command:
        "id user && ss -tln && cat /git/server/HEAD && test -x /git/server/hooks/post-receive && curl -s -o /dev/null -w '%{http_code}' http://server:8080/",
      exitCode: 0,
      ok: true,
      output:
        "uid=1000(user)\nLISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\nb5762d961dc9b5601c63a36dad0f163c1a676b15\n200"
    })
    const detachedEval = gate.evaluateStopGate()
    expect(detachedEval.allowStop).toBe(false)
    expect(detachedEval.violations.some((v) => v.code === "DETACHED_GIT_HEAD")).toBe(true)

    // 5. Final 100% read-only liveness, user, & symbolic-HEAD check passes in ONE step (without requiring rev-parse --is-bare-repository!)
    gate.observeBashExecution({
      command:
        "id user && ss -tln && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -s -o /dev/null -w '%{http_code}' http://server:8080/",
      exitCode: 0,
      ok: true,
      output: "uid=1000(user)\nLISTEN 0.0.0.0:22\nLISTEN 0.0.0.0:8080\nrefs/heads/master\n403"
    })
    expect(gate.evaluateStopGate().allowStop).toBe(true)
  })

  it("blocks ZeratulTurnController stop on L6/Trial-9 downgrades and does NOT false-positive on preservation summaries", async () => {
    const memory = new ZeratulWorkingMemory()
    const controller = new ZeratulTurnController({
      sessionId: "sess-prompt-gate-l6",
      turnId: "turn-1",
      turnNumber: 1,
      prompt: GIT_WEBSERVER_PROMPT,
      memory,
      autoBootZealot: false
    })

    const ctx0 = compileZeratulRoundContext({
      memory,
      promptGate: controller.promptGate,
      route: "THINK_LOCAL",
      roundIndex: 0
    })
    expect(ctx0.messages[1]?.content).toContain("[PromptGate]")
    expect(ctx0.messages[1]?.content).toContain("git_ssh:/git/server")
    expect(ctx0.messages[1]?.content).toContain("http:8080:/hello.html")
    expect(ctx0.messages[1]?.content).not.toContain("...[trimmed]")

    // Replay Trial #9 principal downgrade (`root@127.0.0.1` instead of `user@server`): MUST block!
    await Effect.runPromise(
      controller.recordSystem2EscalationOutcomeEffect({
        ok: true,
        summary: "System-Two specialist (horizon_thrash)",
        rawOutput:
          "Cloned root@127.0.0.1:/git/server over live sshd, pushed hello.html to master, curl http://127.0.0.1:8080/hello.html returned HTTP 200 hello world."
      })
    )
    expect(controller.shouldForcePostEscalationSynthesis()).toBe(false)
    const rootDowngradeVerdict = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText: "Done.",
        roundIndex: 9,
        maxRounds: 24
      })
    )
    expect(rootDowngradeVerdict.allowStop).toBe(false)
    expect(rootDowngradeVerdict.directive).toContain("PRINCIPAL DOWNGRADE")

    // Replay Trial #10 preservation phrasing WITH exact `user@server` principal: MUST pass both E2E checks!
    const controller2 = new ZeratulTurnController({
      sessionId: "sess-prompt-gate-trial10-fixed",
      turnId: "turn-2",
      turnNumber: 1,
      prompt: GIT_WEBSERVER_PROMPT,
      memory: new ZeratulWorkingMemory(),
      autoBootZealot: false
    })
    await Effect.runPromise(
      controller2.recordSystem2EscalationOutcomeEffect({
        ok: true,
        summary: "System-Two specialist (verification_or_readonly_stall)",
        rawOutput:
          "Created user `user`, mapped `127.0.0.1 server` in `/etc/hosts`, cloned `user@server:/git/server` over live sshd, pushed `hello.html` to `master`, `curl -sS -i http://server:8080/hello.html` returned `HTTP/1.1 200 OK` with body `hello world`. Cleaned up `/tmp/selftest_clone` while preserving `/var/www/html/hello.html` and `refs/heads/master`."
      })
    )
    expect(controller2.promptGate.evaluateStopGate().unmetCheckIds).toEqual([
      "post_cleanup_liveness"
    ])

    // Single read-only outer check confirms ports 22 & 8080, user, bare repo symbolic HEAD, and hook!
    await Effect.runPromise(
      controller2.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command:
              "id user && timeout 3 bash -c 'echo > /dev/tcp/127.0.0.1/22' && echo 'Port 22: LISTENING' && git --git-dir=/git/server symbolic-ref HEAD && test -x /git/server/hooks/post-receive && curl -fsS -w '\\nHTTP status: %{http_code}\\n' http://server:8080/hello.html"
          }),
          ok: true,
          output:
            "[container oa-tb-test @ /app] exit 0\nuid=1000(user) gid=1000(user)\nPort 22: LISTENING\nrefs/heads/master\nhello world\nHTTP status: 200\n",
          preview: "HTTP status: 200"
        }
      ])
    )
    expect(controller2.memory.getLatestVerification()?.exitCode).toBe(0)
    expect(controller2.promptGate.isSatisfied()).toBe(true)
    const accepted = await Effect.runPromise(
      controller2.checkStopCompletionEffect({
        assistantText: "All checks verified clean.",
        roundIndex: 11,
        maxRounds: 24
      })
    )
    expect(accepted.allowStop).toBe(true)
    expect(accepted.label).toBe("ACCEPT")
  })

  it("permits combined HTTP 200 + intentional 404/rate-limit selftests and bounds REJECT_PROMPT_GATE retries at 3", async () => {
    const httpGate = new ZeratulPromptGate(
      "Configure nginx on port 8080 so `curl http://localhost:8080/index.html` returns \"Welcome\" and `/missing` returns a custom 404 page."
    )
    httpGate.observeBashExecution({
      command: "nginx",
      exitCode: 0,
      ok: true,
      output: ""
    })
    httpGate.observeBashExecution({
      command:
        "ss -tln | grep ':8080 ' && curl -i -s http://localhost:8080/index.html && curl -i -s http://localhost:8080/missing",
      exitCode: 0,
      ok: true,
      output:
        "LISTEN 0 511 0.0.0.0:8080\nHTTP/1.1 200 OK\n\nWelcome\nHTTP/1.1 404 Not Found\n\nCustom 404"
    })
    expect(httpGate.isSatisfied()).toBe(true)

    const controller = new ZeratulTurnController({
      sessionId: "sess-prompt-gate-cap",
      turnId: "turn-cap",
      turnNumber: 1,
      prompt: "Start HTTP server so `curl http://localhost:8080/ready` returns \"READY\".",
      memory: new ZeratulWorkingMemory(),
      autoBootZealot: false
    })
    await Effect.runPromise(
      controller.ingestToolRoundEffect([
        {
          toolName: "write",
          rawArgs: JSON.stringify({ filePath: "/app/server.py", content: "print('hi')" }),
          ok: true,
          output: "wrote",
          preview: "wrote"
        },
        {
          toolName: "bash",
          rawArgs: JSON.stringify({ command: "pytest -q" }),
          ok: true,
          output: "1 passed",
          preview: "1 passed"
        }
      ])
    )
    for (let i = 0; i < 3; i += 1) {
      const r = await Effect.runPromise(
        controller.checkStopCompletionEffect({
          assistantText: "Done.",
          roundIndex: i + 1,
          maxRounds: 24
        })
      )
      expect(r.allowStop).toBe(false)
      expect(r.label).toBe("REJECT_PROMPT_GATE")
    }
    const fourth = await Effect.runPromise(
      controller.checkStopCompletionEffect({
        assistantText: "Done.",
        roundIndex: 4,
        maxRounds: 24
      })
    )
    expect(fourth.allowStop).toBe(true)
  })

  it("enforces explicit prompt file-directive placement (e.g. `limit_req_zone` in `/etc/nginx/nginx.conf`) and allows leading `/tmp` cleanup + read-only liveness in one command", () => {
    const nginxPrompt = `Task Instruction:
Set up an Nginx web server:
- Listen on port 8080
- Add the rate limiting zone definition (\`limit_req_zone\`) to \`/etc/nginx/nginx.conf\` and apply the rate limiting (\`limit_req\`) in the server block.
- Place the server configuration in \`/etc/nginx/conf.d/benchmark-site.conf\`.`

    const gate = new ZeratulPromptGate(nginxPrompt)
    expect(gate.getContract().requiredFileTokens).toEqual([
      { path: "/etc/nginx/nginx.conf", token: "limit_req_zone" }
    ])

    // Putting `limit_req_zone` ONLY in `/etc/nginx/conf.d/benchmark-site.conf` MUST NOT pass the gate!
    gate.observeBashExecution({
      command:
        'grep -n "log_format\\|limit_req" /etc/nginx/nginx.conf /etc/nginx/conf.d/benchmark-site.conf',
      exitCode: 0,
      ok: true,
      output:
        "/etc/nginx/nginx.conf:13:    log_format benchmark '$time_local';\n/etc/nginx/conf.d/benchmark-site.conf:1:limit_req_zone $binary_remote_addr zone=perip:10m rate=10r/s;"
    })
    const blocked = gate.evaluateStopGate()
    expect(blocked.allowStop).toBe(false)
    expect(blocked.violations.some((v) => v.code === "MISSING_FILE_DIRECTIVE")).toBe(true)

    // Moving `limit_req_zone` into `/etc/nginx/nginx.conf` + running leading `/tmp` cleanup + read-only check satisfies both!
    gate.observeBashExecution({
      command:
        'grep -n "limit_req_zone" /etc/nginx/nginx.conf /etc/nginx/conf.d/benchmark-site.conf',
      exitCode: 0,
      ok: true,
      output: "/etc/nginx/nginx.conf:14:    limit_req_zone $binary_remote_addr zone=perip:10m rate=10r/s;"
    })
    gate.observeBashExecution({
      command:
        'rm -f /tmp/apt-up.log /tmp/oa-out-*.log 2>/dev/null; ss -tlnp | grep 8080 && curl -s -o /dev/null -w "http:%{http_code}" http://localhost:8080/',
      exitCode: 0,
      ok: true,
      output: 'LISTEN 0 511 0.0.0.0:8080 users:(("nginx",pid=504,fd=19))\nhttp:200'
    })
    expect(gate.isSatisfied()).toBe(true)
    expect(gate.evaluateStopGate().allowStop).toBe(true)
  })

  propTest(
    "enforces quantitative speedup (>= Nx) and match-percentage (>= N%) thresholds while ignoring upper bounds, and extracts prose constraints",
    property(
      gen.int({ min: 100, max: 8000 }),
      gen.int({ min: 85, max: 99 }),
      (speedupTarget, pctTarget) => {
        const speedupPrompt = `Task Instruction:
Build fast_solver in /app. Each SVG must cover no more than 80% of the canvas area with p-value < 0.05.
The geometric mean of the per-case speedup ratios must be at least ${speedupTarget}x faster than the baseline.
You have 28800 seconds to complete this task. Do not cheat by using online solutions.`

        const ctrl = new ZeratulTurnController({
          sessionId: "sess-quant-pbt",
          turnId: "turn-quant",
          turnNumber: 1,
          prompt: speedupPrompt,
          memory: new ZeratulWorkingMemory(),
          autoBootZealot: false
        })
        expect(ctrl.promptGate.hasQuantitativeThresholds()).toBe(true)
        expect(ctrl.promptGate.getContract().quantitativeThresholds).toHaveLength(1)
        expect(ctrl.promptGate.getContract().quantitativeThresholds?.[0]?.targetValue).toBe(
          speedupTarget
        )
        expect(
          extractProseChecklistForBrief(ctrl.memory.getGoalSpec().objective).length
        ).toBeGreaterThanOrEqual(2)

        const subTarget = Math.max(2, Math.floor(speedupTarget * 0.4))
        Effect.runSync(
          ctrl.recordSystem2EscalationOutcomeEffect({
            ok: true,
            summary: "System-Two specialist",
            rawOutput: `Implemented solver; correctness 59/59 passed, geomean speedup: ${subTarget}x (< ${speedupTarget}x target).`
          })
        )
        expect(ctrl.promptGate.hasUnmetQuantitativeThresholds()).toBe(true)
        expect(ctrl.memory.isSystem2SpecialistVerifiedComplete()).toBe(false)
        const blocked = Effect.runSync(
          ctrl.checkStopCompletionEffect({
            assistantText: "Completed solver.",
            roundIndex: 4,
            maxRounds: 24
          })
        )
        expect(blocked.allowStop).toBe(false)
        expect(blocked.label).toBe("REJECT_PROMPT_GATE")

        const passMeasured = speedupTarget + 250
        Effect.runSync(
          ctrl.ingestToolRoundEffect([
            {
              toolName: "bash",
              rawArgs: JSON.stringify({ command: "python3 /tmp/bench.py" }),
              ok: true,
              output: `59/59 passed · geometric mean speedup = ${passMeasured}x faster`,
              preview: `${passMeasured}x`
            }
          ])
        )
        expect(ctrl.promptGate.isSatisfied()).toBe(true)
        const allowed = Effect.runSync(
          ctrl.checkStopCompletionEffect({
            assistantText: "Verified native C extension.",
            roundIndex: 5,
            maxRounds: 24
          })
        )
        expect(allowed.allowStop).toBe(true)

        const pctGate = new ZeratulPromptGate(
          `Rendering /app/output/config.json with /app/render.py must match /app/data/layout.png with ≥ ${pctTarget} % identical pixels.`
        )
        expect(pctGate.getContract().quantitativeThresholds?.[0]?.targetValue).toBe(pctTarget)
        pctGate.observeBashExecution({
          command: "python3 /tmp/check_match.py",
          exitCode: 0,
          ok: true,
          output: `identical pixels: ${pctTarget - 3.5}%`
        })
        expect(pctGate.evaluateStopGate().allowStop).toBe(false)
        pctGate.observeBashExecution({
          command: "python3 /tmp/check_match.py",
          exitCode: 0,
          ok: true,
          output: `identical pixels: ${Math.min(100, pctTarget + 0.5)}%`
        })
        expect(pctGate.evaluateStopGate().allowStop).toBe(true)
      }
    )
  )

  propTest(
    "enforces streaming_chunk_selftest and artifact_numeric_inspection contracts without task-slug hardcoding or false positives",
    property(
      shortTokenGen,
      gen.int({ min: 4, max: 16 }),
      gen.int({ min: 40, max: 240 }),
      (stem, bladeCount, outerDiameter) => {
        // 1. Streaming parser contract: blocks stop until adversarial buffered/split-chunk Python test runs
        const streamPrompt = `Clients receive corrupted streaming responses and broken JSON tool calls when serving our model from /app/${stem}. Fix the streaming parser.`
        const streamGate = new ZeratulPromptGate(streamPrompt)
        expect(streamGate.hasActiveContract()).toBe(true)
        expect(streamGate.getContract().streamingParserCheckRequired).toBe(true)
        expect(streamGate.evaluateStopGate().unmetCheckIds).toContain("streaming_chunk_selftest")

        // Specialist summary that omits buffered/chunk-split verification MUST keep gate pending
        streamGate.observeExternalSpecialistMutation(
          `Updated /app/${stem}/parser.py to handle basic reasoning tags.`
        )
        expect(streamGate.isSatisfied()).toBe(false)
        expect(
          streamGate
            .evaluateStopGate()
            .violations.some((v) => v.code === "UNVERIFIED_STREAMING_PARSER")
        ).toBe(true)

        // Running unmasked Python test covering buffered/chunk/delta_text + json.loads clears gate
        streamGate.observeBashExecution({
          command:
            "python3 -c \"import json; from pkg import parse_streaming; chunks = ['a', '', 'b']; delta_text = ''; assert json.loads('{\\\"x\\\":1}')['x'] == 1; print('buffered chunk split ok')\"",
          exitCode: 0,
          ok: true,
          output: "buffered chunk split ok\n"
        })
        expect(streamGate.isSatisfied()).toBe(true)

        // 2. Parametric 3D CAD artifact inspection contract: blocks premature stop until BoundBox + recompute() check runs
        const cadPath = `/app/${stem}_base.FCStd`
        const cadEditPath = `/app/${stem}_edit.FCStd`
        const cadPrompt = `Write a Python script at /app/build_${stem}.py that saves two parametric FCStd files:
${cadPath}: assembly with num_blades = ${bladeCount}.
${cadEditPath}: assembly with num_blades = ${Math.max(2, Math.floor(bladeCount / 2))}.
Each file must contain one PartDesign Body producing a single solid.
Parameters in mm:
outer_diameter = ${outerDiameter}
thickness = 5`

        const cadGate = new ZeratulPromptGate(cadPrompt)
        expect(cadGate.hasActiveContract()).toBe(true)
        expect(cadGate.getContract().artifactInspectionPaths).toEqual(
          [cadPath, cadEditPath].sort()
        )

        // Static-only check without parametric `recompute()` MUST NOT clear `.FCStd` inspection
        cadGate.observeBashExecution({
          command: `python3 -c "import FreeCAD; d=FreeCAD.openDocument('${cadPath}'); print('Volume', d.Objects[0].Shape.Volume)"`,
          exitCode: 0,
          ok: true,
          output: "Volume 123456.7\n"
        })
        expect(cadGate.isSatisfied()).toBe(false)
        expect(
          cadGate.evaluateStopGate().violations.some((v) => v.code === "UNINSPECTED_ARTIFACT")
        ).toBe(true)

        // Full programmatic BoundBox + live parametric recompute() check clears the gate
        cadGate.observeBashExecution({
          command: `python3 -c "import FreeCAD; [FreeCAD.openDocument(p).recompute() for p in ['${cadPath}', '${cadEditPath}']]; print('BoundBox XLength=${outerDiameter}.0 valid solid')"`,
          exitCode: 0,
          ok: true,
          output: `BoundBox XLength=${outerDiameter}.0 valid solid\n`
        })
        expect(cadGate.isSatisfied()).toBe(true)

        // Subsequent substantive edit to `/app/build_${stem}.py` MUST invalidate `artifact_numeric_inspection`
        cadGate.observeFileMutation({
          path: `/app/build_${stem}.py`,
          content: "# modified\n"
        })
        expect(cadGate.isSatisfied()).toBe(false)
      }
    )
  )
})
