/**
 * 11-Class Client-Side Secret Masking & Declarative Diagnostic Route Scrubbing (`SecretRedaction`).
 *
 * Pure TypeScript, zero runtime/DOM dependencies — shared across OpenAgents Desktop
 * (Electron) and OpenAgents Mobile (Nitro UI) to mask sensitive credentials in
 * transcripts as compact `Redacted <kind>` pills with explicit click-to-reveal,
 * and to scrub sensitive route segments/query params from diagnostic logs.
 */

export type SecretKind =
  | "aws_key"
  | "anthropic_key"
  | "github_token"
  | "google_api_key"
  | "openai_key"
  | "slack_token"
  | "stripe_key"
  | "stripe_webhook_secret"
  | "jwt"
  | "age_secret_key"
  | "pem_private_key";

export const SECRET_KIND_LABELS: Readonly<Record<SecretKind, string>> = {
  aws_key: "AWS key",
  anthropic_key: "Anthropic key",
  github_token: "GitHub token",
  google_api_key: "Google API key",
  openai_key: "OpenAI key",
  slack_token: "Slack token",
  stripe_key: "Stripe key",
  stripe_webhook_secret: "Stripe webhook secret",
  jwt: "JWT",
  age_secret_key: "age secret key",
  pem_private_key: "PEM private key",
};

export interface DetectedSecret {
  readonly kind: SecretKind;
  readonly label: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export type SecretTextSegment =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "secret";
      readonly secretKind: SecretKind;
      readonly label: string;
      readonly value: string;
      readonly start: number;
      readonly end: number;
    };

interface SecretDetectorRule {
  readonly kind: SecretKind;
  readonly priority: number;
  readonly regex: RegExp;
}

/**
 * Ordered 11-class secret detectors.
 * Priority resolves overlapping spans (lower number = higher specificity):
 * e.g. PEM blocks and `sk-ant-` Anthropic keys win over generic `sk-` OpenAI patterns.
 */
const SECRET_DETECTOR_RULES: readonly SecretDetectorRule[] = [
  {
    kind: "pem_private_key",
    priority: 1,
    regex:
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]+?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    kind: "anthropic_key",
    priority: 2,
    regex: /\bsk-ant-(?:api\d{2}|admin\d{2}|oat\d{2})-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    kind: "stripe_key",
    priority: 3,
    regex: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
  },
  {
    kind: "stripe_webhook_secret",
    priority: 4,
    regex: /\bwhsec_[0-9A-Za-z]{16,}\b/g,
  },
  {
    kind: "openai_key",
    priority: 5,
    regex: /\bsk-(?:(?:proj|svcacct|live|test)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{48,})\b/g,
  },
  {
    kind: "aws_key",
    priority: 6,
    regex: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g,
  },
  {
    kind: "github_token",
    priority: 7,
    regex: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
  },
  {
    kind: "google_api_key",
    priority: 8,
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    kind: "slack_token",
    priority: 9,
    regex: /\b(?:xox[baprs]-[0-9A-Za-z-]{10,}|xapp-\d+-[A-Za-z0-9]+-\d+-[A-Za-z0-9]+)\b/g,
  },
  {
    kind: "age_secret_key",
    priority: 10,
    regex: /\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}\b/g,
  },
  {
    kind: "jwt",
    priority: 11,
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}\b/g,
  },
];

/**
 * Fast pre-check regex to skip full rule scanning on ordinary prose.
 */
const QUICK_SECRET_HINT_RE =
  /(?:BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY|sk-ant-|sk_(?:live|test)_|rk_(?:live|test)_|whsec_|sk-|AKIA|ASIA|ABIA|ACCA|gh[pousr]_|github_pat_|AIza|xox[baprs]-|xapp-|AGE-SECRET-KEY-1|eyJ[A-Za-z0-9_-]{8,}\.eyJ)/;

interface RawCandidate extends DetectedSecret {
  readonly priority: number;
}

/**
 * Detects all non-overlapping secrets across the 11 supported credential classes.
 * Returns matches sorted by ascending `start` offset.
 */
export function detectSecrets(text: string): ReadonlyArray<DetectedSecret> {
  if (!text || !QUICK_SECRET_HINT_RE.test(text)) {
    return [];
  }

  const candidates: RawCandidate[] = [];
  for (const rule of SECRET_DETECTOR_RULES) {
    rule.regex.lastIndex = 0;
    let match = rule.regex.exec(text);
    while (match !== null) {
      const value = match[0];
      const start = match.index;
      const end = start + value.length;
      candidates.push({
        kind: rule.kind,
        label: SECRET_KIND_LABELS[rule.kind],
        value,
        start,
        end,
        priority: rule.priority,
      });
      if (value.length === 0) {
        rule.regex.lastIndex += 1;
      }
      match = rule.regex.exec(text);
    }
  }

  if (candidates.length === 0) {
    return [];
  }

  // Sort by start offset, then higher specificity (lower priority), then longer match.
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.end - a.end;
  });

  const resolved: DetectedSecret[] = [];
  let lastEnd = -1;
  for (const candidate of candidates) {
    if (candidate.start < lastEnd) {
      continue;
    }
    resolved.push({
      kind: candidate.kind,
      label: candidate.label,
      value: candidate.value,
      start: candidate.start,
      end: candidate.end,
    });
    lastEnd = candidate.end;
  }

  return resolved;
}

/**
 * Fast boolean check for whether `text` contains any of the 11 secret classes.
 */
export function containsSecret(text: string): boolean {
  return detectSecrets(text).length > 0;
}

/**
 * Splits `text` into alternating plain-text and detected-secret segments for
 * UI rendering (e.g. inline `Redacted <kind>` click-to-reveal pills).
 */
export function splitTextWithSecrets(text: string): ReadonlyArray<SecretTextSegment> {
  if (!text) return [];
  const matches = detectSecrets(text);
  if (matches.length === 0) {
    return [{ kind: "text", text }];
  }

  const segments: SecretTextSegment[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, match.start) });
    }
    segments.push({
      kind: "secret",
      secretKind: match.kind,
      label: match.label,
      value: match.value,
      start: match.start,
      end: match.end,
    });
    cursor = match.end;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", text: text.slice(cursor) });
  }
  return segments;
}

/**
 * Replaces every detected secret with a deterministic `[Redacted <kind>]` marker.
 */
export function redactSecrets(text: string): string {
  if (!text) return text;
  const matches = detectSecrets(text);
  if (matches.length === 0) return text;

  let out = "";
  let cursor = 0;
  for (const match of matches) {
    out += text.slice(cursor, match.start);
    out += `[Redacted ${match.label}]`;
    cursor = match.end;
  }
  out += text.slice(cursor);
  return out;
}

export interface RouteScrubRule {
  /**
   * Declarative path pattern using `:seg` placeholders for sensitive path segments,
   * e.g. `"invite/:seg"` or `"oauth/callback"`.
   */
  readonly pattern: string;
  /**
   * When true, any query string and fragment immediately following the matched route
   * is scrubbed to `?redacted` / `#redacted`.
   */
  readonly scrubQueryAndHash?: boolean;
}

export const DEFAULT_ROUTE_SCRUB_RULES: readonly RouteScrubRule[] = [
  { pattern: "invite/:seg", scrubQueryAndHash: true },
  { pattern: "invites/:seg", scrubQueryAndHash: true },
  { pattern: "oauth/callback", scrubQueryAndHash: true },
  { pattern: "auth/callback", scrubQueryAndHash: true },
  { pattern: "reset-password/:seg", scrubQueryAndHash: true },
  { pattern: "verify-email/:seg", scrubQueryAndHash: true },
  { pattern: "magic-link/:seg", scrubQueryAndHash: true },
];

const SENSITIVE_QUERY_PARAM_RE =
  /([?&#](?:access_token|refresh_token|id_token|token|code|state|secret|api_key|apikey|key|session|session_token|sig|signature|password|passwd|auth|credential)=)([^&#\s"'<>]+)/gi;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileRouteRule(rule: RouteScrubRule): {
  readonly regex: RegExp;
  readonly replacement: string;
} {
  const normalized = rule.pattern.replace(/^\/+|\/+$/g, "");
  const parts = normalized.split("/");
  const regexParts: string[] = [];
  const replaceParts: string[] = [];

  for (const part of parts) {
    if (part === ":seg") {
      regexParts.push("[^/?#\\s\"'<>]+");
      replaceParts.push(":seg");
    } else {
      regexParts.push(escapeRegExp(part));
      replaceParts.push(part);
    }
  }

  const tail = rule.scrubQueryAndHash ? "(?:\\?[^#\\s\"'<>]*)?(?:#[^\\s\"'<>]*)?" : "";
  const regex = new RegExp(`(\\/)${regexParts.join("\\/")}${tail}`, "gi");
  const replacement = `$1${replaceParts.join("/")}`;
  return { regex, replacement };
}

/**
 * Declaratively scrubs sensitive route segments (such as `invite/:seg` and
 * `oauth/callback?...`), sensitive query parameters, and any embedded 11-class
 * secrets from URLs, routes, or diagnostic log lines.
 */
export function scrubDiagnosticRoute(
  input: string,
  extraRules: readonly RouteScrubRule[] = [],
): string {
  if (!input) return input;
  let result = input;

  const rules =
    extraRules.length > 0
      ? [...DEFAULT_ROUTE_SCRUB_RULES, ...extraRules]
      : DEFAULT_ROUTE_SCRUB_RULES;

  for (const rule of rules) {
    const compiled = compileRouteRule(rule);
    result = result.replace(compiled.regex, compiled.replacement);
  }

  result = result.replace(SENSITIVE_QUERY_PARAM_RE, "$1:redacted");
  return redactSecrets(result);
}
