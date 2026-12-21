/**
 * Layer 8 — Standalone CLI commands: `psi login`, `psi logout`, `psi whoami`.
 */
import readline from "node:readline/promises"
import * as Effect from "effect/Effect"
import {
  fetchOpenAgentsWhoami,
  formatOpenAgentsOriginForDisplay,
  loginWithApiKey,
  loginWithBrowserOAuth,
  logoutOpenAgents,
  startMagicEmailLogin,
  verifyMagicEmailLogin
} from "../auth/openagentsAuth.ts"
import { discoverAvailableModelsDetailed } from "../chat/provider.ts"

export interface LoginCliOptions {
  readonly email?: string | undefined
  readonly provider?: string | undefined
  readonly apiKey?: string | undefined
  readonly noBrowser?: boolean | undefined
}

export const runLoginCliEffect = Effect.fn("AuthCli.runLogin")(function* (
  options: LoginCliOptions = {}
) {
  if (options.apiKey) {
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

  const res = yield* loginWithBrowserOAuth({
    provider: options.provider,
    openBrowser: options.noBrowser !== true,
    onUrlReady: (url, opened) => {
      process.stdout.write(
        opened
          ? `\nOpened OpenAgents login in your browser.\nIf it did not open, visit:\n\n  ${url}\n\nWaiting for browser approval (Ctrl+C to cancel)…\n`
          : `\nOpen this URL in your browser to log in to OpenAgents:\n\n  ${url}\n\nWaiting for browser approval (Ctrl+C to cancel)…\n`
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
  options: { readonly json?: boolean | undefined } = {}
): Promise<number> {
  const whoami = await fetchOpenAgentsWhoami()
  if (options.json) {
    process.stdout.write(`${JSON.stringify(whoami, null, 2)}\n`)
    return whoami.loggedIn ? 0 : 1
  }
  const displayOrigin = formatOpenAgentsOriginForDisplay(whoami.origin, whoami.originOverride)
  if (!whoami.loggedIn) {
    process.stdout.write(
      `Not logged in to ${displayOrigin}. Run 'psi login' (or 'psi login --email you@domain.com').\n`
    )
    return 1
  }
  const lines: Array<string> = [
    `Origin:  ${displayOrigin}`,
    `Account: ${whoami.email || whoami.label || whoami.accountId || "signed-in"}`,
    ...(whoami.accountId ? [`ID:      ${whoami.accountId}`] : []),
    ...(whoami.githubLogin ? [`GitHub:  ${whoami.githubLogin}`] : []),
    ...(whoami.isAdmin ? [`Role:    admin`] : []),
    ...(whoami.usdCredits !== undefined ? [`Credits: $${whoami.usdCredits.toFixed(2)}`] : [])
  ]
  process.stdout.write(`${lines.join("\n")}\n`)
  return 0
}
