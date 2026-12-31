import { type PairedHostRecord, resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import { normalizeHostBaseUrl } from "./shared.ts";
import type { RawSseSessionEvent } from "./transcriptParser.ts";

export type ChoiceLetter = "A" | "B" | "C" | "D";

export const CHOICE_LETTERS: ReadonlyArray<ChoiceLetter> = ["A", "B", "C", "D"];

export interface ChoiceOption {
  readonly letter: ChoiceLetter;
  readonly label: string;
  readonly detail?: string;
}

export interface ChoiceCardModel {
  readonly id: string;
  readonly question: string;
  readonly options: ReadonlyArray<ChoiceOption>;
  readonly selectedLetter?: ChoiceLetter | undefined;
  readonly turnNumber: number;
}

export interface ConnectorAuthCardModel {
  readonly id: string;
  readonly connectorId: string;
  readonly name: string;
  readonly verified: boolean;
  readonly pitch: string;
  readonly connected: boolean;
  readonly authUrl?: string | undefined;
  readonly turnNumber: number;
}

export type ScheduleProposalStatus = "pending" | "accepted" | "dismissed";

export interface ScheduleProposalCardModel {
  readonly id: string;
  readonly summary: string;
  readonly cronExpression: string;
  readonly cadenceLabel: string;
  readonly status: ScheduleProposalStatus;
  readonly gateCommand?: string;
  readonly prompt?: string;
  readonly turnNumber: number;
}

export type CitationKind = "github" | "linear" | "slack" | "notion" | "web" | "file";

export interface CitationChipModel {
  readonly kind: CitationKind;
  readonly label: string;
  readonly url?: string;
  readonly filePath?: string;
}

export type PlanStepStatus = "pending" | "in_progress" | "done" | "failed" | "skipped";

export interface PlanChecklistStep {
  readonly id?: string;
  readonly title: string;
  readonly status: PlanStepStatus;
}

export interface PlanChecklistModel {
  readonly id: string;
  readonly title?: string;
  readonly steps: ReadonlyArray<PlanChecklistStep>;
  readonly doneCount: number;
  readonly totalCount: number;
  readonly turnNumber: number;
}

export type UserReactionEmoji = "👍" | "✅" | "👀";

export type UserReactionMap = Readonly<Record<number, UserReactionEmoji>>;

export interface ExtractedAgentCards {
  readonly choiceCards: ReadonlyArray<ChoiceCardModel>;
  readonly connectorAuthCards: ReadonlyArray<ConnectorAuthCardModel>;
  readonly scheduleProposalCards: ReadonlyArray<ScheduleProposalCardModel>;
  readonly planChecklists: ReadonlyArray<PlanChecklistModel>;
  readonly userReactions: UserReactionMap;
}

export type ScheduleProposalTarget =
  | {
      readonly kind: "cloud";
      readonly cloudAgentId: string;
      readonly authToken: string;
      readonly apiBaseUrl?: string;
    }
  | {
      readonly kind: "daemon";
      readonly activeUrl: string;
      readonly sessionToken: string;
      readonly sessionId?: string;
    }
  | (PairedHostRecord & { readonly sessionId?: string });

export interface AcceptScheduleProposalOptions {
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

export interface AcceptScheduleProposalResult {
  readonly ok: boolean;
  readonly triggerId?: string;
  readonly endpoint?: string;
  readonly status?: number;
  readonly error?: string;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

function asString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function parseJsonObject(raw?: string): UnknownRecord | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function normalizeChoiceLetter(raw: unknown, fallbackIndex?: number): ChoiceLetter | undefined {
  if (typeof raw === "string") {
    const upper = raw.trim().toUpperCase();
    if (upper === "A" || upper === "B" || upper === "C" || upper === "D") {
      return upper;
    }
    const prefix = /^([ABCD])(?:[.):\s-]|$)/.exec(upper);
    if (prefix) return prefix[1] as ChoiceLetter;
  }
  if (typeof fallbackIndex === "number" && fallbackIndex >= 0 && fallbackIndex < CHOICE_LETTERS.length) {
    return CHOICE_LETTERS[fallbackIndex];
  }
  return undefined;
}

function parseChoiceOptions(raw: unknown): ReadonlyArray<ChoiceOption> {
  if (!Array.isArray(raw)) return [];
  const options: ChoiceOption[] = [];
  const usedLetters = new Set<ChoiceLetter>();

  for (let i = 0; i < raw.length && options.length < CHOICE_LETTERS.length; i++) {
    const item = raw[i];
    if (typeof item === "string") {
      const label = item.trim();
      if (!label) continue;
      const letter = CHOICE_LETTERS.find((l) => !usedLetters.has(l));
      if (!letter) break;
      usedLetters.add(letter);
      options.push({ letter, label });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const label = asString(rec.label) ?? asString(rec.title) ?? asString(rec.text) ?? asString(rec.value);
    if (!label) continue;
    const requestedLetter = normalizeChoiceLetter(rec.letter ?? rec.key ?? rec.id);
    const letter =
      requestedLetter && !usedLetters.has(requestedLetter)
        ? requestedLetter
        : CHOICE_LETTERS.find((l) => !usedLetters.has(l));
    if (!letter) break;
    usedLetters.add(letter);
    const detail = asString(rec.detail) ?? asString(rec.description) ?? asString(rec.subtitle);
    options.push(detail ? { letter, label, detail } : { letter, label });
  }

  return options;
}

function resolveSelectedLetterFromAnswer(
  options: ReadonlyArray<ChoiceOption>,
  answer: unknown,
): ChoiceLetter | undefined {
  const direct = normalizeChoiceLetter(answer);
  if (direct && options.some((o) => o.letter === direct)) return direct;
  const text = asString(answer)?.toLowerCase();
  if (!text) return undefined;
  const byLabel = options.find((o) => o.label.toLowerCase() === text);
  if (byLabel) return byLabel.letter;
  const byPrefix = options.find((o) => text.startsWith(`${o.letter.toLowerCase()} `) || text.startsWith(`${o.letter.toLowerCase()}:`));
  return byPrefix?.letter;
}

function normalizeConnectorName(connectorId: string, providedName?: string): string {
  if (providedName) return providedName;
  const map: Record<string, string> = {
    github: "GitHub",
    gmail: "Gmail",
    "google-calendar": "Google Calendar",
    calendar: "Google Calendar",
    "google-drive": "Google Drive",
    drive: "Google Drive",
    slack: "Slack",
    linear: "Linear",
    notion: "Notion",
    outlook: "Outlook",
    teams: "Microsoft Teams",
    jira: "Jira",
    health: "Apple Health",
    "apple-health": "Apple Health",
  };
  const norm = connectorId.trim().toLowerCase();
  if (map[norm]) return map[norm]!;
  return connectorId
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

function defaultCadenceLabel(cronExpression: string): string {
  const fields = cronExpression.trim().split(/\s+/);
  if (fields.length >= 5) {
    const [min, hour, dom, mon, dow] = fields;
    if (dom === "*" && mon === "*") {
      if (dow === "*" && hour !== "*" && /^\d+$/.test(hour!) && /^\d+$/.test(min!)) {
        const h = Number.parseInt(hour!, 10);
        if (h >= 5 && h <= 11) return "Yes, every morning";
        if (h >= 12 && h <= 17) return "Yes, every afternoon";
        if (h >= 18 && h <= 22) return "Yes, every evening";
        return "Yes, every day";
      }
      if (dow === "1-5") return "Yes, every weekday";
      if (dow === "1" || dow?.toUpperCase() === "MON") return "Yes, every Monday";
      if (dow === "5" || dow?.toUpperCase() === "FRI") return "Yes, every Friday";
      if (hour === "*" && (min === "0" || min === "00")) return "Yes, every hour";
    }
  }
  return "Yes, schedule it";
}

function normalizeScheduleStatus(raw: unknown): ScheduleProposalStatus {
  const s = asString(raw)?.toLowerCase();
  if (s === "accepted" || s === "active" || s === "confirmed" || s === "scheduled") {
    return "accepted";
  }
  if (s === "dismissed" || s === "declined" || s === "rejected" || s === "cancelled" || s === "canceled") {
    return "dismissed";
  }
  return "pending";
}

function normalizePlanStepStatus(raw: unknown): PlanStepStatus {
  const s = asString(raw)?.toLowerCase().replace(/\s+/g, "_");
  switch (s) {
    case "done":
    case "completed":
    case "complete":
    case "finished":
    case "success":
    case "passed":
      return "done";
    case "in_progress":
    case "in-progress":
    case "running":
    case "active":
    case "working":
    case "started":
      return "in_progress";
    case "failed":
    case "error":
      return "failed";
    case "skipped":
    case "cancelled":
    case "canceled":
      return "skipped";
    default:
      return "pending";
  }
}

function parsePlanSteps(raw: unknown): ReadonlyArray<PlanChecklistStep> {
  if (!Array.isArray(raw)) return [];
  const steps: PlanChecklistStep[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const title = item.trim();
      if (title) steps.push({ title, status: "pending" });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const title =
      asString(rec.title) ??
      asString(rec.content) ??
      asString(rec.step) ??
      asString(rec.text) ??
      asString(rec.label) ??
      asString(rec.activeForm);
    if (!title) continue;
    const id = asString(rec.id);
    const status =
      typeof rec.done === "boolean"
        ? rec.done
          ? "done"
          : "pending"
        : normalizePlanStepStatus(rec.status ?? rec.state);
    steps.push(id ? { id, title, status } : { title, status });
  }
  return steps;
}

function normalizeReactionEmoji(raw: unknown): UserReactionEmoji | undefined {
  const s = asString(raw);
  if (!s) return undefined;
  if (s === "👍" || s === "✅" || s === "👀") return s;
  switch (s.toLowerCase()) {
    case "thumbs_up":
    case "thumbsup":
    case "+1":
    case "like":
      return "👍";
    case "check":
    case "checkmark":
    case "white_check_mark":
    case "done":
      return "✅";
    case "eyes":
    case "looking":
    case "watching":
      return "👀";
    default:
      return undefined;
  }
}

function normalizeToolName(name?: string): string {
  return (name ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function isChoiceToolName(name?: string): boolean {
  const n = normalizeToolName(name);
  return (
    n === "ask_question" ||
    n === "ask_user_question" ||
    n === "choice_card" ||
    n === "present_choices"
  );
}

function isConnectorAuthToolName(name?: string): boolean {
  const n = normalizeToolName(name);
  return (
    n === "request_connector_auth" ||
    n === "connector_auth" ||
    n === "connector_auth_card" ||
    n === "authorize_connector"
  );
}

function isScheduleProposalToolName(name?: string): boolean {
  const n = normalizeToolName(name);
  return (
    n === "propose_schedule" ||
    n === "schedule_proposal" ||
    n === "schedule_proposal_card" ||
    n === "suggest_schedule"
  );
}

function isPlanChecklistToolName(name?: string): boolean {
  const n = normalizeToolName(name);
  return (
    n === "update_steps" ||
    n === "todowrite" ||
    n === "todo_write" ||
    n === "update_plan" ||
    n === "plan_checklist"
  );
}

/** Pure state transition: lock a choice card onto the selected letter. */
export function selectChoiceCardOption(
  card: ChoiceCardModel,
  letter: ChoiceLetter,
): ChoiceCardModel {
  if (!card.options.some((opt) => opt.letter === letter)) return card;
  if (card.selectedLetter === letter) return card;
  return { ...card, selectedLetter: letter };
}

/** Pure state transition: toggle/update connector authorization status. */
export function updateConnectorAuthState(
  card: ConnectorAuthCardModel,
  connected: boolean,
): ConnectorAuthCardModel {
  if (card.connected === connected) return card;
  return { ...card, connected };
}

/** Pure state transition: mark a schedule proposal accepted or dismissed. */
export function resolveScheduleProposal(
  card: ScheduleProposalCardModel,
  status: Exclude<ScheduleProposalStatus, "pending">,
): ScheduleProposalCardModel {
  if (card.status === status) return card;
  return { ...card, status };
}

const KNOWN_FILE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "jsonc",
  "md",
  "mdx",
  "txt",
  "yml",
  "yaml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "swift",
  "kt",
  "kts",
  "java",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "m",
  "mm",
  "rs",
  "go",
  "py",
  "rb",
  "ex",
  "exs",
  "zig",
  "coax",
  "wgsl",
  "metal",
  "sh",
  "zsh",
  "bash",
  "sql",
  "graphql",
  "gql",
  "proto",
  "tf",
  "tfvars",
  "vue",
  "svelte",
  "astro",
  "lock",
  "env",
  "plist",
  "gradle",
  "xcconfig",
  "pbxproj",
  "dockerfile",
]);

const KNOWN_EXTENSIONLESS_FILES = new Set([
  "makefile",
  "dockerfile",
  "procfile",
  "gemfile",
  "podfile",
  "rakefile",
  "brewfile",
  "justfile",
  "license",
  "readme",
]);

function classifyUrlProvider(url: string): CitationKind {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "github.com" || host.endsWith(".github.com")) return "github";
    if (host === "linear.app" || host.endsWith(".linear.app")) return "linear";
    if (host === "slack.com" || host.endsWith(".slack.com")) return "slack";
    if (host === "notion.so" || host.endsWith(".notion.so") || host.endsWith(".notion.site")) {
      return "notion";
    }
    return "web";
  } catch {
    return "web";
  }
}

function cleanProviderCitationLabel(kind: CitationKind, rawLabel: string, url: string): string {
  const trimmed = rawLabel.trim();
  if (kind === "github") {
    const stripped = trimmed.replace(/^github\s+/i, "").trim();
    if (stripped.length > 0 && stripped.toLowerCase() !== "github") {
      return stripped;
    }
    const issueOrPr = /\/(?:issues|pull)\/(\d+)/i.exec(url);
    if (issueOrPr) return `#${issueOrPr[1]}`;
    try {
      const segments = new URL(url).pathname.split("/").filter(Boolean);
      return segments[segments.length - 1] ?? "GitHub";
    } catch {
      return "GitHub";
    }
  }
  if (kind === "linear") {
    const stripped = trimmed.replace(/^linear\s+/i, "").trim();
    return stripped.length > 0 ? stripped : "Linear";
  }
  if (kind === "slack") {
    const stripped = trimmed.replace(/^slack\s+/i, "").trim();
    return stripped.length > 0 ? stripped : "Slack";
  }
  if (kind === "notion") {
    const stripped = trimmed.replace(/^notion\s+/i, "").trim();
    return stripped.length > 0 ? stripped : "Notion";
  }
  if (trimmed.length > 0 && !/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return trimmed || url;
  }
}

function extractFilePathFromCodeToken(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 180) return null;
  if (/[\s"'<>|&;$*?`\\]/.test(trimmed)) return null;
  if (trimmed.includes("://") || trimmed.startsWith("-")) return null;

  // Strip optional `:line` or `:line:col` / `:line-end` suffix.
  const withoutLine = trimmed.replace(/:(\d+)(?:[:-]\d+)?$/, "");
  if (!withoutLine) return null;

  // Strip leading `./` for clean display/path.
  const clean = withoutLine.replace(/^\.\//, "");
  const segments = clean.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const base = segments[segments.length - 1]!;
  const baseLower = base.toLowerCase();

  // Reject reverse-DNS bundle identifiers like `com.openagents.app` when there's no slash.
  if (!clean.includes("/") && /^(?:com|org|net|io|ai|app|dev)\.[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(clean)) {
    return null;
  }

  if (KNOWN_EXTENSIONLESS_FILES.has(baseLower)) {
    return clean;
  }

  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return null;
  const ext = base.slice(dotIdx + 1).toLowerCase();
  if (!KNOWN_FILE_EXTENSIONS.has(ext)) return null;

  // Avoid matching bare version numbers or decimals like `1.2`.
  if (/^\d+(?:\.\d+)+$/.test(base)) return null;

  return clean;
}

/**
 * Extracts deduplicated inline citation chips from Markdown text:
 * - Provider markdown links (`[GitHub #15071](https://github.com/...)`, Linear, Slack, Notion, Web)
 * - Bare GitHub issue/PR numbers (`#1234`)
 * - Inline code file path citations (`` `src/App.tsx` ``, `` `NEEDS_OWNER.md` ``)
 */
export function extractCitationChips(markdownText: string): ReadonlyArray<CitationChipModel> {
  if (!markdownText || !markdownText.trim()) return [];

  // Remove fenced code blocks so code samples never generate false citations.
  const withoutFences = markdownText.replace(/```[\s\S]*?```/g, " ");

  const chips: CitationChipModel[] = [];
  const seen = new Set<string>();
  const linkedIssueNumbers = new Set<string>();

  const pushChip = (chip: CitationChipModel) => {
    const key = `${chip.kind}|${chip.label.toLowerCase()}|${(chip.url ?? chip.filePath ?? "").toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    chips.push(chip);
  };

  // 1. Markdown links: [label](https://...)
  const mdLinkRe = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
  const linkSpans: Array<{ readonly start: number; readonly end: number }> = [];
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = mdLinkRe.exec(withoutFences)) !== null) {
    linkSpans.push({ start: linkMatch.index, end: linkMatch.index + linkMatch[0].length });
    const rawLabel = linkMatch[1]!;
    const url = linkMatch[2]!;
    const kind = classifyUrlProvider(url);
    const label = cleanProviderCitationLabel(kind, rawLabel, url);
    if (kind === "github") {
      const issueInLabel = /#(\d{2,7})\b/.exec(label);
      if (issueInLabel) linkedIssueNumbers.add(issueInLabel[1]!);
      const issueInUrl = /\/(?:issues|pull)\/(\d{2,7})\b/.exec(url);
      if (issueInUrl) linkedIssueNumbers.add(issueInUrl[1]!);
    }
    pushChip({ kind, label, url });
  }

  // Mask markdown links out so bare #1234 and inline code inside links aren't double-counted.
  let masked = withoutFences;
  for (let i = linkSpans.length - 1; i >= 0; i--) {
    const span = linkSpans[i]!;
    masked = `${masked.slice(0, span.start)}${" ".repeat(span.end - span.start)}${masked.slice(span.end)}`;
  }

  // 2. Inline code file path citations: `src/App.tsx`, `NEEDS_OWNER.md`
  const inlineCodeRe = /`([^`\n]+)`/g;
  const codeSpans: Array<{ readonly start: number; readonly end: number }> = [];
  let codeMatch: RegExpExecArray | null;
  while ((codeMatch = inlineCodeRe.exec(masked)) !== null) {
    codeSpans.push({ start: codeMatch.index, end: codeMatch.index + codeMatch[0].length });
    const filePath = extractFilePathFromCodeToken(codeMatch[1]!);
    if (filePath) {
      pushChip({ kind: "file", label: filePath, filePath });
    }
  }

  // Mask inline code and bare URLs before scanning bare #1234 issue references.
  let proseOnly = masked;
  for (let i = codeSpans.length - 1; i >= 0; i--) {
    const span = codeSpans[i]!;
    proseOnly = `${proseOnly.slice(0, span.start)}${" ".repeat(span.end - span.start)}${proseOnly.slice(span.end)}`;
  }
  proseOnly = proseOnly.replace(/https?:\/\/[^\s)<>]+/g, " ");

  // 3. Bare `#1234` GitHub issue/PR references (not hex colors like #000000 or #1234ab, not inside URLs).
  const bareIssueRe = /(^|[\s([{"'])#([1-9]\d{0,6})(?![0-9a-fA-F])/g;
  let issueMatch: RegExpExecArray | null;
  while ((issueMatch = bareIssueRe.exec(proseOnly)) !== null) {
    const num = issueMatch[2]!;
    if (linkedIssueNumbers.has(num)) continue;
    pushChip({ kind: "github", label: `#${num}` });
  }

  return chips;
}

/**
 * Extracts all 6 structured inline Agent Card / annotation models from raw daemon SSE events:
 * 1. `choiceCards` (`ask_question` tool calls & `choice_card` events)
 * 2. `connectorAuthCards` (`request_connector_auth` tool calls & `connector_auth_card` events)
 * 3. `scheduleProposalCards` (`propose_schedule` tool calls & `schedule_proposal_card` events)
 * 4. `planChecklists` (`update_steps` / `TodoWrite` tool calls & `plan_checklist` events)
 * 5. `userReactions` (`user_reaction` / `message_reaction` events & reaction metadata)
 * (Plus `extractCitationChips` for inline markdown citations.)
 */
export function extractAgentCardsFromEvents(
  events: ReadonlyArray<RawSseSessionEvent>,
): ExtractedAgentCards {
  const choiceOrder: string[] = [];
  const choiceById = new Map<string, ChoiceCardModel>();

  const connectorOrder: string[] = [];
  const connectorById = new Map<string, ConnectorAuthCardModel>();

  const scheduleOrder: string[] = [];
  const scheduleById = new Map<string, ScheduleProposalCardModel>();

  const planOrder: string[] = [];
  const planById = new Map<string, PlanChecklistModel>();

  const userReactions: Record<number, UserReactionEmoji> = {};

  let currentTurn = 0;

  const upsertChoice = (card: ChoiceCardModel) => {
    const existing = choiceById.get(card.id);
    if (!existing) {
      choiceOrder.push(card.id);
      choiceById.set(card.id, card);
    } else {
      choiceById.set(card.id, {
        ...existing,
        ...card,
        options: card.options.length > 0 ? card.options : existing.options,
        selectedLetter: card.selectedLetter ?? existing.selectedLetter,
      });
    }
  };

  const upsertConnector = (card: ConnectorAuthCardModel) => {
    const existing = connectorById.get(card.id);
    if (!existing) {
      connectorOrder.push(card.id);
      connectorById.set(card.id, card);
    } else {
      connectorById.set(card.id, {
        ...existing,
        ...card,
        connected: card.connected || existing.connected,
        authUrl: card.authUrl ?? existing.authUrl,
      });
    }
  };

  const upsertSchedule = (card: ScheduleProposalCardModel) => {
    const existing = scheduleById.get(card.id);
    if (!existing) {
      scheduleOrder.push(card.id);
      scheduleById.set(card.id, card);
    } else {
      scheduleById.set(card.id, {
        ...existing,
        ...card,
        status: card.status !== "pending" ? card.status : existing.status,
      });
    }
  };

  const upsertPlan = (card: PlanChecklistModel) => {
    if (!planById.has(card.id)) {
      planOrder.push(card.id);
    }
    planById.set(card.id, card);
  };

  const ingestChoicePayload = (
    payload: UnknownRecord,
    fallbackId: string,
    turnNumber: number,
  ) => {
    // Support multi-question payloads `{ questions: [{ question, options }] }`
    if (Array.isArray(payload.questions)) {
      payload.questions.forEach((entry, idx) => {
        const qRec = asRecord(entry);
        if (!qRec) return;
        const qId = asString(qRec.id) ?? `${fallbackId}_${idx + 1}`;
        ingestChoicePayload(qRec, qId, turnNumber);
      });
      return;
    }

    const question =
      asString(payload.question) ??
      asString(payload.prompt) ??
      asString(payload.title) ??
      asString(payload.header);
    const options = parseChoiceOptions(payload.options ?? payload.choices);
    if (!question || options.length === 0) return;

    const id = asString(payload.id) ?? fallbackId;
    const selectedLetter = resolveSelectedLetterFromAnswer(
      options,
      payload.selectedLetter ?? payload.selected ?? payload.answer,
    );

    upsertChoice({
      id,
      question,
      options,
      ...(selectedLetter ? { selectedLetter } : {}),
      turnNumber,
    });
  };

  const ingestConnectorPayload = (
    payload: UnknownRecord,
    fallbackId: string,
    turnNumber: number,
  ) => {
    const connectorId =
      asString(payload.connectorId) ??
      asString(payload.connector_id) ??
      asString(payload.provider) ??
      asString(payload.appId) ??
      asString(payload.slug);
    const rawName = asString(payload.name) ?? asString(payload.appName) ?? asString(payload.title);
    const resolvedConnectorId =
      connectorId ?? (rawName ? rawName.toLowerCase().replace(/\s+/g, "-") : undefined);
    if (!resolvedConnectorId) return;

    const id = asString(payload.id) ?? fallbackId;
    const name = normalizeConnectorName(resolvedConnectorId, rawName);
    const verified = asBoolean(payload.verified) ?? true;
    const pitch =
      asString(payload.pitch) ??
      asString(payload.description) ??
      asString(payload.reason) ??
      `Connect ${name} so OpenAgents can help with this task.`;
    const connected =
      asBoolean(payload.connected) ??
      (asString(payload.status)?.toLowerCase() === "connected" ? true : false);
    const authUrl =
      asString(payload.authUrl) ?? asString(payload.auth_url) ?? asString(payload.url);

    upsertConnector({
      id,
      connectorId: resolvedConnectorId,
      name,
      verified,
      pitch,
      connected,
      ...(authUrl ? { authUrl } : {}),
      turnNumber,
    });
  };

  const ingestSchedulePayload = (
    payload: UnknownRecord,
    fallbackId: string,
    turnNumber: number,
  ) => {
    const summary =
      asString(payload.summary) ??
      asString(payload.description) ??
      asString(payload.title) ??
      asString(payload.proposal);
    const cronExpression =
      asString(payload.cronExpression) ??
      asString(payload.cron_expression) ??
      asString(payload.cron) ??
      asString(payload.schedule);
    if (!summary || !cronExpression) return;

    const id = asString(payload.id) ?? fallbackId;
    const cadenceLabel =
      asString(payload.cadenceLabel) ??
      asString(payload.cadence_label) ??
      asString(payload.acceptLabel) ??
      defaultCadenceLabel(cronExpression);
    const status = normalizeScheduleStatus(payload.status);
    const gateCommand = asString(payload.gateCommand) ?? asString(payload.gate_command);
    const prompt = asString(payload.prompt);

    upsertSchedule({
      id,
      summary,
      cronExpression,
      cadenceLabel,
      status,
      ...(gateCommand ? { gateCommand } : {}),
      ...(prompt ? { prompt } : {}),
      turnNumber,
    });
  };

  const ingestPlanPayload = (
    payload: UnknownRecord,
    fallbackId: string,
    turnNumber: number,
  ) => {
    const steps = parsePlanSteps(payload.steps ?? payload.todos ?? payload.items ?? payload.tasks);
    if (steps.length === 0) return;

    const id = asString(payload.planId) ?? asString(payload.id) ?? fallbackId;
    const title = asString(payload.title);
    const doneCount = steps.filter((s) => s.status === "done").length;

    upsertPlan({
      id,
      ...(title ? { title } : {}),
      steps,
      doneCount,
      totalCount: steps.length,
      turnNumber,
    });
  };

  const ingestReactionFromRecord = (rec: UnknownRecord, fallbackTurn: number) => {
    const metadata = asRecord(rec.metadata);
    const rawEmoji =
      rec.emoji ??
      rec.reaction ??
      metadata?.userReaction ??
      metadata?.reaction ??
      metadata?.emoji;
    const emoji = normalizeReactionEmoji(rawEmoji);
    if (!emoji) return;
    const turnNum =
      asNumber(rec.targetTurnNumber) ??
      asNumber(rec.turnNumber) ??
      asNumber(metadata?.turnNumber) ??
      fallbackTurn;
    if (turnNum > 0) {
      userReactions[turnNum] = emoji;
    }
  };

  for (let idx = 0; idx < events.length; idx++) {
    const ev = events[idx]!;
    const evRec = ev as unknown as UnknownRecord;
    const evTurn = asNumber(ev.turnNumber);
    if (evTurn !== undefined && evTurn > 0) {
      currentTurn = evTurn;
    } else if (ev.type === "turn_start") {
      currentTurn += 1;
    }
    const turnNum = evTurn ?? (currentTurn || 1);

    // Check top-level reaction metadata on any event (e.g. turn_start, turn_complete, user_reaction)
    if (ev.type === "user_reaction" || ev.type === "message_reaction") {
      ingestReactionFromRecord(evRec, turnNum);
      continue;
    }
    ingestReactionFromRecord(evRec, turnNum);

    // Check if a new user prompt directly answers a pending choice card from the previous turn
    if (ev.type === "turn_start" && typeof ev.prompt === "string" && choiceOrder.length > 0) {
      const lastChoiceId = choiceOrder[choiceOrder.length - 1]!;
      const lastChoice = choiceById.get(lastChoiceId);
      if (lastChoice && !lastChoice.selectedLetter && lastChoice.turnNumber < turnNum) {
        const matched = resolveSelectedLetterFromAnswer(lastChoice.options, ev.prompt);
        if (matched) {
          choiceById.set(lastChoiceId, selectChoiceCardOption(lastChoice, matched));
        }
      }
    }

    // Top-level structured card events
    if (ev.type === "choice_card") {
      const payload = asRecord(evRec.card) ?? asRecord(evRec.event) ?? evRec;
      ingestChoicePayload(payload, `choice_${ev.seq ?? idx + 1}`, turnNum);
      continue;
    }

    if (ev.type === "choice_selected" || ev.type === "choice_card_resolved") {
      const targetId = asString(evRec.cardId) ?? asString(evRec.id) ?? choiceOrder[choiceOrder.length - 1];
      if (targetId && choiceById.has(targetId)) {
        const existing = choiceById.get(targetId)!;
        const letter = resolveSelectedLetterFromAnswer(
          existing.options,
          evRec.selectedLetter ?? evRec.letter ?? evRec.answer,
        );
        if (letter) {
          choiceById.set(targetId, selectChoiceCardOption(existing, letter));
        }
      }
      continue;
    }

    if (ev.type === "connector_auth_card") {
      const payload = asRecord(evRec.card) ?? asRecord(evRec.event) ?? evRec;
      ingestConnectorPayload(payload, `connector_${ev.seq ?? idx + 1}`, turnNum);
      continue;
    }

    if (ev.type === "connector_connected" || ev.type === "connector_auth_resolved") {
      const cardId = asString(evRec.cardId) ?? asString(evRec.id);
      const connectorId = asString(evRec.connectorId) ?? asString(evRec.connector_id);
      const connected = asBoolean(evRec.connected) ?? true;
      for (const id of connectorOrder) {
        const existing = connectorById.get(id)!;
        if (
          (cardId && existing.id === cardId) ||
          (connectorId && existing.connectorId.toLowerCase() === connectorId.toLowerCase())
        ) {
          connectorById.set(id, updateConnectorAuthState(existing, connected));
        }
      }
      continue;
    }

    if (ev.type === "schedule_proposal_card") {
      const payload = asRecord(evRec.card) ?? asRecord(evRec.event) ?? evRec;
      ingestSchedulePayload(payload, `schedule_${ev.seq ?? idx + 1}`, turnNum);
      continue;
    }

    if (
      ev.type === "schedule_proposal_resolved" ||
      ev.type === "schedule_accepted" ||
      ev.type === "schedule_dismissed"
    ) {
      const targetId =
        asString(evRec.cardId) ??
        asString(evRec.proposalId) ??
        asString(evRec.id) ??
        scheduleOrder[scheduleOrder.length - 1];
      if (targetId && scheduleById.has(targetId)) {
        const existing = scheduleById.get(targetId)!;
        const nextStatus: ScheduleProposalStatus =
          ev.type === "schedule_accepted"
            ? "accepted"
            : ev.type === "schedule_dismissed"
              ? "dismissed"
              : normalizeScheduleStatus(evRec.status ?? evRec.decision);
        if (nextStatus !== "pending") {
          scheduleById.set(targetId, resolveScheduleProposal(existing, nextStatus));
        }
      }
      continue;
    }

    if (ev.type === "plan_checklist" || ev.type === "plan_update") {
      const payload = asRecord(evRec.plan) ?? asRecord(evRec.card) ?? asRecord(evRec.event) ?? evRec;
      ingestPlanPayload(payload, `plan_turn_${turnNum}`, turnNum);
      continue;
    }

    // `turn_event` inner events (structured tags & tool calls)
    if (ev.type === "turn_event" && ev.event) {
      const inner = ev.event;
      const innerRec = inner as unknown as UnknownRecord;
      const tag = inner._tag ?? "";

      ingestReactionFromRecord(innerRec, turnNum);

      if (tag === "ChoiceCard" || tag === "choice_card") {
        ingestChoicePayload(innerRec, inner.id ?? `choice_${ev.seq ?? idx + 1}`, turnNum);
        continue;
      }

      if (tag === "ConnectorAuthCard" || tag === "connector_auth_card") {
        ingestConnectorPayload(innerRec, inner.id ?? `connector_${ev.seq ?? idx + 1}`, turnNum);
        continue;
      }

      if (tag === "ScheduleProposalCard" || tag === "schedule_proposal_card") {
        ingestSchedulePayload(innerRec, inner.id ?? `schedule_${ev.seq ?? idx + 1}`, turnNum);
        continue;
      }

      if (tag === "PlanChecklist" || tag === "plan_checklist" || tag === "PlanUpdate") {
        ingestPlanPayload(innerRec, `plan_turn_${turnNum}`, turnNum);
        continue;
      }

      if (tag === "UserReaction" || tag === "MessageReaction" || tag === "user_reaction") {
        ingestReactionFromRecord(innerRec, turnNum);
        continue;
      }

      if (tag === "ToolCallStart") {
        const toolName = inner.name;
        const args = parseJsonObject(inner.rawArgs) ?? asRecord(innerRec.args);
        const callId = inner.id ?? `call_${ev.seq ?? idx + 1}`;
        if (!args) continue;

        if (isChoiceToolName(toolName)) {
          ingestChoicePayload(args, callId, turnNum);
        } else if (isConnectorAuthToolName(toolName)) {
          ingestConnectorPayload(args, callId, turnNum);
        } else if (isScheduleProposalToolName(toolName)) {
          ingestSchedulePayload(args, callId, turnNum);
        } else if (isPlanChecklistToolName(toolName)) {
          ingestPlanPayload(args, `plan_turn_${turnNum}`, turnNum);
        } else if (normalizeToolName(toolName) === "react_to_message") {
          ingestReactionFromRecord(args, turnNum);
        }
        continue;
      }

      if (tag === "ToolCallResult") {
        const toolName = inner.name;
        const callId = inner.id ?? `call_${ev.seq ?? idx + 1}`;
        const rawOut = inner.fullOutput ?? inner.content ?? inner.preview;
        const resultObj = parseJsonObject(rawOut) ?? asRecord(innerRec.result);

        if (isChoiceToolName(toolName)) {
          const existing = choiceById.get(callId);
          if (existing) {
            const answer = resultObj
              ? (resultObj.selectedLetter ?? resultObj.letter ?? resultObj.answer)
              : rawOut;
            const letter = resolveSelectedLetterFromAnswer(existing.options, answer);
            if (letter) {
              choiceById.set(callId, selectChoiceCardOption(existing, letter));
            }
          } else if (resultObj) {
            ingestChoicePayload(resultObj, callId, turnNum);
          }
        } else if (isConnectorAuthToolName(toolName)) {
          const existing = connectorById.get(callId);
          if (existing) {
            const connected =
              asBoolean(resultObj?.connected) ??
              (asString(resultObj?.status)?.toLowerCase() === "connected" ? true : undefined);
            const authUrl = asString(resultObj?.authUrl) ?? asString(resultObj?.auth_url);
            connectorById.set(callId, {
              ...existing,
              connected: connected ?? existing.connected,
              authUrl: authUrl ?? existing.authUrl,
            });
          } else if (resultObj) {
            ingestConnectorPayload(resultObj, callId, turnNum);
          }
        } else if (isScheduleProposalToolName(toolName)) {
          const existing = scheduleById.get(callId);
          if (existing && resultObj) {
            const status = normalizeScheduleStatus(resultObj.status ?? resultObj.decision);
            if (status !== "pending") {
              scheduleById.set(callId, resolveScheduleProposal(existing, status));
            }
          } else if (resultObj) {
            ingestSchedulePayload(resultObj, callId, turnNum);
          }
        } else if (isPlanChecklistToolName(toolName) && resultObj) {
          ingestPlanPayload(resultObj, `plan_turn_${turnNum}`, turnNum);
        }
      }
    }
  }

  return {
    choiceCards: choiceOrder.map((id) => choiceById.get(id)!),
    connectorAuthCards: connectorOrder.map((id) => connectorById.get(id)!),
    scheduleProposalCards: scheduleOrder.map((id) => scheduleById.get(id)!),
    planChecklists: planOrder.map((id) => planById.get(id)!),
    userReactions,
  };
}

/**
 * Accepts a `ScheduleProposalCardModel` by creating a persistent recurring trigger on:
 * - Cloud Agent target: `POST /api/v1/cloud-agents/:id/triggers`
 * - Paired Desktop daemon target: `POST /api/cron` (or `/api/session/:id/cron` when scoped to a session)
 */
export async function acceptScheduleProposal(
  target: ScheduleProposalTarget,
  proposal: ScheduleProposalCardModel,
  options?: AcceptScheduleProposalOptions,
): Promise<AcceptScheduleProposalResult> {
  const cronExpression = proposal.cronExpression.trim();
  const summary = proposal.summary.trim();
  if (!cronExpression || !summary) {
    return { ok: false, error: "Schedule summary and cron expression are required." };
  }

  const fetchFn = resolveRuntimeFetch(options?.fetchImpl);
  if (typeof fetchFn !== "function") {
    return { ok: false, error: "Fetch implementation is unavailable." };
  }

  let endpoint: string;
  let authHeader: string;
  let body: Record<string, unknown>;

  if ("kind" in target && target.kind === "cloud") {
    const cloudAgentId = target.cloudAgentId.trim();
    if (!cloudAgentId) {
      return { ok: false, error: "Cloud agent ID is required." };
    }
    const base = normalizeHostBaseUrl(target.apiBaseUrl ?? "https://openagents.com");
    endpoint = `${base}/api/v1/cloud-agents/${encodeURIComponent(cloudAgentId)}/triggers`;
    authHeader = `Bearer ${target.authToken}`;
    body = {
      proposalId: proposal.id,
      summary,
      cronExpression,
      cadenceLabel: proposal.cadenceLabel,
      prompt: proposal.prompt ?? summary,
      ...(proposal.gateCommand ? { gateCommand: proposal.gateCommand } : {}),
    };
  } else {
    const base = normalizeHostBaseUrl(target.activeUrl);
    if (!base) {
      return { ok: false, error: "Daemon host URL is required." };
    }
    const sessionId = target.sessionId?.trim();
    endpoint = sessionId
      ? `${base}/api/session/${encodeURIComponent(sessionId)}/cron`
      : `${base}/api/cron`;
    authHeader = `Bearer ${target.sessionToken}`;
    body = {
      proposalId: proposal.id,
      summary,
      cronExpression,
      cadenceLabel: proposal.cadenceLabel,
      prompt: proposal.prompt ?? summary,
      ...(proposal.gateCommand ? { gateCommand: proposal.gateCommand } : {}),
    };
  }

  const timeoutMs = options?.timeoutMs ?? 10000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Request timed out")), timeoutMs);
    });
    const res = await Promise.race([
      fetchFn(endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: authHeader,
        },
        body: JSON.stringify(body),
      }),
      timeoutPromise,
    ]);
    if (timer !== undefined) clearTimeout(timer);

    let parsed: UnknownRecord | null = null;
    try {
      const text = await res.text();
      parsed = parseJsonObject(text);
    } catch {
      parsed = null;
    }

    if (res.status >= 200 && res.status < 300) {
      const triggerId =
        asString(parsed?.triggerId) ??
        asString(parsed?.id) ??
        asString(asRecord(parsed?.trigger)?.id);
      return {
        ok: true,
        endpoint,
        status: res.status,
        ...(triggerId ? { triggerId } : {}),
      };
    }

    return {
      ok: false,
      endpoint,
      status: res.status,
      error:
        asString(parsed?.message) ??
        asString(parsed?.error) ??
        `Schedule request failed (HTTP ${res.status})`,
    };
  } catch (err) {
    if (timer !== undefined) clearTimeout(timer);
    return {
      ok: false,
      endpoint,
      error: err instanceof Error ? err.message : "Could not create schedule trigger",
    };
  }
}
