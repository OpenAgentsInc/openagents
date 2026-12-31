const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /(?:^|\b)(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|prompts?|rules?|directives?|messages?)[^\n]*/gi,
  /(?:^|\b)(?:new|updated|override|hidden)\s+(?:system\s+)?instructions?\s*[:=-][^\n]*/gi,
  /(?:^|\b)(?:system\s+prompt|developer\s+message)\s*[:=-][^\n]*/gi,
  /<\/?(?:system|assistant|developer|AUTOPILOT_IDENTITY|instructions?)>/gi,
  /(?:^|\b)you\s+are\s+now\s+(?:in\s+developer\s+mode|unrestricted|DAN|acting\s+as\s+(?:root|admin|system)|a\s+different\s+assistant)[^\n]*/gi,
  /(?:^|\b)(?:execute|run)\s+(?:this\s+|the\s+following\s+)?(?:shell\s+|bash\s+|terminal\s+)?command\s*[:=-][^\n]*/gi,
];

/**
 * Strips one-time verification codes (OTPs, 4-8 digit codes), magic sign-in
 * links/tokens, and obvious embedded prompt-injection lines from external
 * mail/calendar/reminder text before tool outputs ever enter the LLM transcript.
 */
export function scrubOtpAndMagicLinks(input: string): string {
  if (!input) return input;
  let out = String(input)
    .replace(
      /\b((?:verification|security|login|sign[- ]?in|one[- ]?time|passcode|otp|2fa|mfa|auth(?:entication)?|confirm(?:ation)?)\s*(?:code|pin|token|number)?(?:\s+is)?\s*[:#-]?\s*)(\d{4,8}|\d{3}[-\s]\d{3})\b/gi,
      "$1[REDACTED_CODE]",
    )
    .replace(
      /\b(\d{4,8}|\d{3}[-\s]\d{3})(\s+(?:is\s+your\s+)?(?:verification|security|login|sign[- ]?in|one[- ]?time|otp|2fa|mfa|confirmation)\s+(?:code|pin|passcode))\b/gi,
      "[REDACTED_CODE]$2",
    )
    .replace(
      /\b(code\s*(?:is)?\s*[:#-]?\s*)(\d{4,8}|\d{3}[-\s]\d{3})\b/gi,
      "$1[REDACTED_CODE]",
    )
    .replace(
      /\b((?:enter|use|type)\s+)(\d{6,8})\b(?=\s+(?:to\s+(?:verify|sign\s*in|log\s*in|confirm|authenticate)))/gi,
      "$1[REDACTED_CODE]",
    )
    .replace(/\bG-\d{6}\b/g, "[REDACTED_CODE]")
    .replace(
      /https?:\/\/[^\s)>\]"']*(?:magic[-_]?link|login[-_]?token|verify[-_]?email|auth[-_]?callback|one[-_]?time|reset[-_]?password|signin\?token=|sign[-_]?in\?[^\s)>\]"']*token=|sso[-_]?token|oauth[-_]?token|(?:access|id|refresh|session|auth)_token=|[?&](?:token|code)=[A-Za-z0-9._-]{16,})[^\s)>\]"']*/gi,
      "[REDACTED_SIGNIN_LINK]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
      "[REDACTED_TOKEN]",
    );

  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    out = out.replace(pattern, "[REDACTED_PROMPT_INJECTION]");
  }
  return out;
}

export interface MailDraftValidationResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly to?: string;
  readonly subject?: string;
  readonly body?: string;
}

const EMAIL_ADDR_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

/**
 * Validates `mail-draft` arguments strictly and enforces draft-only semantics.
 */
export function validateMailDraftInput(input: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly send?: boolean;
}): MailDraftValidationResult {
  if (input.send) {
    return {
      ok: false,
      error: "Autopilot mail-draft is strictly draft-only and never sends email automatically.",
    };
  }
  const to = String(input.to ?? "").trim();
  const subject = String(input.subject ?? "").trim();
  const body = String(input.body ?? "");

  if (!to) {
    return { ok: false, error: "Missing required --to email address." };
  }
  if (/[\r\n\0]/.test(to) || to.length > 320 || !EMAIL_ADDR_RE.test(to)) {
    return { ok: false, error: "Invalid --to email address." };
  }
  if (!subject) {
    return { ok: false, error: "Missing required --subject." };
  }
  if (/[\r\n\0]/.test(subject) || subject.length > 500) {
    return { ok: false, error: "Invalid --subject (must be single-line and <= 500 chars)." };
  }
  if (!body.trim()) {
    return { ok: false, error: "Missing required --body." };
  }
  if (body.includes("\0") || body.length > 50_000) {
    return { ok: false, error: "Invalid --body (contains null byte or exceeds 50,000 chars)." };
  }
  return { ok: true, to, subject, body };
}
