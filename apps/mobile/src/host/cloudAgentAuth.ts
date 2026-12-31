import { loadStoredCloudAgentConfig } from "@openagentsinc/client-runtime";
import {
  DEFAULT_CLOUD_AGENT_URL,
  resolveRuntimeFetch,
  type CloudAgentConfig,
} from "@openagentsinc/app-contracts";
import {
  loadCloudAccount,
  OPENAGENTS_ORIGIN,
  saveCloudAccount,
  type CloudAccountSession,
} from "./cloudAccount.ts";

let refreshInFlight: Promise<CloudAccountSession | null> | null = null;

/**
 * Resolves Mobile's Cloud Agent credentials synchronously:
 * 1. Prefer the signed-in OpenAgents account `accessToken` so Cloud Agents sync
 *    automatically across Desktop and Mobile with zero manual token copy-paste.
 * 2. Fall back to a locally saved or Desktop-pulled Cloud Agent API token.
 */
export function resolveMobileCloudAgentConfig(
  account?: CloudAccountSession | null,
): CloudAgentConfig {
  const stored = loadStoredCloudAgentConfig();
  const url = stored.url || DEFAULT_CLOUD_AGENT_URL;
  const session = account === undefined ? loadCloudAccount() : account;
  if (session && !session.localOnlyMode && session.accessToken.trim()) {
    return { url, token: session.accessToken.trim() };
  }
  return { url, token: stored.token };
}

/**
 * Rotates an expired or near-expiry OpenAgents account `accessToken` using
 * `POST https://openagents.com/api/auth/refresh` and returns a fresh `CloudAgentConfig`.
 */
export async function ensureFreshMobileCloudAgentConfig(
  account?: CloudAccountSession | null,
  forceRefresh = false,
): Promise<CloudAgentConfig> {
  const stored = loadStoredCloudAgentConfig();
  const url = stored.url || DEFAULT_CLOUD_AGENT_URL;
  const session = account === undefined ? loadCloudAccount() : account;
  if (!session || session.localOnlyMode || !session.accessToken.trim()) {
    return { url, token: stored.token };
  }

  const expiresMs = session.expiresAt ? Date.parse(session.expiresAt) : Number.NaN;
  const isNearExpiry =
    Number.isFinite(expiresMs) && expiresMs - Date.now() <= 2 * 60 * 1000;
  if (!forceRefresh && !isNearExpiry) {
    return { url, token: session.accessToken.trim() };
  }

  const refreshToken = session.refreshToken?.trim();
  if (!refreshToken) {
    return stored.token ? { url, token: stored.token } : { url, token: session.accessToken.trim() };
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await resolveRuntimeFetch()(`${OPENAGENTS_ORIGIN}/api/auth/refresh`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            refresh_token: refreshToken,
            client: "app",
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };
        const nextAccess = typeof data.access_token === "string" ? data.access_token.trim() : "";
        if (!nextAccess) return null;
        const updated: CloudAccountSession = {
          ...session,
          accessToken: nextAccess,
          refreshToken:
            typeof data.refresh_token === "string" && data.refresh_token.trim()
              ? data.refresh_token.trim()
              : refreshToken,
          expiresAt:
            typeof data.expires_in === "number"
              ? new Date(Date.now() + data.expires_in * 1000).toISOString()
              : session.expiresAt,
          savedAt: new Date().toISOString(),
        };
        saveCloudAccount(updated);
        return updated;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
  }

  const refreshed = await refreshInFlight;
  if (refreshed) {
    return { url, token: refreshed.accessToken };
  }
  return stored.token ? { url, token: stored.token } : { url, token: session.accessToken.trim() };
}
