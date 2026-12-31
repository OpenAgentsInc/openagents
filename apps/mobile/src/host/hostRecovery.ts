import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import {
  bulkPsionicPlugins,
  fetchPsionicHostCapabilities,
  type PairedHostRecord,
  type PsionicHostCapabilities,
  type PsionicPluginSnapshot,
} from "./hostClient.ts";

export type HostRecoveryKind =
  | "binary_pin_drift"
  | "bare_mode"
  | "host_offline"
  | "auth_or_rate_limit";

export interface HostRecoveryDiagnosis {
  readonly kind: HostRecoveryKind;
  readonly title: string;
  readonly summary: string;
  readonly technicalDetail: string;
  readonly blockedBinaries?: ReadonlyArray<string>;
  readonly primaryActionLabel: string;
  readonly secondaryActionLabel?: string;
  readonly retryPrompt?: string;
  readonly cliFixCommand?: string;
}

export interface DetectHostRecoveryInput {
  readonly assistantText?: string;
  readonly toolOutputs?: ReadonlyArray<string>;
  readonly errorMessage?: string;
  readonly bareModelMode?: boolean;
  readonly hostReachable?: boolean;
  readonly lastUserPrompt?: string;
}

export interface HostRecoveryCallbacks {
  readonly onRetryPrompt?: (prompt?: string) => void | Promise<void>;
  readonly onCapabilitiesRefreshed?: (caps: PsionicHostCapabilities) => void;
  readonly onPluginsUpdated?: (snapshot: PsionicPluginSnapshot) => void;
  readonly onReconnect?: () => boolean | Promise<boolean>;
  readonly onContinueInCloud?: () => void | Promise<void>;
  readonly onOpenHostSettings?: () => void | Promise<void>;
  /** Optional fetch implementation for testing; defaults to Nitro's `platformFetch`. */
  readonly fetchImpl?: typeof globalThis.fetch;
}

export type HostRecoveryActionIntent = "primary" | "secondary";

export interface HostRecoveryExecutionResult {
  readonly ok: boolean;
  readonly message: string;
  readonly retried?: boolean;
  readonly fallbackCliCommand?: string;
  readonly capabilities?: PsionicHostCapabilities;
  readonly plugins?: PsionicPluginSnapshot;
}

const KNOWN_HOST_BINARIES: ReadonlySet<string> = new Set([
  "sandbox-exec",
  "git",
  "gh",
  "node",
  "rg",
  "ripgrep",
  "pnpm",
  "npm",
  "npx",
  "bun",
  "yarn",
  "python3",
  "python",
  "bash",
  "zsh",
  "sh",
  "curl",
  "ssh",
  "scp",
  "rsync",
  "docker",
  "cargo",
  "rustc",
  "go",
  "swift",
  "xcodebuild",
  "xcrun",
  "brew",
  "jq",
  "fd",
  "make",
  "cmake",
  "sqlite3",
  "tar",
  "openssl",
  "sed",
  "awk",
  "psi",
  "psionic",
]);

const BINARY_STOP_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "binary",
  "binaries",
  "blocked",
  "by",
  "check",
  "command",
  "daemon",
  "detected",
  "drift",
  "error",
  "executable",
  "failed",
  "for",
  "from",
  "has",
  "hash",
  "host",
  "in",
  "is",
  "it",
  "mismatch",
  "not",
  "of",
  "on",
  "or",
  "path",
  "permission",
  "pin",
  "pinned",
  "realpath",
  "repin",
  "required",
  "run",
  "service",
  "sha256",
  "that",
  "the",
  "this",
  "to",
  "tool",
  "tools",
  "trust",
  "was",
  "were",
  "with",
]);

const BINARY_PIN_DRIFT_RE =
  /binary\s+pin\s+drift|BinaryPinDriftError|repinHostBinary|sha256_mismatch|realpath_mismatch/i;

const BARE_MODE_TEXT_RE =
  /bare\s+mode\s+has\s+no\s+tools|\bbare\s+mode\b|0\s*\/\s*\d+\s+plugins?\s+enabled|no\s+tools\s+(?:are|were)\s+enabled|tools\s+are\s+disabled/i;

const HOST_OFFLINE_ERROR_RE =
  /\b503\b|ECONNREFUSED|Network\s+request\s+failed|timed\s*out|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|ECONNRESET|socket\s+hang\s+up|failed\s+to\s+fetch|could\s+not\s+reach|host\s+(?:is\s+)?(?:offline|unreachable)|daemon\s+(?:is\s+)?(?:offline|unreachable)/i;

const HOST_OFFLINE_TEXT_RE =
  /\bHTTP\s+503\b|\b503\s+Service\s+Unavailable\b|ECONNREFUSED|Network\s+request\s+failed|(?:request|connection|host|daemon|server)\s+timed\s*out|\btimed\s*out\b|host\s+(?:is\s+)?(?:offline|unreachable)|daemon\s+(?:is\s+)?(?:offline|unreachable)/i;

const AUTH_OR_RATE_LIMIT_ERROR_RE =
  /\b(?:401|403|429)\b|rate[\s_-]*limit|too\s+many\s+requests|\bquota\b|invalid[\s_-]*api[\s_-]*key|\bunauthorized\b|authentication\s+failed|invalid\s+credentials|expired\s+token/i;

const AUTH_OR_RATE_LIMIT_TEXT_RE =
  /\bHTTP\s+(?:401|403|429)\b|\b(?:status|code)\s*[:=]?\s*(?:401|403|429)\b|rate[\s_-]*limit|too\s+many\s+requests|\bquota\b|invalid[\s_-]*api[\s_-]*key|\bunauthorized\b/i;

const RATE_LIMIT_SPECIFIC_RE = /\b429\b|rate[\s_-]*limit|too\s+many\s+requests|\bquota\b/i;

const TOOL_REQUEST_PROMPT_RE =
  /\b(git|status|diff|commit|branch|pr|pull\s+request|file|files|read|edit|write|create|delete|run|test|tests|build|check|lint|bash|shell|terminal|command|commands|search|grep|find|directory|folder|repo|repository|workspace|codebase|fix|debug|deploy|install|ls|cat|curl|inspect|open|mac|host|time\s+is\s+it\s+on\s+my\s+mac|summarize\s+the\s+current)\b/i;

const ASSISTANT_TOOL_REFUSAL_RE =
  /don't\s+have\s+access\s+to\s+(?:any\s+)?tools|cannot\s+(?:run|execute)\s+commands|no\s+tools\s+(?:are\s+)?available|unable\s+to\s+(?:access|read)\s+(?:your\s+)?files/i;

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function normalizeBinaryToken(raw: string): string | null {
  const cleaned = raw.trim().replace(/^["'`(\[]+|["'`),.:;!\]]+$/g, "");
  if (!cleaned) return null;
  const basename = cleaned.includes("/") ? (cleaned.split("/").pop() ?? "") : cleaned;
  if (!basename || basename.length > 40) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(basename)) return null;
  const lower = basename.toLowerCase();
  if (BINARY_STOP_WORDS.has(lower)) return null;
  if (
    lower.includes("mismatch") ||
    lower.includes("error") ||
    lower.includes("repin") ||
    lower.includes("permission")
  ) {
    return null;
  }
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|txt|log|yml|yaml|toml|swift|kt|py)$/i.test(lower)) {
    return null;
  }
  return basename;
}

/**
 * Extracts host binary names (e.g. `git`, `sandbox-exec`, `gh`, `node`, `rg`)
 * from daemon pin-drift error payloads, tool outputs, or assistant summaries.
 */
export function extractBlockedBinaries(text: string): ReadonlyArray<string> {
  const found: string[] = [];
  const seen = new Set<string>();

  const pushCandidate = (raw: string) => {
    const token = normalizeBinaryToken(raw);
    if (!token) return;
    const key = token.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(token);
  };

  // 1. Explicit repinHostBinary('git') / repinHostBinary(["git", "gh"]) calls
  const repinCallRe = /repinHostBinary\(\s*(?:\[([^\]]+)\]|["'`]([^"'`]+)["'`])/gi;
  let match: RegExpExecArray | null;
  while ((match = repinCallRe.exec(text)) !== null) {
    const listRaw = match[1];
    const singleRaw = match[2];
    if (listRaw) {
      for (const part of listRaw.split(",")) pushCandidate(part);
    } else if (singleRaw) {
      pushCandidate(singleRaw);
    }
  }

  // 2. Structured key/value fields: binary: "git", "binaries": ["git", "sandbox-exec"]
  const structuredListRe = /(?:blocked_?binaries|binaries)\s*[:=]\s*\[([^\]]+)\]/gi;
  while ((match = structuredListRe.exec(text)) !== null) {
    for (const part of (match[1] ?? "").split(",")) pushCandidate(part);
  }

  const structuredSingleRe =
    /(?:binary|executable|pinned_?binary)\s*[:=]\s*["'`]?([a-zA-Z0-9._/-]+)["'`]?/gi;
  while ((match = structuredSingleRe.exec(text)) !== null) {
    if (match[1]) pushCandidate(match[1]);
  }

  // 3. Unix binary paths like /usr/bin/sandbox-exec, /opt/homebrew/bin/gh, /usr/local/bin/node
  const unixPathRe =
    /(?:^|[\s("'`,:=])(\/(?:usr|opt|bin|sbin|local|homebrew|nix)[^\s"'`<>(),:;]*\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,31})/g;
  while ((match = unixPathRe.exec(text)) !== null) {
    if (match[1]) pushCandidate(match[1]);
  }

  // 4. Explicit "pin drift for <binary>" phrase for non-builtin binaries
  const pinDriftForRe = /pin\s+drift\s+(?:for|on)\s+["'`]?([a-zA-Z0-9._/-]+)["'`]?/gi;
  while ((match = pinDriftForRe.exec(text)) !== null) {
    if (match[1]) pushCandidate(match[1]);
  }

  // 5. Known host binaries mentioned as standalone words
  const knownWordRe = /(?<![a-zA-Z0-9_./-])([a-zA-Z0-9][a-zA-Z0-9._-]*)(?![a-zA-Z0-9_-])/g;
  while ((match = knownWordRe.exec(text)) !== null) {
    const word = match[1];
    if (word && KNOWN_HOST_BINARIES.has(word.toLowerCase())) {
      pushCandidate(word);
    }
  }

  return found;
}

function formatBinaryList(binaries: ReadonlyArray<string>): string {
  if (binaries.length === 1) return binaries[0]!;
  if (binaries.length === 2) return `${binaries[0]} and ${binaries[1]}`;
  if (binaries.length === 3) return `${binaries[0]}, ${binaries[1]}, and ${binaries[2]}`;
  const remaining = binaries.length - 2;
  return `${binaries[0]}, ${binaries[1]}, and ${remaining} other tools`;
}

function buildTechnicalDetail(input: DetectHostRecoveryInput, fallback: string): string {
  const parts: string[] = [];
  if (input.errorMessage?.trim()) parts.push(input.errorMessage.trim());
  if (input.toolOutputs) {
    for (const out of input.toolOutputs) {
      const trimmed = out.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  if (input.assistantText?.trim()) parts.push(input.assistantText.trim());
  const joined = parts.join("\n\n").trim() || fallback;
  return joined.length <= 900 ? joined : `${joined.slice(0, 897).trimEnd()}…`;
}

function userAskedForTools(prompt?: string, assistantText?: string): boolean {
  if (prompt && TOOL_REQUEST_PROMPT_RE.test(prompt)) return true;
  if (assistantText && ASSISTANT_TOOL_REFUSAL_RE.test(assistantText)) return true;
  return false;
}

export function detectHostRecoveryIssue(
  input: DetectHostRecoveryInput,
): HostRecoveryDiagnosis | null {
  const errorText = input.errorMessage?.trim() ?? "";
  const toolText = (input.toolOutputs ?? []).map((s) => s.trim()).filter(Boolean).join("\n");
  const assistantText = input.assistantText?.trim() ?? "";
  const combined = [errorText, toolText, assistantText].filter(Boolean).join("\n");
  const retryPrompt = input.lastUserPrompt?.trim() || undefined;

  // 1. Host Offline / Unreachable (takes priority if hostReachable === false or explicit transport error)
  if (
    input.hostReachable === false ||
    (errorText.length > 0 && HOST_OFFLINE_ERROR_RE.test(errorText)) ||
    (combined.length > 0 && HOST_OFFLINE_TEXT_RE.test(combined))
  ) {
    return {
      kind: "host_offline",
      title: "Your Mac is unreachable",
      summary:
        "OpenAgents couldn't reach your paired Mac right now, so reconnect to retry or continue in the cloud.",
      technicalDetail: buildTechnicalDetail(
        input,
        "Host health check failed (host unreachable or timed out).",
      ),
      primaryActionLabel: "Reconnect & Retry",
      secondaryActionLabel: "Continue in Cloud",
      retryPrompt,
      cliFixCommand: "psi service status",
    };
  }

  // 2. Binary Pin Drift
  if (combined.length > 0 && BINARY_PIN_DRIFT_RE.test(combined)) {
    const blockedBinaries = extractBlockedBinaries(combined);
    const hasBinaries = blockedBinaries.length > 0;
    const summary = hasBinaries
      ? blockedBinaries.length === 1
        ? `Your Mac updated ${formatBinaryList(blockedBinaries)} since it was last trusted, so Psionic paused running it until you confirm.`
        : `Your Mac updated ${formatBinaryList(blockedBinaries)} since they were last trusted, so Psionic paused running them until you confirm.`
      : "One or more tools on your Mac changed after a system update, so Psionic paused running them until you confirm.";

    return {
      kind: "binary_pin_drift",
      title: "Host tools need re-trusting",
      summary,
      technicalDetail: buildTechnicalDetail(
        input,
        "Host binary pin verification failed after an executable update.",
      ),
      ...(hasBinaries ? { blockedBinaries } : {}),
      primaryActionLabel: "Re-trust & Retry",
      retryPrompt,
      cliFixCommand: hasBinaries
        ? `psi security repin ${blockedBinaries.join(" ")}`
        : "psi security repin --all",
    };
  }

  // 3. Bare Mode (tools disabled)
  const bareTextMatched = combined.length > 0 && BARE_MODE_TEXT_RE.test(combined);
  const bareFlagTriggered =
    input.bareModelMode === true && userAskedForTools(input.lastUserPrompt, assistantText);

  if (bareTextMatched || bareFlagTriggered) {
    return {
      kind: "bare_mode",
      title: "Tools are turned off",
      summary:
        "Your Mac is in Bare mode with tool plugins disabled, so the assistant cannot read files or run commands yet.",
      technicalDetail: buildTechnicalDetail(
        input,
        "Bare mode active (0 tool plugins enabled on paired host).",
      ),
      primaryActionLabel: "Enable Core Tools & Retry",
      retryPrompt,
      cliFixCommand: "psi plugins reset-defaults",
    };
  }

  // 4. Auth / Rate Limit
  if (
    (errorText.length > 0 && AUTH_OR_RATE_LIMIT_ERROR_RE.test(errorText)) ||
    (combined.length > 0 && AUTH_OR_RATE_LIMIT_TEXT_RE.test(combined))
  ) {
    const isRateLimit = RATE_LIMIT_SPECIFIC_RE.test(combined);
    return {
      kind: "auth_or_rate_limit",
      title: isRateLimit ? "Rate limit reached" : "Host authentication needed",
      summary: isRateLimit
        ? "Your model provider paused requests due to a rate limit or quota cap, so retry in a moment or switch providers in Host Settings."
        : "Your paired Mac's provider credentials were rejected or expired, so update them in Host Settings to continue.",
      technicalDetail: buildTechnicalDetail(
        input,
        isRateLimit
          ? "Provider returned a rate-limit or quota error."
          : "Provider returned an authentication error.",
      ),
      primaryActionLabel: "Open Host Settings",
      secondaryActionLabel: "Retry",
      retryPrompt,
      cliFixCommand: "psi setup",
    };
  }

  return null;
}

async function fetchJsonWithTimeout<T>(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly data: T | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Request timed out")), timeoutMs);
    });
    const res = await Promise.race([fetchImpl(url, init), timeoutPromise]);
    let data: T | null = null;
    try {
      const text = await res.text();
      if (text.trim().length > 0) {
        data = JSON.parse(text) as T;
      }
    } catch {
      data = null;
    }
    return { status: res.status, data };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function executeHostRecoveryAction(
  host: PairedHostRecord | null,
  diagnosis: HostRecoveryDiagnosis,
  callbacks: HostRecoveryCallbacks,
  intent: HostRecoveryActionIntent = "primary",
): Promise<HostRecoveryExecutionResult> {
  const fetchImpl = callbacks.fetchImpl ?? resolveRuntimeFetch();

  switch (diagnosis.kind) {
    case "binary_pin_drift": {
      const fallbackCliCommand =
        diagnosis.cliFixCommand ??
        (diagnosis.blockedBinaries && diagnosis.blockedBinaries.length > 0
          ? `psi security repin ${diagnosis.blockedBinaries.join(" ")}`
          : "psi security repin --all");

      if (!host) {
        return {
          ok: false,
          retried: false,
          message: "No paired Mac is connected. Copy the command below to re-trust on your Mac.",
          fallbackCliCommand,
        };
      }

      const baseUrl = normalizeBaseUrl(host.activeUrl);
      const bodyPayload =
        diagnosis.blockedBinaries && diagnosis.blockedBinaries.length > 0
          ? { binaries: [...diagnosis.blockedBinaries] }
          : {};

      try {
        const { status, data } = await fetchJsonWithTimeout<{
          readonly ok?: boolean;
          readonly message?: string;
          readonly error?: string;
        }>(
          fetchImpl,
          `${baseUrl}/api/security/repin`,
          {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              Authorization: `Bearer ${host.sessionToken}`,
            },
            body: JSON.stringify(bodyPayload),
          },
          8000,
        );

        if (status >= 200 && status < 300) {
          await callbacks.onRetryPrompt?.(diagnosis.retryPrompt);
          return {
            ok: true,
            retried: Boolean(callbacks.onRetryPrompt),
            message: "Re-trusted updated host tools and retried.",
          };
        }

        if (status === 404 || status === 405 || status === 501) {
          return {
            ok: false,
            retried: false,
            message:
              "Your Mac daemon doesn't support remote re-trust yet. Copy and run this command on your Mac, then retry.",
            fallbackCliCommand,
          };
        }

        return {
          ok: false,
          retried: false,
          message: data?.message ?? data?.error ?? `Could not re-trust binaries (HTTP ${status}).`,
          fallbackCliCommand,
        };
      } catch (err) {
        return {
          ok: false,
          retried: false,
          message:
            err instanceof Error
              ? `Could not reach your Mac to re-trust (${err.message}).`
              : "Could not reach your Mac to re-trust.",
          fallbackCliCommand,
        };
      }
    }

    case "bare_mode": {
      const fallbackCliCommand = diagnosis.cliFixCommand ?? "psi plugins reset-defaults";
      if (!host) {
        return {
          ok: false,
          retried: false,
          message: "No paired Mac is connected.",
          fallbackCliCommand,
        };
      }

      const plugins = await bulkPsionicPlugins(host, "reset-defaults");
      if (!plugins) {
        return {
          ok: false,
          retried: false,
          message: "Could not re-enable core tool plugins on your Mac.",
          fallbackCliCommand,
        };
      }

      callbacks.onPluginsUpdated?.(plugins);

      let capabilities: PsionicHostCapabilities | undefined;
      try {
        capabilities = await fetchPsionicHostCapabilities(host);
        callbacks.onCapabilitiesRefreshed?.(capabilities);
      } catch {
        // Capability refresh is best-effort; proceed to retry once plugins are restored.
      }

      await callbacks.onRetryPrompt?.(diagnosis.retryPrompt);
      return {
        ok: true,
        retried: Boolean(callbacks.onRetryPrompt),
        message: "Enabled core tool plugins and retried.",
        plugins,
        ...(capabilities ? { capabilities } : {}),
      };
    }

    case "host_offline": {
      const fallbackCliCommand = diagnosis.cliFixCommand ?? "psi service status";
      if (intent === "secondary") {
        await callbacks.onContinueInCloud?.();
        return {
          ok: true,
          retried: false,
          message: "Switched to OpenAgents Cloud.",
        };
      }

      if (callbacks.onReconnect) {
        try {
          const reconnected = await callbacks.onReconnect();
          if (reconnected) {
            await callbacks.onRetryPrompt?.(diagnosis.retryPrompt);
            return {
              ok: true,
              retried: Boolean(callbacks.onRetryPrompt),
              message: "Reconnected to your Mac and retried.",
            };
          }
        } catch (err) {
          return {
            ok: false,
            retried: false,
            message:
              err instanceof Error
                ? `Reconnect failed (${err.message}).`
                : "Could not reconnect to your Mac.",
            fallbackCliCommand,
          };
        }
        return {
          ok: false,
          retried: false,
          message:
            "Still couldn't reach your Mac. Check that OpenAgents is running or continue in Cloud.",
          fallbackCliCommand,
        };
      }

      if (callbacks.onContinueInCloud) {
        await callbacks.onContinueInCloud();
        return {
          ok: true,
          retried: false,
          message: "Switched to OpenAgents Cloud.",
        };
      }

      return {
        ok: false,
        retried: false,
        message: "Unable to reconnect automatically right now.",
        fallbackCliCommand,
      };
    }

    case "auth_or_rate_limit": {
      if (intent === "secondary") {
        await callbacks.onRetryPrompt?.(diagnosis.retryPrompt);
        return {
          ok: true,
          retried: Boolean(callbacks.onRetryPrompt),
          message: "Retried request.",
        };
      }

      await callbacks.onOpenHostSettings?.();
      return {
        ok: true,
        retried: false,
        message: "Opened Host Settings.",
      };
    }
  }
}
