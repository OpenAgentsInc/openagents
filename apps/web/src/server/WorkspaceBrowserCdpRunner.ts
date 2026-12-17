/**
 * Live Headless Chromium CDP Execution Backend for WorkspaceBrowserService & BrowserControlPlane (`#14558`).
 *
 * Enforces `#authority` `runtime/cloud/workspace-browser-cdp-policy.coax` invariants:
 *  - Isolated incognito BrowserContext per live batch execution (`Effect.acquireRelease`).
 *  - Strict host-only cookie injection from `BrowserSessionVault.restoreSnapshotForOrigin`
 *    (`admitCdpCookieForHost`: rejects leading-dot/wildcard/cross-host/insecure cookies).
 *  - Strict main-frame `https://` origin confinement (`admitCdpFrameOrigin`).
 *  - Bounded `e1..eN` accessibility/DOM snapshot table (`<= 500`, `admitCdpSnapshotTableSize` + `admitCdpRefLookup`).
 *  - Live DOM password-field rejection (`422 password_field_rejected`) on `fill`.
 */
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Ref,
  Schedule,
  Semaphore
} from "effect"
import type { BrowserSessionCookie } from "@openagentsinc/shared/browser-policy.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  admitCdpCookieForHost,
  admitCdpFrameOrigin,
  admitCdpRefLookup,
  admitCdpSnapshotTableSize,
  type BrowserBatchStepSpec,
  CDP_MAX_SNAPSHOT_REFS
} from "@openagentsinc/shared/workspace-browser.ts"
import {
  buildHeadlessChromiumArgs,
  CdpConnection
} from "../sandbox/preview-chromium-host.ts"
import {
  type WorkspaceBrowserCdpEnvConfig,
  workspaceBrowserCdpEnvConfig
} from "./ServerEnvConfig.ts"

export class ActionInvokeError extends Data.TaggedError("ActionInvokeError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {}

export interface LiveCdpSnapshotElement {
  readonly ref: string
  readonly role: string
  readonly label: string
  readonly text?: string | undefined
}

export interface LiveCdpBatchStepOutcome {
  readonly completedStep: Record<string, unknown>
  readonly extractedRow?: Record<string, unknown> | undefined
  readonly snapshot?: {
    readonly currentOrigin: string
    readonly elements: ReadonlyArray<LiveCdpSnapshotElement>
  } | undefined
}

export interface LiveCdpSessionHandle {
  readonly currentOrigin: () => Effect.Effect<string, ActionInvokeError>
  readonly injectHostOnlyCookies: (
    expectedOrigin: string,
    cookies: ReadonlyArray<BrowserSessionCookie>
  ) => Effect.Effect<{ readonly injectedCount: number; readonly rejectedCount: number }, ActionInvokeError>
  readonly executeStep: (params: {
    readonly index: number
    readonly step: BrowserBatchStepSpec
    readonly expectedOrigin: string
    readonly grantedOrigins: ReadonlyArray<string>
    readonly risk: "read" | "write"
  }) => Effect.Effect<LiveCdpBatchStepOutcome, ActionInvokeError>
  readonly captureSnapshot: (
    expectedOrigin: string,
    grantedOrigins: ReadonlyArray<string>
  ) => Effect.Effect<
    { readonly currentOrigin: string; readonly elements: ReadonlyArray<LiveCdpSnapshotElement> },
    ActionInvokeError
  >
}

export interface WorkspaceBrowserCdpRunnerApi {
  readonly enabled: boolean
  readonly allowLoopbackHttpsForTest: boolean
  readonly isAvailable: () => Effect.Effect<boolean>
  readonly withIsolatedSession: <A, E>(
    use: (session: LiveCdpSessionHandle) => Effect.Effect<A, E>
  ) => Effect.Effect<A, E | ActionInvokeError>
}

interface RunningCdpBrowser {
  readonly proc: ChildProcess
  readonly cdp: CdpConnection
  readonly userDataDir: string
}

const DEFAULT_CHROME_CANDIDATES: ReadonlyArray<string> = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser"
]

export const detectLocalChromiumBinaryEffect = (
  explicitBin?: string | undefined
): Effect.Effect<string | null> =>
  Effect.gen(function*() {
    const candidates =
      explicitBin && explicitBin.trim().length > 0
        ? [explicitBin.trim()]
        : DEFAULT_CHROME_CANDIDATES
    for (const candidate of candidates) {
      const accessible = yield* Effect.tryPromise({
        try: () => fs.access(candidate).then(() => true),
        catch: mapCdpErr("access")
      }).pipe(Effect.orElseSucceed(() => false))
      if (accessible) {
        return candidate
      }
    }
    return null
  })

const mapCdpErr = (op: string) => (err: unknown): ActionInvokeError =>
  err instanceof ActionInvokeError
    ? err
    : new ActionInvokeError({
        status: 502,
        code: "cdp_execution_failed",
        message: `CDP ${op} failed: ${err instanceof Error ? err.message : String(err)}`
      })

const parseOriginParts = (rawUrl: string): { readonly scheme: string; readonly origin: string; readonly host: string } | null => {
  const u = URL.parse(rawUrl)
  if (!u) return null
  return {
    scheme: u.protocol.replace(/:$/, "").toLowerCase(),
    origin: u.origin.toLowerCase(),
    host: u.hostname.toLowerCase()
  }
}

const buildSnapshotEvalExpression = (maxRefs: number): string => `(() => {
  const MAX_REFS = ${maxRefs};
  const selector = [
    "h1,h2,h3,h4,[role='heading']",
    "a[href],button,[role='button'],[role='link']",
    "input,textarea,select,[role='textbox'],[role='combobox']",
    "tr,[role='row'],[data-oa-landmark]"
  ].join(",");
  const nodes = Array.from(document.querySelectorAll(selector));
  const out = [];
  const seen = new Set();
  for (const el of nodes) {
    if (out.length >= MAX_REFS) break;
    if (!(el instanceof HTMLElement) || seen.has(el)) continue;
    const style = window.getComputedStyle(el);
    if (style && (style.display === "none" || style.visibility === "hidden")) continue;
    seen.add(el);
    const ref = "e" + (out.length + 1);
    el.setAttribute("data-oa-ref", ref);
    const tag = el.tagName.toLowerCase();
    const explicitRole = (el.getAttribute("role") || "").trim().toLowerCase();
    const role = explicitRole || (
      tag.startsWith("h") ? "heading" :
      tag === "button" ? "button" :
      tag === "a" ? "link" :
      tag === "select" ? "combobox" :
      tag === "input" || tag === "textarea" ? "textbox" :
      tag === "tr" ? "row" : "generic"
    );
    const ariaLabel = (el.getAttribute("aria-label") || "").trim();
    const idAttr = (el.getAttribute("id") || "").trim();
    const linkedLabel = idAttr ? (document.querySelector("label[for='" + CSS.escape(idAttr) + "']")?.textContent || "").trim() : "";
    const placeholder = (el.getAttribute("placeholder") || "").trim();
    const nameAttr = (el.getAttribute("name") || "").trim();
    const innerText = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 512);
    const valueText = (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)
      ? (el.type === "password" ? "" : String(el.value || "").slice(0, 512))
      : "";
    const label = (ariaLabel || linkedLabel || placeholder || innerText || nameAttr || tag).slice(0, 256);
    const text = (innerText || valueText || label).slice(0, 1024);
    out.push({ ref, role, label, text });
  }
  return { origin: String(window.location.origin || "").toLowerCase(), href: String(window.location.href || ""), elements: out };
})()`

export const makeWorkspaceBrowserCdpRunner = Effect.fn("WorkspaceBrowserCdpRunner.make")(
  function*(config: WorkspaceBrowserCdpEnvConfig) {
    const runningRef = yield* Ref.make<RunningCdpBrowser | null>(null)
    const launchSem = yield* Semaphore.make(1)
    const explicitChromeBin = Option.getOrUndefined(config.chromeBin)

    const disposeBrowser = Effect.fn("WorkspaceBrowserCdpRunner.disposeBrowser")(function*() {
      const cur = yield* Ref.getAndSet(runningRef, null)
      if (!cur) return
      cur.cdp.close()
      yield* Effect.sync(() => {
        try {
          cur.proc.kill("SIGTERM")
        } catch (err) {
          recordNonFatalError("WorkspaceBrowserCdpRunner.killSigterm", err)
        }
        if (cur.proc.exitCode === null) {
          try {
            cur.proc.kill("SIGKILL")
          } catch (err) {
            recordNonFatalError("WorkspaceBrowserCdpRunner.killSigkill", err)
          }
        }
      })
      yield* Effect.tryPromise({
        try: () => fs.rm(cur.userDataDir, { recursive: true, force: true }),
        catch: mapCdpErr("rmUserDataDir")
      }).pipe(Effect.ignore)
    })

    yield* Effect.addFinalizer(() => disposeBrowser().pipe(Effect.ignore))

    const ensureBrowser = Effect.fn("WorkspaceBrowserCdpRunner.ensureBrowser")(function*() {
      if (!config.enabled) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 503,
            code: "cdp_disabled",
            message: "Live headless Chromium CDP backend is disabled."
          })
        )
      }
      return yield* launchSem.withPermits(1)(
        Effect.gen(function*() {
          const existing = yield* Ref.get(runningRef)
          if (existing && existing.cdp.isOpen && existing.proc.exitCode === null) {
            return existing
          }
          const bin = yield* detectLocalChromiumBinaryEffect(explicitChromeBin)
          if (!bin) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 503,
                code: "chromium_unavailable",
                message: "No local Chrome/Chromium executable found for live CDP browser execution."
              })
            )
          }

          const userDataDir = yield* Effect.tryPromise({
            try: () => fs.mkdtemp(path.join(os.tmpdir(), "oa-workspace-cdp-")),
            catch: mapCdpErr("mkdtemp")
          })
          yield* Effect.tryPromise({
            try: () => fs.chmod(userDataDir, 0o700),
            catch: mapCdpErr("chmod")
          }).pipe(Effect.ignore)

          const noSandbox =
            process.platform === "linux" &&
            typeof process.getuid === "function" &&
            process.getuid() === 0

          const args = [
            ...buildHeadlessChromiumArgs({ userDataDir, noSandbox }),
            ...(config.ignoreCertErrorsForTest ? ["--ignore-certificate-errors"] : [])
          ]

          const proc = spawn(bin, args, {
            stdio: ["ignore", "ignore", "pipe"],
            env: {
              PATH: "/usr/local/bin:/usr/bin:/bin",
              LANG: "C.UTF-8",
              NO_COLOR: "1",
              HOME: userDataDir,
              TMPDIR: userDataDir,
              XDG_CONFIG_HOME: userDataDir,
              XDG_CACHE_HOME: userDataDir
            }
          })

          const wsUrlOpt = yield* Effect.callback<string | null>((resume) => {
            let stderrBuf = ""
            const onData = (chunk: Buffer) => {
              stderrBuf += chunk.toString("utf8")
              const match =
                /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/.exec(stderrBuf)
              if (match && match[1]) {
                resume(Effect.succeed(match[1]))
              }
            }
            const onStop = () => {
              resume(Effect.succeed(null))
            }
            proc.stderr?.on("data", onData)
            proc.once("error", onStop)
            proc.once("exit", onStop)
            return Effect.sync(() => {
              proc.stderr?.off("data", onData)
              proc.off("error", onStop)
              proc.off("exit", onStop)
            })
          }).pipe(Effect.timeoutOption(Duration.millis(12_000)))

          const wsUrl = Option.isSome(wsUrlOpt) ? wsUrlOpt.value : null
          if (!wsUrl) {
            try {
              proc.kill("SIGKILL")
            } catch (err) {
              recordNonFatalError("WorkspaceBrowserCdpRunner.killNoWsUrl", err)
            }
            yield* Effect.tryPromise({
              try: () => fs.rm(userDataDir, { recursive: true, force: true }),
              catch: mapCdpErr("rmUserDataDir")
            }).pipe(Effect.ignore)
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 503,
                code: "cdp_launch_failed",
                message: "Headless Chromium did not emit a DevTools WebSocket endpoint in time."
              })
            )
          }

          const cdp = yield* CdpConnection.connectEffect(wsUrl, 10_000).pipe(
            Effect.mapError(mapCdpErr("connect"))
          )

          const instance: RunningCdpBrowser = { proc, cdp, userDataDir }
          yield* Ref.set(runningRef, instance)
          return instance
        })
      )
    })

    const isAvailable = Effect.fn("WorkspaceBrowserCdpRunner.isAvailable")(function*() {
      if (!config.enabled) return false
      const bin = yield* detectLocalChromiumBinaryEffect(explicitChromeBin)
      return bin !== null
    })

    const withIsolatedSession: WorkspaceBrowserCdpRunnerApi["withIsolatedSession"] = <A, E>(
      use: (session: LiveCdpSessionHandle) => Effect.Effect<A, E>
    ) =>
      Effect.scoped(
        Effect.gen(function*() {
          const browser = yield* ensureBrowser()
          const cdp = browser.cdp

          const ctxRes = yield* Effect.acquireRelease(
            cdp
              .sendEffect<{ readonly browserContextId: string }>(
                "Target.createBrowserContext",
                { disposeOnDetach: true },
                undefined,
                config.stepTimeoutMs
              )
              .pipe(Effect.mapError(mapCdpErr("Target.createBrowserContext"))),
            (ctx) =>
              cdp
                .sendEffect(
                  "Target.disposeBrowserContext",
                  { browserContextId: ctx.browserContextId },
                  undefined,
                  5_000
                )
                .pipe(Effect.ignore)
          )

          const targetRes = yield* Effect.acquireRelease(
            cdp
              .sendEffect<{ readonly targetId: string }>(
                "Target.createTarget",
                { url: "about:blank", browserContextId: ctxRes.browserContextId },
                undefined,
                config.stepTimeoutMs
              )
              .pipe(Effect.mapError(mapCdpErr("Target.createTarget"))),
            (t) =>
              cdp
                .sendEffect("Target.closeTarget", { targetId: t.targetId }, undefined, 5_000)
                .pipe(Effect.ignore)
          )

          const attachRes = yield* cdp
            .sendEffect<{ readonly sessionId: string }>(
              "Target.attachToTarget",
              { targetId: targetRes.targetId, flatten: true },
              undefined,
              config.stepTimeoutMs
            )
            .pipe(Effect.mapError(mapCdpErr("Target.attachToTarget")))
          const cdpSessionId = attachRes.sessionId

          yield* cdp
            .sendEffect("Page.enable", {}, cdpSessionId, config.stepTimeoutMs)
            .pipe(Effect.mapError(mapCdpErr("Page.enable")))
          yield* cdp
            .sendEffect("Runtime.enable", {}, cdpSessionId, config.stepTimeoutMs)
            .pipe(Effect.mapError(mapCdpErr("Runtime.enable")))
          yield* cdp
            .sendEffect("Network.enable", {}, cdpSessionId, config.stepTimeoutMs)
            .pipe(Effect.mapError(mapCdpErr("Network.enable")))

          const evalJson = <T>(expression: string) =>
            cdp
              .sendEffect<{
                readonly result?: { readonly value?: T }
                readonly exceptionDetails?: { readonly text?: string }
              }>(
                "Runtime.evaluate",
                { expression, returnByValue: true, awaitPromise: true },
                cdpSessionId,
                config.stepTimeoutMs
              )
              .pipe(
                Effect.mapError(mapCdpErr("Runtime.evaluate")),
                Effect.flatMap((res) =>
                  res.exceptionDetails
                    ? Effect.fail(
                        new ActionInvokeError({
                          status: 500,
                          code: "cdp_eval_exception",
                          message: res.exceptionDetails.text ?? "Page script evaluation failed."
                        })
                      )
                    : Effect.succeed(res.result?.value as T)
                )
              )

          const lastSnapshotRef = yield* Ref.make<ReadonlyArray<LiveCdpSnapshotElement>>([])

          const currentOrigin = Effect.fn("WorkspaceBrowserCdpRunner.currentOrigin")(function*() {
            const href = yield* evalJson<string>("String(window.location.href || '')")
            const parsed = parseOriginParts(href)
            return parsed ? parsed.origin : ""
          })

          const assertConfinedOrigin = Effect.fn("WorkspaceBrowserCdpRunner.assertConfinedOrigin")(
            function*(expectedOrigin: string, grantedOrigins: ReadonlyArray<string>) {
              const href = yield* evalJson<string>("String(window.location.href || '')")
              const parsed = parseOriginParts(href)
              const scheme = parsed?.scheme ?? ""
              const observed = parsed?.origin ?? ""
              const allowedOrigins = new Set(
                [expectedOrigin, ...grantedOrigins].map((o) => o.trim().toLowerCase())
              )
              const matchedTarget = allowedOrigins.has(observed) ? observed : expectedOrigin
              const decision = admitCdpFrameOrigin({
                scheme,
                observedOrigin: observed,
                expectedOrigin: matchedTarget,
                isMainFrame: true,
                allowCrossOriginSubframe: false
              })
              if (decision !== "admit") {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 403,
                    code: "origin_redirect_blocked",
                    message: `CDP frame origin '${observed || href}' violated confinement for '${expectedOrigin}' (${decision}).`
                  })
                )
              }
              return observed
            }
          )

          const injectHostOnlyCookies = Effect.fn(
            "WorkspaceBrowserCdpRunner.injectHostOnlyCookies"
          )(function*(expectedOrigin: string, cookies: ReadonlyArray<BrowserSessionCookie>) {
            const parsed = parseOriginParts(expectedOrigin)
            if (!parsed || parsed.scheme !== "https") {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 403,
                  code: "scheme_blocked",
                  message: `Cookie restore requires a valid https:// origin; got '${expectedOrigin}'.`
                })
              )
            }
            let injectedCount = 0
            let rejectedCount = 0
            for (let idx = 0; idx < cookies.length; idx += 1) {
              const cookie = cookies[idx]!
              const verdict = admitCdpCookieForHost({
                cookieDomain: cookie.domain,
                expectedHost: parsed.host,
                cookieIndex: idx,
                isSecure: cookie.secure !== false,
                targetIsHttps: parsed.scheme === "https"
              })
              if (verdict !== "admit") {
                rejectedCount += 1
                continue
              }
              // Strictly omit `domain` and pass `url: parsed.origin` so Chromium stores a host-only cookie.
              yield* cdp
                .sendEffect(
                  "Network.setCookie",
                  {
                    name: cookie.name,
                    value: cookie.value,
                    url: parsed.origin,
                    path: cookie.path || "/",
                    secure: cookie.secure !== false,
                    httpOnly: Boolean(cookie.httpOnly),
                    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
                    ...(typeof cookie.expires === "number" ? { expires: cookie.expires } : {})
                  },
                  cdpSessionId,
                  config.stepTimeoutMs
                )
                .pipe(Effect.mapError(mapCdpErr("Network.setCookie")))
              injectedCount += 1
            }
            return { injectedCount, rejectedCount }
          })

          const captureSnapshot = Effect.fn("WorkspaceBrowserCdpRunner.captureSnapshot")(function*(
            expectedOrigin: string,
            grantedOrigins: ReadonlyArray<string>
          ) {
            const confinedOrigin = yield* assertConfinedOrigin(expectedOrigin, grantedOrigins)
            const raw = yield* evalJson<{
              readonly origin: string
              readonly elements: ReadonlyArray<LiveCdpSnapshotElement>
            }>(buildSnapshotEvalExpression(CDP_MAX_SNAPSHOT_REFS))
            const rawList = Array.isArray(raw?.elements) ? raw.elements : []
            const boundedCount = admitCdpSnapshotTableSize(rawList.length)
            const elements = boundedCount > 0 ? rawList.slice(0, boundedCount) : []
            yield* Ref.set(lastSnapshotRef, elements)
            return {
              currentOrigin: confinedOrigin,
              elements
            }
          })

          const resolveTargetSelector = Effect.fn("WorkspaceBrowserCdpRunner.resolveTargetSelector")(
            function*(step: BrowserBatchStepSpec) {
              if (step.ref) {
                const idx = Number.parseInt(step.ref.slice(1), 10)
                const table = yield* Ref.get(lastSnapshotRef)
                if (!admitCdpRefLookup(idx, table.length)) {
                  return yield* Effect.fail(
                    new ActionInvokeError({
                      status: 400,
                      code: "invalid_element_target",
                      message: `Element ref '${step.ref}' is out of bounds for current snapshot table (${table.length} elements). Run a 'snapshot' step first.`
                    })
                  )
                }
                return `[data-oa-ref="${step.ref}"]`
              }
              if (step.selector && step.selector.length > 0) {
                return step.selector
              }
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 400,
                  code: "invalid_element_target",
                  message: `Step '${step.op}' requires a valid eN ref or CSS selector.`
                })
              )
            }
          )

          const executeStep: LiveCdpSessionHandle["executeStep"] = Effect.fn(
            "WorkspaceBrowserCdpRunner.executeStep"
          )(function*({ index, step, expectedOrigin, grantedOrigins, risk }) {
            if (step.op === "navigate") {
              const targetUrl = step.url ?? expectedOrigin
              const targetParts = parseOriginParts(targetUrl)
              const allowedOrigins = new Set(
                [expectedOrigin, ...grantedOrigins].map((o) => o.trim().toLowerCase())
              )
              const preDecision = admitCdpFrameOrigin({
                scheme: targetParts?.scheme ?? "",
                observedOrigin: targetParts?.origin ?? "",
                expectedOrigin:
                  targetParts && allowedOrigins.has(targetParts.origin)
                    ? targetParts.origin
                    : expectedOrigin,
                isMainFrame: true
              })
              if (preDecision !== "admit") {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 403,
                    code: "origin_redirect_blocked",
                    message: `CDP navigate target '${targetUrl}' rejected by origin confinement (${preDecision}).`
                  })
                )
              }

              const navRes = yield* cdp
                .sendEffect<{ readonly errorText?: string }>(
                  "Page.navigate",
                  { url: targetUrl },
                  cdpSessionId,
                  config.stepTimeoutMs
                )
                .pipe(Effect.mapError(mapCdpErr("Page.navigate")))
              if (navRes.errorText) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 502,
                    code: "cdp_navigation_failed",
                    message: `CDP Page.navigate failed: ${navRes.errorText}`
                  })
                )
              }

              // Wait until document.readyState reaches interactive/complete via bounded Effect schedule
              yield* evalJson<string>("document.readyState").pipe(
                Effect.flatMap((state) =>
                  state === "complete" || state === "interactive"
                    ? Effect.succeed(state)
                    : Effect.fail(
                        new ActionInvokeError({
                          status: 504,
                          code: "cdp_wait_timeout",
                          message: "Waiting for page load"
                        })
                      )
                ),
                Effect.retry({
                  schedule: Schedule.spaced(Duration.millis(50)),
                  times: Math.ceil(config.stepTimeoutMs / 50)
                }),
                Effect.timeoutOption(Duration.millis(config.stepTimeoutMs))
              )

              const observedOrigin = yield* assertConfinedOrigin(expectedOrigin, grantedOrigins)
              const snap = yield* captureSnapshot(expectedOrigin, grantedOrigins)
              return {
                completedStep: {
                  index,
                  op: "navigate",
                  url: targetUrl,
                  origin: observedOrigin,
                  risk
                },
                snapshot: snap
              }
            }

            if (step.op === "snapshot") {
              const snap = yield* captureSnapshot(expectedOrigin, grantedOrigins)
              return {
                completedStep: {
                  index,
                  op: "snapshot",
                  origin: snap.currentOrigin,
                  elements: snap.elements
                },
                snapshot: snap
              }
            }

            if (step.op === "wait_for") {
              const selector = step.ref
                ? `[data-oa-ref="${step.ref}"]`
                : step.selector && step.selector.length > 0
                  ? step.selector
                  : null
              const expectedText = step.value ?? step.label ?? null
              const checkExpr = `(() => {
                const sel = ${JSON.stringify(selector)};
                const txt = ${JSON.stringify(expectedText)};
                if (sel) {
                  const el = document.querySelector(sel);
                  if (!el) return false;
                  if (txt) return (el.innerText || el.textContent || "").includes(txt);
                  return true;
                }
                if (txt) {
                  return (document.body?.innerText || "").includes(txt);
                }
                return document.readyState === "complete";
              })()`

              const foundOpt = yield* evalJson<boolean>(checkExpr).pipe(
                Effect.flatMap((ok) =>
                  ok
                    ? Effect.succeed(true)
                    : Effect.fail(
                        new ActionInvokeError({
                          status: 504,
                          code: "cdp_wait_timeout",
                          message: "Condition not yet satisfied"
                        })
                      )
                ),
                Effect.retry({
                  schedule: Schedule.spaced(Duration.millis(50)),
                  times: Math.ceil(config.waitTimeoutMs / 50)
                }),
                Effect.timeoutOption(Duration.millis(config.waitTimeoutMs))
              )
              if (Option.isNone(foundOpt)) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 504,
                    code: "cdp_wait_timeout",
                    message: `Step ${index} wait_for timed out after ${config.waitTimeoutMs}ms.`
                  })
                )
              }
              const snap = yield* captureSnapshot(expectedOrigin, grantedOrigins)
              return {
                completedStep: {
                  index,
                  op: "wait_for",
                  ...(step.ref ? { ref: step.ref } : {}),
                  ...(step.selector ? { selector: step.selector } : {}),
                  risk
                },
                snapshot: snap
              }
            }

            // Ensure target selector is resolvable and frame is still origin-confined
            yield* assertConfinedOrigin(expectedOrigin, grantedOrigins)
            const selector = yield* resolveTargetSelector(step)

            if (step.op === "extract_text") {
              const extracted = yield* evalJson<{
                readonly found: boolean
                readonly text: string
                readonly label: string | null
              }>(`(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                if (!el) return { found: false, text: "", label: null };
                const text = (el.innerText || el.textContent || (el.value ?? "")).replace(/\\s+/g, " ").trim();
                const label = (el.getAttribute("aria-label") || el.getAttribute("name") || "").trim() || null;
                return { found: true, text, label };
              })()`)
              if (!extracted?.found) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 404,
                    code: "element_not_found",
                    message: `Step ${index} extract_text target '${step.ref ?? step.selector}' not found in live DOM.`
                  })
                )
              }
              const row = {
                ref: step.ref ?? null,
                selector: step.selector ?? null,
                label: extracted.label ?? step.label ?? null,
                text: extracted.text
              }
              return {
                completedStep: {
                  index,
                  op: "extract_text",
                  extracted: row
                },
                extractedRow: row
              }
            }

            if (step.op === "fill") {
              const fillRes = yield* evalJson<{
                readonly found: boolean
                readonly isPassword: boolean
              }>(`(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                if (!el) return { found: false, isPassword: false };
                const typeAttr = (el.getAttribute("type") || "").toLowerCase();
                const acAttr = (el.getAttribute("autocomplete") || "").toLowerCase();
                const nameAttr = (el.getAttribute("name") || "").toLowerCase();
                const idAttr = (el.getAttribute("id") || "").toLowerCase();
                if (
                  typeAttr === "password" ||
                  acAttr.includes("password") ||
                  /(^|[_.-])(password|passwd|passcode)($|[_.-])/.test(nameAttr) ||
                  /(^|[_.-])(password|passwd|passcode)($|[_.-])/.test(idAttr)
                ) {
                  return { found: true, isPassword: true };
                }
                el.focus();
                el.value = ${JSON.stringify(step.value ?? "")};
                el.dispatchEvent(new Event("input", { bubbles: true }));
                el.dispatchEvent(new Event("change", { bubbles: true }));
                return { found: true, isPassword: false };
              })()`)
              if (!fillRes?.found) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 404,
                    code: "element_not_found",
                    message: `Step ${index} fill target '${step.ref ?? step.selector}' not found in live DOM.`
                  })
                )
              }
              if (fillRes.isPassword) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 422,
                    code: "password_field_rejected",
                    message: `Step ${index} resolved to a live DOM password input; zero-password policy forbids automated password entry.`
                  })
                )
              }
              return {
                completedStep: {
                  index,
                  op: "fill",
                  ...(step.ref ? { ref: step.ref } : {}),
                  ...(step.selector ? { selector: step.selector } : {}),
                  risk
                }
              }
            }

            if (step.op === "select") {
              const selRes = yield* evalJson<{ readonly found: boolean; readonly selectedValue: string }>(
                `(() => {
                  const el = document.querySelector(${JSON.stringify(selector)});
                  if (!el || !(el instanceof HTMLSelectElement)) return { found: false, selectedValue: "" };
                  el.value = ${JSON.stringify(step.value ?? "")};
                  el.dispatchEvent(new Event("input", { bubbles: true }));
                  el.dispatchEvent(new Event("change", { bubbles: true }));
                  return { found: true, selectedValue: String(el.value || "") };
                })()`
              )
              if (!selRes?.found) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 404,
                    code: "element_not_found",
                    message: `Step ${index} select target '${step.ref ?? step.selector}' not found as a <select> in live DOM.`
                  })
                )
              }
              return {
                completedStep: {
                  index,
                  op: "select",
                  ...(step.ref ? { ref: step.ref } : {}),
                  ...(step.selector ? { selector: step.selector } : {}),
                  selected_value: selRes.selectedValue,
                  risk
                }
              }
            }

            // click
            const clickRes = yield* evalJson<{ readonly found: boolean }>(`(() => {
              const el = document.querySelector(${JSON.stringify(selector)});
              if (!el) return { found: false };
              el.click();
              return { found: true };
            })()`)
            if (!clickRes?.found) {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 404,
                  code: "element_not_found",
                  message: `Step ${index} click target '${step.ref ?? step.selector}' not found in live DOM.`
                })
              )
            }
            const snapAfterClick = yield* captureSnapshot(expectedOrigin, grantedOrigins)
            return {
              completedStep: {
                index,
                op: "click",
                ...(step.ref ? { ref: step.ref } : {}),
                ...(step.selector ? { selector: step.selector } : {}),
                risk
              },
              snapshot: snapAfterClick
            }
          })

          return yield* use({
            currentOrigin,
            injectHostOnlyCookies,
            executeStep,
            captureSnapshot
          })
        })
      )

    return {
      enabled: config.enabled,
      allowLoopbackHttpsForTest: config.allowLoopbackHttpsForTest,
      isAvailable,
      withIsolatedSession
    } satisfies WorkspaceBrowserCdpRunnerApi
  }
)

export class WorkspaceBrowserCdpRunner extends Context.Service<
  WorkspaceBrowserCdpRunner,
  WorkspaceBrowserCdpRunnerApi
>()("openagents/server/WorkspaceBrowserCdpRunner") {
  static readonly makeLayer = (overrides?: Partial<WorkspaceBrowserCdpEnvConfig>) =>
    Layer.effect(
      WorkspaceBrowserCdpRunner,
      Effect.gen(function*() {
        const envCfg = yield* workspaceBrowserCdpEnvConfig.pipe(Effect.orDie)
        return yield* makeWorkspaceBrowserCdpRunner({ ...envCfg, ...overrides })
      })
    )

  static readonly layerFromEnv = WorkspaceBrowserCdpRunner.makeLayer()
}
