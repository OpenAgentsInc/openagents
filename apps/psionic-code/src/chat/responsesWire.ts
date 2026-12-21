import {
  buildServerInfoCandidateUrls,
  extractServerInfoSummary,
  recordCachedResponsesServerInfoSummary,
  type ProbedServerInfoSummary
} from "@openagentsinc/agent/psionic-engine/responses/index.ts"
import { isCloudFeatureEnabled } from "../features.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../runtime/localInferenceGuard.ts"

export * from "@openagentsinc/agent/psionic-engine/responses/index.ts"

export async function probeServerInfoEndpoints(
  baseUrl: string,
  options: {
    readonly apiKey?: string | undefined
    readonly extraHeaders?: Readonly<Record<string, string>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly enforceLocalOnly?: boolean | undefined
  } = {}
): Promise<ProbedServerInfoSummary | undefined> {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  const trimmedBaseUrl = baseUrl.trim()
  if (trimmedBaseUrl.length === 0) return undefined
  assertLocalPsionicEndpointUrl(trimmedBaseUrl, {
    context: "server_info discovery",
    enforceLocalOnly
  })
  if (isForbiddenCloudEndpointUrl(trimmedBaseUrl)) {
    if (enforceLocalOnly)
      throw new CloudEndpointBlockedError(trimmedBaseUrl, "forbidden-cloud-host")
    return undefined
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 1000
  const candidates = buildServerInfoCandidateUrls(trimmedBaseUrl)
  if (candidates.length === 0) return undefined
  for (const candidateUrl of candidates) {
    assertLocalPsionicEndpointUrl(candidateUrl, {
      context: "server_info discovery",
      enforceLocalOnly
    })
    if (isForbiddenCloudEndpointUrl(candidateUrl)) {
      if (enforceLocalOnly)
        throw new CloudEndpointBlockedError(candidateUrl, "forbidden-cloud-host")
      return undefined
    }
  }
  const headers = new Headers({ accept: "application/json" })
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) headers.set(k, v)
  }
  if (options.apiKey) headers.set("authorization", `Bearer ${options.apiKey}`)
  for (const url of candidates) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal
      })
      if (!response.ok) continue
      const parsed = extractServerInfoSummary(await response.json())
      if (parsed) {
        recordCachedResponsesServerInfoSummary(baseUrl, parsed)
        return parsed
      }
    } catch (err) {
      if (err instanceof CloudEndpointBlockedError) throw err
    } finally {
      clearTimeout(timer)
    }
  }
  return undefined
}
