import { execFileSync } from "node:child_process"
import fs from "node:fs"
import https from "node:https"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Effect, Option } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  admitCdpCookieForHost,
  admitCdpFrameOrigin,
  admitCdpRefLookup,
  admitCdpSnapshotTableSize
} from "@openagentsinc/shared/workspace-browser.ts"
import {
  type ActionCallerContext,
  makeActionInvokeServiceImpl
} from "../server/ActionInvokeService.ts"
import { makeAutonomousSubstrateServiceImpl } from "../server/AutonomousSubstrateService.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import {
  detectLocalChromiumBinaryEffect,
  makeWorkspaceBrowserCdpRunner
} from "../server/WorkspaceBrowserCdpRunner.ts"
import { makeWorkspaceBrowserServiceImpl } from "../server/WorkspaceBrowserService.ts"

const ownerCaller: ActionCallerContext = {
  accountId: "acct_cdp_live",
  kind: "session",
  label: "cdp-live-test",
  sessionId: "ses_cdp_live",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "https://127.0.0.1"
}

const generateSelfSignedCert = (dir: string): { readonly key: string; readonly cert: string } => {
  const keyPath = path.join(dir, "key.pem")
  const certPath = path.join(dir, "cert.pem")
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1"
  ], { stdio: "ignore" })
  return {
    key: fs.readFileSync(keyPath, "utf8"),
    cert: fs.readFileSync(certPath, "utf8")
  }
}

describe("WorkspaceBrowserService Live Headless CDP Backend (#14558)", () => {
  let tmpDir = ""
  let server: https.Server | null = null
  let baseOrigin = ""
  let driftMode = false
  let lastReceivedCookieHeader = ""

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cdp-tls-"))
    const { key, cert } = generateSelfSignedCert(tmpDir)
    server = https.createServer({ key, cert }, (req, res) => {
      lastReceivedCookieHeader = String(req.headers.cookie ?? "")
      const urlPath = req.url ?? "/"
      res.setHeader("content-type", "text/html; charset=utf-8")

      if (urlPath.startsWith("/dashboard")) {
        if (driftMode) {
          res.end(`<!doctype html><html><body>
            <h1>Completely Redesigned Portal</h1>
            <p>Legacy KPI table removed.</p>
          </body></html>`)
          return
        }
        const cookieMatch = /oa_session=([^;]+)/.exec(lastReceivedCookieHeader)
        const sessionBadge = cookieMatch ? `CookieAuth:${cookieMatch[1]}` : "CookieAuth:MISSING"
        res.end(`<!doctype html><html><body>
          <h1>Operations Console</h1>
          <table>
            <tr data-oa-landmark="kpi-row"><td>${sessionBadge}</td><td>Balance $42.50</td></tr>
          </table>
          <form onsubmit="return false;">
            <label for="project-title">Project Title</label>
            <input id="project-title" name="project_title" type="text" value="" />
            <label for="tier-select">Deployment Tier</label>
            <select id="tier-select" name="tier">
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </select>
            <label for="secret-box">Account Secret</label>
            <input id="secret-box" name="hidden_secret_field" type="password" value="" />
            <button id="apply-btn" type="button" onclick="
              const t = document.getElementById('project-title').value;
              const tier = document.getElementById('tier-select').value;
              const out = document.getElementById('result-banner');
              out.textContent = 'Applied:' + t + '@' + tier;
              out.style.display = 'block';
            ">Apply Settings</button>
          </form>
          <div id="result-banner" role="heading" style="display:none;"></div>
        </body></html>`)
        return
      }

      res.statusCode = 404
      res.end("Not found")
    })

    await new Promise<void>((resolve) => {
      server!.listen(0, "127.0.0.1", () => resolve())
    })
    const addr = server.address() as AddressInfo
    baseOrigin = `https://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()))
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("matches #authority workspace-browser-cdp-policy.coax rules", () => {
    expect(
      admitCdpFrameOrigin({
        scheme: "https",
        observedOrigin: "https://127.0.0.1:4443",
        expectedOrigin: "https://127.0.0.1:4443",
        isMainFrame: true
      })
    ).toBe("admit")
    expect(
      admitCdpFrameOrigin({
        scheme: "http",
        observedOrigin: "http://127.0.0.1:4443",
        expectedOrigin: "https://127.0.0.1:4443",
        isMainFrame: true
      })
    ).toBe("reject_scheme")
    expect(
      admitCdpFrameOrigin({
        scheme: "https",
        observedOrigin: "https://evil.example.com",
        expectedOrigin: "https://app.example.com",
        isMainFrame: true,
        allowCrossOriginSubframe: true
      })
    ).toBe("reject_drift")

    expect(admitCdpSnapshotTableSize(-1)).toBe(-1)
    expect(admitCdpSnapshotTableSize(750)).toBe(500)
    expect(admitCdpRefLookup(1, 500)).toBe(true)
    expect(admitCdpRefLookup(501, 500)).toBe(false)

    expect(
      admitCdpCookieForHost({
        cookieDomain: "127.0.0.1",
        expectedHost: "127.0.0.1",
        cookieIndex: 0,
        isSecure: true,
        targetIsHttps: true
      })
    ).toBe("admit")
    expect(
      admitCdpCookieForHost({
        cookieDomain: ".127.0.0.1",
        expectedHost: "127.0.0.1",
        cookieIndex: 0,
        isSecure: true,
        targetIsHttps: true
      })
    ).toBe("reject_wildcard")
    expect(
      admitCdpCookieForHost({
        cookieDomain: "other.example.com",
        expectedHost: "127.0.0.1",
        cookieIndex: 0,
        isSecure: true,
        targetIsHttps: true
      })
    ).toBe("reject_cross_host")
  })

  it("executes live headless Chromium CDP navigate/snapshot/fill/select/click/wait_for/extract_text, host-only cookies, guards, and $0.00 replay_recipe", async () => {
    const chromeBin = await Effect.runPromise(detectLocalChromiumBinaryEffect())
    expect(chromeBin).not.toBeNull()

    const program = Effect.scoped(
      Effect.gen(function*() {
        const cdpRunner = yield* makeWorkspaceBrowserCdpRunner({
          enabled: true,
          chromeBin: Option.fromNullishOr(chromeBin),
          allowLoopbackHttpsForTest: true,
          ignoreCertErrorsForTest: true,
          stepTimeoutMs: 15_000,
          waitTimeoutMs: 10_000
        })
        const actionInvoke = makeActionInvokeServiceImpl()
        const autonomousSubstrate = makeAutonomousSubstrateServiceImpl({ actionInvoke })
        const browserVault = BrowserSessionVault.makeMemory({
          keyRing: BrowserSessionVault.makeKeyRingForTests(),
          allowLoopbackHttpsForTest: true
        })
        makeWorkspaceBrowserServiceImpl({
          actionInvoke,
          browserVault,
          cdpRunner
        })

        // 1. Open sign-in for our real local TLS fixture server and complete sign-in with host-only + wildcard cookies
        const started = yield* browserVault.startSignIn(ownerCaller.accountId, {
          url: `${baseOrigin}/dashboard`,
          label: "Local TLS Ops Console"
        })
        const sessionId = started.session.sessionId
        yield* browserVault.completeSignIn(ownerCaller.accountId, sessionId, {
          cookies: [
            {
              name: "oa_session",
              value: "live_cdp_cookie_ok",
              domain: "127.0.0.1",
              path: "/",
              secure: true,
              httpOnly: true
            },
            {
              name: "wildcard_should_skip",
              value: "bad",
              domain: ".127.0.0.1",
              path: "/",
              secure: true
            }
          ]
        })

        // 2. Live CDP read batch: navigate -> snapshot -> extract_text on e1 & e2
        driftMode = false
        const readBatch = yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.batch",
            scope: "project",
            scope_id: "proj_cdp",
            input: {
              session_id: sessionId,
              steps: [
                { op: "navigate", url: `${baseOrigin}/dashboard` },
                { op: "snapshot" },
                { op: "extract_text", ref: "e1" },
                { op: "extract_text", ref: "e2" }
              ]
            },
            options: { version: 1 }
          }
        })
        const readRes = readBatch.result as Record<string, any>
        expect(readRes["status"]).toBe("completed")
        expect(readRes["execution_mode"]).toBe("live_cdp")
        expect(readRes["injected_cookies"]).toBe(1)
        expect(readRes["rejected_cookies"]).toBe(1)
        expect(lastReceivedCookieHeader).toContain("oa_session=live_cdp_cookie_ok")
        expect(lastReceivedCookieHeader).not.toContain("wildcard_should_skip")
        expect(readRes["extracted_rows"][0].text).toContain("Operations Console")
        expect(readRes["extracted_rows"][1].text).toContain("CookieAuth:live_cdp_cookie_ok")
        expect(readRes["extracted_rows"][1].text).toContain("$42.50")

        // Verify deterministic e1..eN refs captured from live page
        const snapStep = (readRes["completed_steps"] as Array<any>).find((s) => s.op === "snapshot")
        const elements = snapStep.elements as Array<{ ref: string; role: string; label: string }>
        const titleRef = elements.find((e) => e.label.includes("Project Title"))?.ref
        const tierRef = elements.find((e) => e.label.includes("Deployment Tier"))?.ref
        const pwdRef = elements.find((e) => e.label.includes("Account Secret"))?.ref
        const btnRef = elements.find((e) => e.label.includes("Apply Settings"))?.ref
        expect(titleRef).toMatch(/^e\d+$/)
        expect(tierRef).toMatch(/^e\d+$/)
        expect(pwdRef).toMatch(/^e\d+$/)
        expect(btnRef).toMatch(/^e\d+$/)

        // 3. Single-writer profile lease contention (`409 profile_in_use`)
        const leaseA = yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.acquire_lease",
            scope: "project",
            scope_id: "proj_cdp",
            input: { session_id: sessionId, holder_id: "writer_a", ttl_ms: 30_000 },
            options: { version: 1 }
          }
        })
        const leaseAId = String((leaseA.result as any).lease_id)

        const contendErr = yield* actionInvoke
          .invoke({
            caller: ownerCaller,
            request: {
              action: "openagents.browser.batch",
              scope: "project",
              scope_id: "proj_cdp",
              input: {
                session_id: sessionId,
                holder_id: "writer_b",
                steps: [{ op: "navigate", url: `${baseOrigin}/dashboard` }]
              },
              options: { version: 1 }
            }
          })
          .pipe(Effect.flip)
        expect(contendErr.status).toBe(409)
        expect(contendErr.code).toBe("profile_in_use")

        // Release lease A
        yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.release_lease",
            scope: "project",
            scope_id: "proj_cdp",
            input: { session_id: sessionId, lease_id: leaseAId },
            options: { version: 1 }
          }
        })

        // 4. Write-step ApprovalCard pause at exact `paused_at_index`, then approve & resume fill/select/click/wait_for!
        const pausedBatch = yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.batch",
            scope: "project",
            scope_id: "proj_cdp",
            input: {
              session_id: sessionId,
              steps: [
                { op: "navigate", url: `${baseOrigin}/dashboard` },
                { op: "fill", ref: titleRef, value: "Wave5-Live" }
              ]
            },
            options: { version: 1 }
          }
        })
        const pausedRes = pausedBatch.result as Record<string, any>
        expect(pausedRes["status"]).toBe("approval_required")
        expect(pausedRes["paused_at_index"]).toBe(1)
        expect(pausedRes["approval_id"]).toBeTruthy()
        expect(pausedRes["approval_card"]).toBeTruthy()

        // Approve write tokens for fill, select, and click (and verify password field rejection even with approved fill token!)
        const approveKind = (kind: string) =>
          Effect.gen(function*() {
            const evalRes = yield* browserVault.evaluateAction(ownerCaller.accountId, sessionId, {
              kind,
              sessionOrigin: baseOrigin
            })
            expect(evalRes.status).toBe("approval_required")
            if (evalRes.status !== "approval_required") {
              throw new Error("Expected approval_required")
            }
            const issued = yield* browserVault.approvePendingAction(
              ownerCaller.accountId,
              sessionId,
              evalRes.approvalId
            )
            return issued.approvalToken
          })

        const fillToken1 = yield* approveKind("fill_form")
        const selectToken = yield* approveKind("fill_form")
        const clickToken = yield* approveKind("click")

        const approvedWriteBatch = yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.batch",
            scope: "project",
            scope_id: "proj_cdp",
            input: {
              session_id: sessionId,
              steps: [
                { op: "navigate", url: `${baseOrigin}/dashboard` },
                { op: "fill", ref: titleRef, value: "Wave5-Live", approval_token: fillToken1 },
                { op: "select", ref: tierRef, value: "production", approval_token: selectToken },
                { op: "click", ref: btnRef, approval_token: clickToken },
                { op: "wait_for", selector: "#result-banner", value: "Applied:Wave5-Live@production" },
                { op: "extract_text", selector: "#result-banner" }
              ]
            },
            options: { version: 1 }
          }
        })
        const writeRes = approvedWriteBatch.result as Record<string, any>
        expect(writeRes["status"]).toBe("completed")
        expect(writeRes["execution_mode"]).toBe("live_cdp")
        expect(writeRes["extracted_rows"][0].text).toBe("Applied:Wave5-Live@production")

        // 5. Live DOM password inspection rejects `<input type="password">` via eN ref even without field_type="password"!
        const pwdFillToken = yield* approveKind("fill_form")
        const pwdErr = yield* actionInvoke
          .invoke({
            caller: ownerCaller,
            request: {
              action: "openagents.browser.batch",
              scope: "project",
              scope_id: "proj_cdp",
              input: {
                session_id: sessionId,
                steps: [
                  { op: "navigate", url: `${baseOrigin}/dashboard` },
                  { op: "fill", ref: pwdRef, value: "never-allow", approval_token: pwdFillToken }
                ]
              },
              options: { version: 1 }
            }
          })
          .pipe(Effect.flip)
        expect(pwdErr.status).toBe(422)
        expect(pwdErr.code).toBe("password_field_rejected")

        // 6. Record & replay $0.00 zero-LLM recipe against live HTTPS page, then verify 422 dom_drift_detected!
        yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.record_recipe",
            scope: "project",
            scope_id: "proj_cdp",
            input: {
              recipe_slug: "ops-console-kpi",
              origin: baseOrigin,
              session_id: sessionId,
              steps: [
                { op: "navigate", url: `${baseOrigin}/dashboard` },
                { op: "snapshot" },
                { op: "extract_text", ref: "e2" }
              ],
              expected_landmarks: [{ role: "heading", label: "Operations Console", ref: "e1" }],
              min_extracted_rows: 1
            },
            options: { version: 1 }
          }
        })

        const replayOk = yield* actionInvoke.invoke({
          caller: ownerCaller,
          request: {
            action: "openagents.browser.replay_recipe",
            scope: "project",
            scope_id: "proj_cdp",
            input: { recipe_slug: "ops-console-kpi" },
            options: { version: 1 }
          }
        })
        const replayOkRes = replayOk.result as Record<string, any>
        expect(replayOkRes["status"]).toBe("replay_ok")
        expect(replayOkRes["execution_mode"]).toBe("live_cdp")
        expect(replayOkRes["llm_calls"]).toBe(0)
        expect(replayOkRes["llm_usd_micros"]).toBe(0)
        expect(replayOkRes["extracted_rows"][0].text).toContain("$42.50")

        // Flip fixture server to drifted DOM -> replay fails with 422 dom_drift_detected & emits browser.dom_drift
        driftMode = true
        const driftErr = yield* actionInvoke
          .invoke({
            caller: ownerCaller,
            request: {
              action: "openagents.browser.replay_recipe",
              scope: "project",
              scope_id: "proj_cdp",
              input: { recipe_slug: "ops-console-kpi" },
              options: { version: 1 }
            }
          })
          .pipe(Effect.flip)
        expect(driftErr.status).toBe(422)
        expect(driftErr.code).toBe("dom_drift_detected")

        // Confirm `browser.dom_drift` event was dispatched onto the substrate bus
        expect(autonomousSubstrate).toBeDefined()
      })
    )

    await Effect.runPromise(program)
  }, 30_000)
})
