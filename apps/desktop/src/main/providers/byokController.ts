import {
  REGISTERED_BYOK_PROVIDERS,
  getByokProviderDescriptor,
  type ByokProviderDescriptor,
  type ByokProviderEndpointStatus
} from "@openagentsinc/shared/provider-descriptors.ts"
import type { DesktopSecretCipher, DesktopStore } from "../storage.ts"

export function resolveByokProviderApiKey(
  descriptor: ByokProviderDescriptor,
  store?: Pick<DesktopStore, "getSecret">,
  cipher?: DesktopSecretCipher
): string | null {
  if (descriptor.secretName && store) {
    const stored = store.getSecret(descriptor.secretName, cipher)?.trim() ?? ""
    if (stored.length > 0) return stored
  }
  for (const envVar of descriptor.envVars) {
    const val = process.env[envVar]?.trim() ?? ""
    if (val.length > 0) return val
  }
  return null
}

export async function probeByokProviderEndpoint(
  descriptor: ByokProviderDescriptor,
  options: {
    readonly baseUrl?: string | undefined
    readonly apiKey?: string | null | undefined
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }
): Promise<ByokProviderEndpointStatus> {
  const checkedAtMs = Date.now()
  const baseUrl = (options.baseUrl?.trim() || descriptor.defaultBaseUrl).replace(/\/+$/, "")
  const apiKey = options.apiKey?.trim() ?? ""
  const hasApiKey = apiKey.length > 0
  const configured =
    descriptor.authKind === "endpoint_only"
      ? baseUrl.length > 0
      : baseUrl.length > 0 && hasApiKey

  if (!configured) {
    return {
      providerId: descriptor.providerId,
      baseUrl,
      configured: false,
      reachable: false,
      activeModelId: descriptor.models[0]?.id ?? null,
      latencyMs: null,
      error: null,
      hasApiKey,
      checkedAtMs
    }
  }

  const probeUrl = `${baseUrl}${descriptor.probePath}`
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 6000)
  const startedAt = Date.now()
  try {
    const headers: Record<string, string> = { accept: "application/json" }
    if (hasApiKey) {
      headers["authorization"] = `Bearer ${apiKey}`
    }
    const res = await fetchFn(probeUrl, {
      method: "GET",
      headers,
      signal: controller.signal
    })
    const latencyMs = Date.now() - startedAt
    if (!res.ok) {
      return {
        providerId: descriptor.providerId,
        baseUrl,
        configured: true,
        reachable: false,
        activeModelId: descriptor.models[0]?.id ?? null,
        latencyMs,
        error: `HTTP ${res.status}`,
        hasApiKey,
        checkedAtMs
      }
    }
    return {
      providerId: descriptor.providerId,
      baseUrl,
      configured: true,
      reachable: true,
      activeModelId: descriptor.models[0]?.id ?? null,
      latencyMs,
      error: null,
      hasApiKey,
      checkedAtMs
    }
  } catch (err) {
    return {
      providerId: descriptor.providerId,
      baseUrl,
      configured: true,
      reachable: false,
      activeModelId: descriptor.models[0]?.id ?? null,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
      hasApiKey,
      checkedAtMs
    }
  } finally {
    clearTimeout(timer)
  }
}

export function listRegisteredByokProviders(): ReadonlyArray<ByokProviderDescriptor> {
  return REGISTERED_BYOK_PROVIDERS
}

export { getByokProviderDescriptor }
