/**
 * Layer 8 — Standalone CLI commands: `psi login`, `psi logout`, `psi whoami`.
 */
import readline from "node:readline/promises"
import * as Effect from "effect/Effect"
import {
  createLiveSetupAuthControlAdapter,
  fetchOpenAgentsWhoami,
  formatOpenAgentsOriginForDisplay,
  formatOpenAgentsWhoamiLines,
  loginWithApiKey,
  loginWithBrowserOAuth,
  logoutOpenAgents,
  startMagicEmailLogin,
  verifyMagicEmailLogin
} from "../auth/openagentsAuth.ts"
import { discoverAvailableModelsDetailed } from "../chat/provider.ts"
import {
  isHeadlessOrSshEnv,
  pollDaemonCloudAuthAttempt,
  resolveActiveDaemonEndpoint,
  saveDaemonCloudApiKey,
  startDaemonCloudAuth
} from "../tui/daemonSetupClient.ts"

export interface LoginCliOptions {
  readonly email?: string | undefined
  readonly provider?: string | undefined
  readonly apiKey?: string | undefined
  readonly noBrowser?: boolean | undefined
  readonly noDaemon?: boolean | undefined
  readonly daemonDir?: string | undefined
}

export const runLoginCliEffect = Effect.fn("AuthCli.runLogin")(function* (
  options: LoginCliOptions = {}
) {
  const daemonEp = yield* Effect.promise(() =>
    resolveActiveDaemonEndpoint({
      daemonDir: options.daemonDir,
      noDaemon: options.noDaemon
    })
  )

  if (options.apiKey) {
    if (daemonEp) {
      const saved = yield* Effect.promise(() => saveDaemonCloudApiKey(daemonEp, options.apiKey!))
      if (!saved.ok) {
        process.stderr.write(`Login failed: ${saved.error ?? "Invalid API key"}\n`)
        return 1
      }
      const whoami = yield* Effect.promise(() => fetchOpenAgentsWhoami())
      const discovered = yield* Effect.promise(() =>
        discoverAvailableModelsDetailed({ mode: "cloud" })
      )
      process.stdout.write(
        `Logged in to ${formatOpenAgentsOriginForDisplay(whoami.origin, whoami.originOverride)} as ${whoami.email || whoami.label || "OpenAgents user"} (${discovered.models.length} cloud models available).\n`
      )
      return 0
    }
    const res = yield* loginWithApiKey(options.apiKey).pipe(
      Effect.match({
        onSuccess: (auth) => ({ ok: true as const, auth }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
    if (!res.ok) {
      process.stderr.write(`Login failed: ${res.error.message}\n`)
      return 1
    }
    const discovered = yield* Effect.promise(() =>
      discoverAvailableModelsDetailed({ mode: "cloud" })
    )
    process.stdout.write(
      `Logged in to ${formatOpenAgentsOriginForDisplay(res.auth.origin)} as ${res.auth.email || res.auth.label} (${discovered.models.length} cloud models available).\n`
    )
    return 0
  }

  if (options.email) {
    process.stdout.write(`Sending 6-digit OpenAgents login code to ${options.email}…\n`)
    const started = yield* startMagicEmailLogin(options.email).pipe(
      Effect.match({
        onSuccess: () => ({ ok: true as const }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
    if (!started.ok) {
      process.stderr.write(`Could not start email login: ${started.error.message}\n`)
      return 1
    }

    const code = yield* Effect.promise(async () => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      try {
        return (await rl.question("Enter the 6-digit code from your email: ")).trim()
      } finally {
        rl.close()
      }
    })

    const verified = yield* verifyMagicEmailLogin(options.email, code).pipe(
      Effect.match({
        onSuccess: (auth) => ({ ok: true as const, auth }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
    if (!verified.ok) {
      process.stderr.write(`Verification failed: ${verified.error.message}\n`)
      return 1
    }

    const discovered = yield* Effect.promise(() =>
      discoverAvailableModelsDetailed({ mode: "cloud" })
    )
    process.stdout.write(
      `Logged in to ${formatOpenAgentsOriginForDisplay(verified.auth.origin)} as ${verified.auth.email || verified.auth.label} (${discovered.models.length} cloud models unlocked).\n`
    )
    return 0
  }

  const sshOrHeadless = isHeadlessOrSshEnv(process.env)
  if (sshOrHeadless || options.noBrowser === true) {
    if (daemonEp) {
      const attempt = yield* Effect.promise(() =>
        startDaemonCloudAuth(daemonEp, { method: "device_code" })
      )
      if (attempt && (attempt.status === "polling_device" || attempt.status === "starting")) {
        const verifyUrl = attempt.verificationUri ?? attempt.authUrl ?? ""
        const codeLine = attempt.userCode ? `\n  Code: ${attempt.userCode}\n` : ""
        process.stdout.write(
          `\nSSH / headless session detected — using RFC 8628 Device Flow (zero browser hang):\n\n  URL:  ${verifyUrl}${codeLine}\nWaiting for approval (Ctrl+C to cancel)…\n`
        )
        const deadline =
          attempt.expiresAtMs > Date.now() ? attempt.expiresAtMs : Date.now() + 300_000
        while (Date.now() < deadline) {
          yield* Effect.sleep("2 seconds")
          const next = yield* Effect.promise(() =>
            pollDaemonCloudAuthAttempt(daemonEp, attempt.attemptId)
          )
          if (!next) break
          if (next.status === "success") {
            const whoami = yield* Effect.promise(() => fetchOpenAgentsWhoami())
            const creditsNote =
              whoami.usdCredits !== undefined ? ` · Credits: $${whoami.usdCredits.toFixed(2)}` : ""
            process.stdout.write(
              `\nLogged in as ${next.email || whoami.email || "OpenAgents user"}${creditsNote}.\n`
            )
            return 0
          }
          if (next.status === "error" || next.status === "cancelled") {
            process.stderr.write(`Device login ${next.status}: ${next.error ?? "cancelled"}\n`)
            return 1
          }
        }
      }
    } else {
      const adapter = createLiveSetupAuthControlAdapter({ openBrowser: false })
      const started = yield* adapter.startCloudAuth({ method: "device_code" }).pipe(
        Effect.match({
          onSuccess: (val) => ({ ok: true as const, val }),
          onFailure: (err) => ({ ok: false as const, err })
        })
      )
      if (started.ok) {
        const attempt = started.val
        const verifyUrl = attempt.verificationUri ?? attempt.authUrl ?? ""
        const codeLine = attempt.userCode ? `\n  Code: ${attempt.userCode}\n` : ""
        process.stdout.write(
          `\nSSH / headless session detected — using RFC 8628 Device Flow (standalone):\n\n  URL:  ${verifyUrl}${codeLine}\nWaiting for approval (Ctrl+C to cancel)…\n`
        )
        const deadline =
          attempt.expiresAtMs > Date.now() ? attempt.expiresAtMs : Date.now() + 300_000
        try {
          while (Date.now() < deadline) {
            yield* Effect.sleep("2 seconds")
            const nextRes = yield* adapter.getCloudAuthAttempt(attempt.attemptId).pipe(
              Effect.match({
                onSuccess: (val) => val,
                onFailure: () => null
              })
            )
            if (!nextRes) break
            if (nextRes.status === "success") {
              const whoami = yield* Effect.promise(() => fetchOpenAgentsWhoami())
              const creditsNote =
                whoami.usdCredits !== undefined ? ` · Credits: $${whoami.usdCredits.toFixed(2)}` : ""
              process.stdout.write(
                `\nLogged in as ${nextRes.email || whoami.email || "OpenAgents user"}${creditsNote}.\n`
              )
              return 0
            }
            if (nextRes.status === "error" || nextRes.status === "cancelled") {
              process.stderr.write(`Device login ${nextRes.status}: ${nextRes.errorMessage ?? "cancelled"}\n`)
              return 1
            }
          }
        } finally {
          yield* adapter.disposeAttemptsEffect().pipe(Effect.ignore)
        }
      } else {
        yield* adapter.disposeAttemptsEffect().pipe(Effect.ignore)
      }
    }
  }

  const allowOpenBrowser = options.noBrowser !== true && !sshOrHeadless
  const res = yield* loginWithBrowserOAuth({
    provider: options.provider,
    openBrowser: allowOpenBrowser,
    onUrlReady: (url, opened) => {
      process.stdout.write(
        opened
          ? `\nOpened OpenAgents login in your browser.\nIf it did not open, visit:\n\n  ${url}\n\nWaiting for browser approval (Ctrl+C to cancel)…\n`
          : `\n${sshOrHeadless ? "SSH / headless session detected — open" : "Open"} this URL in any browser to log in to OpenAgents:\n\n  ${url}\n\nWaiting for browser approval (or run 'psi login --email you@domain.com' for a 6-digit code)…\n`
      )
    }
  }).pipe(
    Effect.match({
      onSuccess: (auth) => ({ ok: true as const, auth }),
      onFailure: (error) => ({ ok: false as const, error })
    })
  )

  if (!res.ok) {
    process.stderr.write(`Login failed: ${res.error.message}\n`)
    return 1
  }

  const discovered = yield* Effect.promise(() => discoverAvailableModelsDetailed({ mode: "cloud" }))
  const whoami = yield* Effect.promise(() => fetchOpenAgentsWhoami())
  const creditsNote =
    whoami.usdCredits !== undefined ? ` · Credits: $${whoami.usdCredits.toFixed(2)}` : ""
  process.stdout.write(
    `\nLogged in to ${formatOpenAgentsOriginForDisplay(res.auth.origin)} as ${res.auth.email || res.auth.label}${creditsNote}\n` +
      `Unlocked ${discovered.models.length} cloud model(s). Run 'psi' or 'psi --cloud' to start chatting.\n`
  )
  return 0
})

export async function runLogoutCli(): Promise<number> {
  const removed = await logoutOpenAgents()
  if (removed) {
    process.stdout.write("Logged out of OpenAgents Cloud.\n")
  } else {
    process.stdout.write("Not currently logged in.\n")
  }
  return 0
}

export async function runWhoamiCli(
  options: {
    readonly json?: boolean | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly stdout?: ((text: string) => void) | undefined
  } = {}
): Promise<number> {
  const out = options.stdout ?? ((t: string) => process.stdout.write(t))
  const whoami = await fetchOpenAgentsWhoami({
    env: options.env,
    homeDir: options.homeDir,
    fetchImpl: options.fetchImpl
  })
  if (options.json) {
    out(`${JSON.stringify(whoami, null, 2)}\n`)
    return whoami.loggedIn ? 0 : 1
  }
  const displayOrigin = formatOpenAgentsOriginForDisplay(whoami.origin, whoami.originOverride)
  if (!whoami.loggedIn) {
    out(
      `Not logged in to ${displayOrigin}. Run 'psi login' (or 'psi login --email you@domain.com').\n`
    )
    return 1
  }
  const lines = formatOpenAgentsWhoamiLines(whoami)
  out(`${lines.join("\n")}\n`)
  return 0
}
