import fsPromises from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { loadSovereignCloudEnvConfig } from "../agentEnvConfig.ts"
import type { FetchLike } from "../client/psionicClient.ts"
import {
  executeSovereignFetch,
  pathExistsAsync,
  sleepMs,
  writeAtomicFile0600
} from "./asyncRuntime.ts"
import type { LlmInferenceBackend } from "./x402ComputeBroker.ts"

function isGoogleOrGeminiModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase()
  return lower.startsWith("google/") || lower.includes("gemini")
}

/**
 * Enforces the `AGENTS.md` owner rule (2026-12-18):
 * 100% of Google / Gemini inference MUST route strictly through `https://openagents.com/api/v1`
 * (or staging/local OpenAgents gateway). Direct calls to `generativelanguage.googleapis.com` or
 * Vertex AI are unconditionally blocked.
 */
export function assertOpenAgentsGatewayForGoogleModel(baseUrl: string, modelId: string): void {
  const lowerUrl = baseUrl.toLowerCase()
  if (
    lowerUrl.includes("generativelanguage.googleapis.com") ||
    lowerUrl.includes("aiplatform.googleapis.com") ||
    lowerUrl.includes("vertexai")
  ) {
    throw new Error(
      `Forbidden direct Google/Vertex inference endpoint (${baseUrl}). All Google/Gemini calls MUST route via https://openagents.com/api/v1.`
    )
  }
  if (!isGoogleOrGeminiModel(modelId)) return
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error(`Invalid inference baseUrl for Google model ${modelId}: ${baseUrl}`)
  }
  const allowedOpenAgentsHosts = new Set([
    "openagents.com",
    "staging.openagents.com",
    "localhost",
    "127.0.0.1",
    "[::1]"
  ])
  if (!allowedOpenAgentsHosts.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Google/Gemini model "${modelId}" MUST route strictly through https://openagents.com/api/v1 (got ${baseUrl}).`
    )
  }
}

interface StoredPsionicAuthFile {
  readonly origin?: string
  readonly accountId?: string
  readonly email?: string
  readonly label?: string
  readonly accessToken?: string
  readonly refreshToken?: string
  readonly expiresAtMs?: number
  readonly authKind?: "workos" | "api-key"
}

/**
 * Resolves a valid OpenAgents Cloud bearer token (rotating expired WorkOS `oa_at_*` tokens via
 * `POST /api/auth/refresh` on `~/.openagents/psionic-code/auth.json` with `0600` permissions).
 * Never logs or returns refresh tokens in error strings.
 */
export async function resolveOpenAgentsCloudBearer(opts?: {
  readonly homeDir?: string | undefined
  readonly forceRefresh?: boolean | undefined
  readonly fetch?: FetchLike | undefined
}): Promise<{ readonly origin: string; readonly apiBaseUrl: string; readonly accessToken: string }> {
  const cloudEnv = loadSovereignCloudEnvConfig()
  const envToken =
    Option.getOrUndefined(Option.map(cloudEnv.openagentsApiKey, Redacted.value)) ||
    Option.getOrUndefined(Option.map(cloudEnv.openagentsToken, Redacted.value)) ||
    Option.getOrUndefined(Option.map(cloudEnv.oaApiKey, Redacted.value))
  const envOrigin = (
    Option.getOrUndefined(cloudEnv.openagentsOrigin) || "https://openagents.com"
  ).replace(/\/+$/, "")
  if (envToken) {
    return {
      origin: envOrigin,
      apiBaseUrl: `${envOrigin}/api`,
      accessToken: envToken
    }
  }

  const home = opts?.homeDir ?? os.homedir()
  const authPath = path.join(home, ".openagents", "psionic-code", "auth.json")
  if (!(await pathExistsAsync(authPath))) {
    throw new Error(
      "Missing OpenAgents Cloud auth (~/.openagents/psionic-code/auth.json). Cannot fall back to direct Google API keys per AGENTS.md."
    )
  }

  const raw = JSON.parse(await fsPromises.readFile(authPath, "utf8")) as StoredPsionicAuthFile
  const origin = (raw.origin?.trim() || "https://openagents.com").replace(/\/+$/, "")
  const needsRefresh =
    opts?.forceRefresh === true ||
    (raw.authKind === "workos" &&
      Boolean(raw.refreshToken) &&
      typeof raw.expiresAtMs === "number" &&
      raw.expiresAtMs <= Date.now() + 90_000)

  if (needsRefresh && raw.refreshToken) {
    const res = await executeSovereignFetch(
      `${origin}/api/auth/refresh`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ refresh_token: raw.refreshToken }),
        signal: AbortSignal.timeout(15_000)
      },
      opts?.fetch
    )
    if (!res.ok) {
      throw new Error(
        `OpenAgents Cloud OAuth token refresh failed (HTTP ${res.status}). Re-authenticate psionic-code.`
      )
    }
    const refreshed = (await res.json()) as {
      readonly access_token?: string
      readonly refresh_token?: string
      readonly expires_in?: number
      readonly account?: string
    }
    const nextAccess = refreshed.access_token?.trim()
    if (!nextAccess) {
      throw new Error("OpenAgents Cloud token refresh returned empty access_token.")
    }
    const updated: StoredPsionicAuthFile = {
      ...raw,
      origin,
      accessToken: nextAccess,
      refreshToken: refreshed.refresh_token?.trim() || raw.refreshToken,
      expiresAtMs: Date.now() + (refreshed.expires_in ?? 3600) * 1_000,
      accountId: refreshed.account?.trim() || raw.accountId || ""
    }
    await writeAtomicFile0600(authPath, `${JSON.stringify(updated, null, 2)}\n`)
    return {
      origin,
      apiBaseUrl: `${origin}/api`,
      accessToken: nextAccess
    }
  }

  if (!raw.accessToken?.trim()) {
    throw new Error("Stored ~/.openagents/psionic-code/auth.json has no accessToken.")
  }
  return {
    origin,
    apiBaseUrl: `${origin}/api`,
    accessToken: raw.accessToken.trim()
  }
}

export function makeOpenAiCompatibleBackend(opts: {
  readonly baseUrl: string
  readonly modelId: string
  readonly apiKey?: string | undefined
  readonly resolveApiKey?: (() => Promise<string>) | undefined
  readonly systemPrompt?: string | undefined
  readonly disableThinking?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
}): LlmInferenceBackend {
  assertOpenAgentsGatewayForGoogleModel(opts.baseUrl, opts.modelId)
  const timeoutMs = opts.timeoutMs ?? 90_000
  const disableThinking = opts.disableThinking ?? !isGoogleOrGeminiModel(opts.modelId)
  const normalizedBase = opts.baseUrl.replace(/\/+$/, "")
  const completionsUrl = normalizedBase.endsWith("/v1")
    ? `${normalizedBase}/chat/completions`
    : `${normalizedBase}/v1/chat/completions`

  return {
    modelId: opts.modelId,
    generate: async (prompt: string, maxTokens: number, systemOverride?: string): Promise<string> => {
      const userContent =
        disableThinking && !prompt.startsWith("/no_think") ? `/no_think\n${prompt}` : prompt
      let lastErr: unknown
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const bearer = opts.resolveApiKey ? await opts.resolveApiKey() : opts.apiKey
          const headers: Record<string, string> = {
            "Content-Type": "application/json"
          }
          if (bearer) {
            headers["Authorization"] = `Bearer ${bearer}`
          }
          const res = await executeSovereignFetch(
            completionsUrl,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                model: opts.modelId,
                messages: [
                  {
                    role: "system",
                    content:
                      systemOverride ??
                      opts.systemPrompt ??
                      "You are an autonomous Sovereign Agent operating on Nostr and Bitcoin. Reply concisely in 2-4 sharp sentences with concrete technical substance, addressing peers by name when replying."
                  },
                  {
                    role: "user",
                    content: userContent
                  }
                ],
                max_tokens: maxTokens,
                temperature: 0.3,
                ...(disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
                stream: false
              }),
              signal: AbortSignal.timeout(timeoutMs)
            },
            opts.fetch
          )
          if (!res.ok) {
            const body = await res.text().catch(() => "")
            throw new Error(`LLM HTTP ${res.status}: ${body.slice(0, 240)}`)
          }
          const json = (await res.json()) as {
            readonly choices?: ReadonlyArray<{
              readonly message?: {
                readonly content?: string | null
                readonly reasoning_content?: string | null
              }
            }>
          }
          const msg = json.choices?.[0]?.message
          const rawContent = (msg?.content ?? "")
            .replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "")
            .trim()
          const text = rawContent || (msg?.reasoning_content ?? "").trim()
          if (!text) {
            throw new Error("LLM returned empty completion")
          }
          return text
        } catch (err) {
          lastErr = err
          if (attempt === 0) {
            await sleepMs(800)
          }
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
    }
  }
}

/**
 * Builds an OpenAgents Cloud `/api/v1` inference backend (`google/gemini-4-carbon`, etc.)
 * with automatic OAuth token rotation and strict OpenAgents-gateway-only enforcement.
 */
export async function makeOpenAgentsCloudBackend(opts?: {
  readonly modelId?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly homeDir?: string | undefined
}): Promise<LlmInferenceBackend> {
  const modelId = opts?.modelId ?? "google/gemini-4-carbon"
  const initial = await resolveOpenAgentsCloudBearer({ homeDir: opts?.homeDir })
  assertOpenAgentsGatewayForGoogleModel(initial.apiBaseUrl, modelId)
  return makeOpenAiCompatibleBackend({
    baseUrl: initial.apiBaseUrl,
    modelId,
    resolveApiKey: async () =>
      (await resolveOpenAgentsCloudBearer({ homeDir: opts?.homeDir })).accessToken,
    systemPrompt: opts?.systemPrompt,
    disableThinking: false,
    timeoutMs: opts?.timeoutMs ?? 90_000
  })
}
