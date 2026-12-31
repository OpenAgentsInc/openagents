import {
  type ConnectorsBridge,
  getPlatformBridge,
  type PlatformBridge,
  resolveRuntimeFetch,
} from "@openagentsinc/app-contracts";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { computePkceChallengeS256, generatePkceVerifier } from "./executorAuth.ts";
import { bytesToBase64Url, sha256, utf8Encode } from "./hostSecurity.ts";
import type { CustomMcpServerRecord, ExecutorInventoryApp } from "./executorClient.ts";
import type { PsionicPluginSnapshot } from "./hostClient.ts";

export { generatePkceVerifier };

export const OPENAGENTS_API_BASE_URL = "https://openagents.com/api/v1";
export const DEFAULT_OAUTH_CALLBACK_SCHEME = "openagents";
export const DEFAULT_OAUTH_REDIRECT_URI = "openagents://oauth/callback";
export const PHONE_CONNECTOR_STORAGE_KEY = "openagents.phone_connectors.v1";
export const PHONE_CONNECTOR_PRIVACY_SUBTITLE = "On-demand only · never bulk-uploaded";

export const PHONE_QUERY_LIMITS = {
  calendar: {
    defaultDaysAhead: 7,
    minDaysAhead: 1,
    maxDaysAhead: 30,
    defaultLimit: 10,
    minLimit: 1,
    maxLimit: 25,
  },
  reminders: {
    defaultLimit: 10,
    minLimit: 1,
    maxLimit: 25,
  },
  contacts: {
    minQueryLength: 2,
    maxQueryLength: 80,
    defaultLimit: 5,
    minLimit: 1,
    maxLimit: 10,
  },
} as const;

export type ConnectorCategory =
  | "All"
  | "On this phone"
  | "Developer"
  | "Productivity"
  | "Communication"
  | "Finance & Ops"
  | "Password managers"
  | "Executor & MCP"
  | "Team plugins";

export const CONNECTOR_CATEGORIES: ReadonlyArray<ConnectorCategory> = [
  "All",
  "On this phone",
  "Developer",
  "Productivity",
  "Communication",
  "Finance & Ops",
  "Password managers",
  "Executor & MCP",
  "Team plugins",
];

export type ConnectorKind = "cloud_oauth" | "phone" | "team_plugin" | "executor_app" | "custom_mcp";

export type PhoneConnectorKind = "calendar" | "reminders" | "contacts";

export type PhonePermissionStatus =
  | "granted"
  | "denied"
  | "not_determined"
  | "restricted"
  | "unavailable";

export type OnboardingRole =
  | "engineering"
  | "design"
  | "marketing"
  | "customer_support"
  | "product"
  | "ops_finance"
  | "recruiting"
  | "sales"
  | "productivity";

export interface OAConnectorsNativeBridge extends ConnectorsBridge {}

export interface ConnectorKeyValueStorage {
  getItem(key: string): string | undefined;
  setItem(key: string, value: string): void;
}

export interface CloudConnectorRecord {
  readonly connectorId: string;
  readonly provider: string;
  readonly label: string;
  readonly scopes: ReadonlyArray<string>;
  readonly allowedHosts: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly hasAccessToken: boolean;
  readonly needsAuth: boolean;
  readonly lastHopHandle?: string | undefined;
  readonly keyVersion?: string | undefined;
  readonly updatedAtMs?: number | undefined;
}

export interface ConnectorCatalogItem {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly category: Exclude<ConnectorCategory, "All">;
  readonly kind: ConnectorKind;
  readonly description: string;
  readonly iconName: string;
  readonly accentColor: string;
  readonly badgeGlyph: string;
  readonly verified: boolean;
  readonly featured: boolean;
  readonly connected: boolean;
  readonly needsAuth: boolean;
  readonly reason?: string | undefined;
  readonly tags: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<string>;
  readonly remoteConnectorId?: string | undefined;
  readonly lastHopHandle?: string | undefined;
  readonly updatedAtMs?: number | undefined;
  readonly phoneKind?: PhoneConnectorKind | undefined;
  readonly phoneToggleEnabled?: boolean | undefined;
  readonly phonePermission?: PhonePermissionStatus | undefined;
  readonly privacyNote?: string | undefined;
  readonly pluginId?: string | undefined;
  readonly trustTier?: string | undefined;
  readonly executorAppId?: string | undefined;
  readonly executorGrantKey?: string | undefined;
  readonly executorServerOrigin?: string | undefined;
  readonly mcpUrl?: string | undefined;
  readonly toolCount?: number | undefined;
}

export type PhoneConnectorToggleMap = Record<PhoneConnectorKind, boolean>;

export const DEFAULT_PHONE_CONNECTOR_TOGGLES: PhoneConnectorToggleMap = {
  calendar: false,
  reminders: false,
  contacts: false,
};

export const DEFAULT_CONNECTOR_CATALOG: ReadonlyArray<ConnectorCatalogItem> = [
  // ---- Developer (12) ----
  {
    id: "github",
    provider: "github",
    name: "GitHub",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Inspect repos, triage pull requests, read issues, and watch commits.",
    iconName: "sourcecontrol.github",
    accentColor: "#E2E8F0",
    badgeGlyph: "GH",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["code", "git", "pr", "issues", "repos", "ci", "engineering"],
    scopes: ["repo:read", "pull_requests:read", "issues:write"],
  },
  {
    id: "linear",
    provider: "linear",
    name: "Linear",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Track cycles, triage bugs, and update sprint issues straight from chat.",
    iconName: "sourcecontrol.tracker-linear",
    accentColor: "#818CF8",
    badgeGlyph: "LN",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["issues", "tickets", "sprint", "roadmap", "engineering", "product"],
    scopes: ["read", "issues:create"],
  },
  {
    id: "gitlab",
    provider: "gitlab",
    name: "GitLab",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Review merge requests, monitor pipelines, and manage GitLab issues.",
    iconName: "sourcecontrol.gitlab",
    accentColor: "#FB923C",
    badgeGlyph: "GL",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["git", "ci", "mr", "pipelines", "repos", "devops", "engineering"],
    scopes: ["read_api", "read_repository"],
  },
  {
    id: "jira",
    provider: "jira",
    name: "Jira",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Search epics, update ticket transitions, and summarize sprint blockers.",
    iconName: "sourcecontrol.tracker-jira",
    accentColor: "#38BDF8",
    badgeGlyph: "JR",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["atlassian", "tickets", "issues", "scrum", "kanban", "product"],
    scopes: ["read:jira-work", "write:jira-work"],
  },
  {
    id: "vercel",
    provider: "vercel",
    name: "Vercel",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Inspect preview deployments, read build logs, and monitor edge projects.",
    iconName: "cloud",
    accentColor: "#F8FAFC",
    badgeGlyph: "VC",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["deploy", "hosting", "frontend", "nextjs", "logs", "preview"],
    scopes: ["deployments:read", "projects:read"],
  },
  {
    id: "cloudflare",
    provider: "cloudflare",
    name: "Cloudflare",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Check Workers, DNS records, R2 buckets, and edge firewall events.",
    iconName: "bolt",
    accentColor: "#F59E0B",
    badgeGlyph: "CF",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["workers", "dns", "cdn", "edge", "r2", "infra", "security"],
    scopes: ["workers:read", "dns:read"],
  },
  {
    id: "sentry",
    provider: "sentry",
    name: "Sentry",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Pull stack traces, correlate regressions with commits, and triage crashes.",
    iconName: "exclamationmark.triangle",
    accentColor: "#C084FC",
    badgeGlyph: "SN",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["errors", "crashes", "monitoring", "traces", "alerts", "bugs"],
    scopes: ["project:read", "event:read"],
  },
  {
    id: "datadog",
    provider: "datadog",
    name: "Datadog",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Query APM metrics, inspect active monitors, and summarize incident logs.",
    iconName: "chart.bar",
    accentColor: "#A855F7",
    badgeGlyph: "DD",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["observability", "apm", "metrics", "logs", "monitors", "sre"],
    scopes: ["monitors_read", "logs_read_data"],
  },
  {
    id: "pagerduty",
    provider: "pagerduty",
    name: "PagerDuty",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Check on-call schedules, inspect triggered incidents, and post status notes.",
    iconName: "bell.badge",
    accentColor: "#4ADE80",
    badgeGlyph: "PD",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["oncall", "incidents", "alerts", "escalation", "sre", "ops"],
    scopes: ["incidents:read", "oncalls:read"],
  },
  {
    id: "figma",
    provider: "figma",
    name: "Figma",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Pull design frames, inspect component tokens, and track file comments.",
    iconName: "square.3.layers.3d",
    accentColor: "#FB7185",
    badgeGlyph: "FG",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["design", "ui", "mockups", "components", "frames", "comments"],
    scopes: ["file_content:read", "file_comments:read"],
  },
  {
    id: "supabase",
    provider: "supabase",
    name: "Supabase",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Inspect Postgres schemas, review migrations, and monitor edge functions.",
    iconName: "server.rack",
    accentColor: "#34D399",
    badgeGlyph: "SB",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["postgres", "database", "sql", "backend", "auth", "storage"],
    scopes: ["projects:read", "database:read"],
  },
  {
    id: "neon",
    provider: "neon",
    name: "Neon",
    category: "Developer",
    kind: "cloud_oauth",
    description: "Manage serverless Postgres branches, endpoints, and query telemetry.",
    iconName: "sparkles",
    accentColor: "#22D3EE",
    badgeGlyph: "NE",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["postgres", "serverless", "database", "branches", "sql"],
    scopes: ["projects:read", "branches:read"],
  },

  // ---- Communication (8) ----
  {
    id: "gmail",
    provider: "gmail",
    name: "Gmail",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Summarize waiting threads, search mail, and prepare drafts for approval.",
    iconName: "envelope.badge",
    accentColor: "#F87171",
    badgeGlyph: "GM",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["email", "mail", "inbox", "google", "drafts", "communication"],
    scopes: ["gmail.readonly", "gmail.compose"],
  },
  {
    id: "slack",
    provider: "slack",
    name: "Slack",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Digest busy channels, surface mentions, and draft replies on demand.",
    iconName: "bubble.left.and.bubble.right",
    accentColor: "#C084FC",
    badgeGlyph: "SL",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["chat", "channels", "messages", "team", "mentions", "communication"],
    scopes: ["channels:history", "chat:write"],
  },
  {
    id: "outlook",
    provider: "outlook",
    name: "Outlook",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Triage Microsoft 365 mail, check availability, and stage draft replies.",
    iconName: "envelope",
    accentColor: "#38BDF8",
    badgeGlyph: "OL",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["email", "microsoft", "office365", "inbox", "exchange", "mail"],
    scopes: ["Mail.Read", "Mail.ReadWrite"],
  },
  {
    id: "microsoft_teams",
    provider: "microsoft_teams",
    name: "Microsoft Teams",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Recap channel threads, surface action items, and post approved updates.",
    iconName: "person.2",
    accentColor: "#818CF8",
    badgeGlyph: "MT",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["microsoft", "chat", "meetings", "channels", "team", "enterprise"],
    scopes: ["ChannelMessage.Read.All", "Chat.Read"],
  },
  {
    id: "discord",
    provider: "discord",
    name: "Discord",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Follow community channels, summarize threads, and monitor release feedback.",
    iconName: "bubble.left",
    accentColor: "#818CF8",
    badgeGlyph: "DC",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["community", "chat", "servers", "threads", "messages"],
    scopes: ["guilds", "messages.read"],
  },
  {
    id: "x_twitter",
    provider: "x_twitter",
    name: "X (Twitter)",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Track mentions, search public posts, and draft threads for your review.",
    iconName: "at",
    accentColor: "#E2E8F0",
    badgeGlyph: "X",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["twitter", "social", "posts", "mentions", "marketing"],
    scopes: ["tweet.read", "users.read"],
  },
  {
    id: "whatsapp",
    provider: "whatsapp",
    name: "WhatsApp",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Inspect business inbox conversations and prepare replies for sign-off.",
    iconName: "phone",
    accentColor: "#4ADE80",
    badgeGlyph: "WA",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["messaging", "chat", "business", "support", "mobile"],
    scopes: ["whatsapp_business_messaging"],
  },
  {
    id: "telegram",
    provider: "telegram",
    name: "Telegram",
    category: "Communication",
    kind: "cloud_oauth",
    description: "Receive bot alerts, digest group updates, and send approved broadcasts.",
    iconName: "paperclip",
    accentColor: "#38BDF8",
    badgeGlyph: "TG",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["messaging", "bot", "chat", "channels", "alerts"],
    scopes: ["bot.read", "bot.send"],
  },

  // ---- Productivity (8) ----
  {
    id: "google_calendar",
    provider: "google_calendar",
    name: "Google Calendar",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Check free slots, build daily briefings, and book meetings with A/B/C picks.",
    iconName: "calendar.badge.clock",
    accentColor: "#38BDF8",
    badgeGlyph: "GC",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["calendar", "schedule", "meetings", "google", "events", "briefing"],
    scopes: ["calendar.events"],
  },
  {
    id: "google_drive",
    provider: "google_drive",
    name: "Google Drive",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Search shared folders, inspect recent decks, and retrieve project files.",
    iconName: "folder",
    accentColor: "#4ADE80",
    badgeGlyph: "GD",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["files", "storage", "google", "folders", "drive", "documents"],
    scopes: ["drive.readonly"],
  },
  {
    id: "google_docs_sheets",
    provider: "google_docs_sheets",
    name: "Google Docs & Sheets",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Read specs, extract table ranges, and draft structured report sections.",
    iconName: "doc.text",
    accentColor: "#60A5FA",
    badgeGlyph: "GS",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["docs", "sheets", "spreadsheets", "google", "tables", "writing"],
    scopes: ["documents.readonly", "spreadsheets.readonly"],
  },
  {
    id: "notion",
    provider: "notion",
    name: "Notion",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Search team wikis, read specs, and append clean meeting summaries.",
    iconName: "doc.richtext",
    accentColor: "#F1F5F9",
    badgeGlyph: "NT",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["docs", "wiki", "notes", "knowledge", "specs", "productivity"],
    scopes: ["pages:read", "pages:write"],
  },
  {
    id: "airtable",
    provider: "airtable",
    name: "Airtable",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Query structured bases, inspect records, and keep ops trackers updated.",
    iconName: "square.grid.2x2",
    accentColor: "#F59E0B",
    badgeGlyph: "AT",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["tables", "database", "records", "crm", "ops", "tracking"],
    scopes: ["data.records:read", "schema.bases:read"],
  },
  {
    id: "todoist",
    provider: "todoist",
    name: "Todoist",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Review today's tasks, capture follow-ups, and prioritize action lists.",
    iconName: "checkmark.circle",
    accentColor: "#F87171",
    badgeGlyph: "TD",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["tasks", "todos", "checklist", "planning", "personal"],
    scopes: ["data:read_write"],
  },
  {
    id: "obsidian",
    provider: "obsidian",
    name: "Obsidian",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Search synced markdown vaults, follow backlinks, and append daily notes.",
    iconName: "book",
    accentColor: "#A78BFA",
    badgeGlyph: "OB",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["notes", "markdown", "vault", "knowledge", "pkm", "wiki"],
    scopes: ["vault:read", "vault:append"],
  },
  {
    id: "dropbox",
    provider: "dropbox",
    name: "Dropbox",
    category: "Productivity",
    kind: "cloud_oauth",
    description: "Browse synced folders, inspect shared PDFs, and locate team assets.",
    iconName: "archivebox",
    accentColor: "#60A5FA",
    badgeGlyph: "DB",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["files", "storage", "cloud", "sync", "documents"],
    scopes: ["files.metadata.read", "files.content.read"],
  },

  // ---- Finance & Ops (7) ----
  {
    id: "stripe",
    provider: "stripe",
    name: "Stripe",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Monitor MRR, inspect failed invoices, and summarize payout activity.",
    iconName: "chart.bar",
    accentColor: "#A78BFA",
    badgeGlyph: "ST",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["billing", "payments", "invoices", "revenue", "finance", "ops"],
    scopes: ["read_only"],
  },
  {
    id: "quickbooks",
    provider: "quickbooks",
    name: "QuickBooks",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Inspect P&L summaries, check unpaid bills, and reconcile ledger entries.",
    iconName: "doc.text",
    accentColor: "#4ADE80",
    badgeGlyph: "QB",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["accounting", "bookkeeping", "ledger", "finance", "invoices", "tax"],
    scopes: ["com.intuit.quickbooks.accounting"],
  },
  {
    id: "mercury",
    provider: "mercury",
    name: "Mercury",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Review runway, inspect recent treasury transfers, and flag unusual spend.",
    iconName: "building.2",
    accentColor: "#94A3B8",
    badgeGlyph: "MC",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["banking", "treasury", "cash", "runway", "finance", "startup"],
    scopes: ["accounts:read", "transactions:read"],
  },
  {
    id: "brex",
    provider: "brex",
    name: "Brex",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Audit corporate card spend, check receipt status, and track budgets.",
    iconName: "tag",
    accentColor: "#FB923C",
    badgeGlyph: "BX",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["expenses", "cards", "spend", "budgets", "finance", "ops"],
    scopes: ["expenses:read", "budgets:read"],
  },
  {
    id: "hubspot",
    provider: "hubspot",
    name: "HubSpot",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Summarize deal pipelines, inspect contact history, and log call notes.",
    iconName: "person.2",
    accentColor: "#FB7185",
    badgeGlyph: "HS",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["crm", "sales", "deals", "pipeline", "marketing", "contacts"],
    scopes: ["crm.objects.contacts.read", "crm.objects.deals.read"],
  },
  {
    id: "salesforce",
    provider: "salesforce",
    name: "Salesforce",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Query opportunity stages, review account health, and prep executive briefs.",
    iconName: "cloud",
    accentColor: "#38BDF8",
    badgeGlyph: "SF",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["crm", "enterprise", "sales", "accounts", "opportunities", "gtm"],
    scopes: ["api", "refresh_token"],
  },
  {
    id: "zendesk",
    provider: "zendesk",
    name: "Zendesk",
    category: "Finance & Ops",
    kind: "cloud_oauth",
    description: "Triage escalated support tickets, spot trends, and draft customer replies.",
    iconName: "bubble.left.and.bubble.right",
    accentColor: "#34D399",
    badgeGlyph: "ZD",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["support", "tickets", "cx", "helpdesk", "customers", "ops"],
    scopes: ["tickets:read", "tickets:write"],
  },

  // ---- Password managers (2) ----
  {
    id: "onepassword",
    provider: "onepassword",
    name: "1Password",
    category: "Password managers",
    kind: "cloud_oauth",
    description: "Inject scoped service credentials via vault handles without exposing secrets.",
    iconName: "lock.fill",
    accentColor: "#60A5FA",
    badgeGlyph: "1P",
    verified: true,
    featured: true,
    connected: false,
    needsAuth: false,
    tags: ["passwords", "vault", "secrets", "credentials", "security"],
    scopes: ["vault:item:use"],
  },
  {
    id: "bitwarden",
    provider: "bitwarden",
    name: "Bitwarden",
    category: "Password managers",
    kind: "cloud_oauth",
    description: "Broker scoped vault credentials through last-hop handles with zero raw leaks.",
    iconName: "key",
    accentColor: "#38BDF8",
    badgeGlyph: "BW",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["passwords", "vault", "secrets", "credentials", "security", "open-source"],
    scopes: ["vault:item:use"],
  },

  // ---- On this phone (3 — strictly on-demand, never bulk-uploaded) ----
  {
    id: "phone_calendar",
    provider: "phone_calendar",
    name: "Calendar",
    category: "On this phone",
    kind: "phone",
    phoneKind: "calendar",
    description: "Check upcoming events directly from your phone calendar when asked.",
    privacyNote: PHONE_CONNECTOR_PRIVACY_SUBTITLE,
    iconName: "calendar.badge.clock",
    accentColor: "#22D3EE",
    badgeGlyph: "CL",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    phoneToggleEnabled: false,
    phonePermission: "not_determined",
    tags: ["apple calendar", "android calendar", "iphone", "events", "schedule", "on-device"],
    scopes: ["device.calendar.read_window"],
  },
  {
    id: "phone_reminders",
    provider: "phone_reminders",
    name: "Reminders",
    category: "On this phone",
    kind: "phone",
    phoneKind: "reminders",
    description: "Read open reminders on this phone to organize your day on demand.",
    privacyNote: PHONE_CONNECTOR_PRIVACY_SUBTITLE,
    iconName: "checkmark.circle",
    accentColor: "#4ADE80",
    badgeGlyph: "RM",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    phoneToggleEnabled: false,
    phonePermission: "not_determined",
    tags: ["apple reminders", "tasks", "todos", "iphone", "on-device"],
    scopes: ["device.reminders.read_open"],
  },
  {
    id: "phone_contacts",
    provider: "phone_contacts",
    name: "Contacts",
    category: "On this phone",
    kind: "phone",
    phoneKind: "contacts",
    description: "Look up a specific person when booking or drafting — never bulk-synced.",
    privacyNote: PHONE_CONNECTOR_PRIVACY_SUBTITLE,
    iconName: "person.2",
    accentColor: "#F59E0B",
    badgeGlyph: "CT",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    phoneToggleEnabled: false,
    phonePermission: "not_determined",
    tags: ["address book", "people", "email", "phone", "iphone", "android", "on-device"],
    scopes: ["device.contacts.lookup_by_name"],
  },

  // ---- Team plugins (2) ----
  {
    id: "team_repo_watcher",
    provider: "team_plugin:repo-watcher",
    name: "Repo Watcher",
    category: "Team plugins",
    kind: "team_plugin",
    pluginId: "repo-watcher",
    trustTier: "verified",
    description: "Morning PR, CI, and NEEDS_OWNER rundown skill shared by your workspace.",
    iconName: "cable.connector",
    accentColor: "#22D3EE",
    badgeGlyph: "RW",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["team", "plugin", "skill", "github", "morning", "briefing", "ci"],
    scopes: ["team.skill.run"],
  },
  {
    id: "team_incident_triage",
    provider: "team_plugin:incident-triage",
    name: "Incident Triage",
    category: "Team plugins",
    kind: "team_plugin",
    pluginId: "incident-triage",
    trustTier: "verified",
    description: "Correlates alerts, recent deploys, and on-call runbooks across team tools.",
    iconName: "wrench.and.screwdriver",
    accentColor: "#F59E0B",
    badgeGlyph: "IT",
    verified: true,
    featured: false,
    connected: false,
    needsAuth: false,
    tags: ["team", "plugin", "skill", "ops", "alerts", "runbook", "oncall"],
    scopes: ["team.skill.run"],
  },
];

const ROLE_LABELS: Record<OnboardingRole, string> = {
  engineering: "Engineering",
  design: "Design",
  marketing: "Marketing",
  customer_support: "Customer support",
  product: "Product",
  ops_finance: "Ops & finance",
  recruiting: "Recruiting & people",
  sales: "Sales",
  productivity: "Productivity",
};

const ROLE_RECOMMENDATIONS: Record<OnboardingRole, ReadonlyArray<string>> = {
  engineering: ["github", "linear", "slack", "notion", "google_calendar", "onepassword"],
  design: ["figma", "linear", "slack", "notion", "google_calendar"],
  marketing: ["notion", "slack", "gmail", "google_calendar", "figma"],
  customer_support: ["slack", "gmail", "linear", "notion", "stripe"],
  product: ["linear", "notion", "figma", "slack", "github", "google_calendar"],
  ops_finance: ["stripe", "gmail", "google_calendar", "onepassword", "notion", "slack"],
  recruiting: ["gmail", "google_calendar", "slack", "notion"],
  sales: ["gmail", "google_calendar", "slack", "stripe", "notion"],
  productivity: ["google_calendar", "gmail", "notion", "phone_calendar", "phone_reminders"],
};

const COMPLEMENTARY_REASONS: Readonly<Record<string, { readonly targetId: string; readonly reason: string }>> = {
  github: { targetId: "linear", reason: "Because you use GitHub" },
  linear: { targetId: "github", reason: "Because you use Linear" },
  gmail: { targetId: "google_calendar", reason: "Because you use Gmail" },
  google_calendar: { targetId: "gmail", reason: "Because you use Google Calendar" },
  figma: { targetId: "linear", reason: "Because you use Figma" },
  stripe: { targetId: "slack", reason: "Because you use Stripe" },
};

interface NitroProxyGlobal {
  readonly NitroModulesProxy?: {
    getHybridClass?: ((name: string) => unknown) | undefined;
  };
}

let cachedBridge: OAConnectorsNativeBridge | null | undefined;

function getNativeOABridge(): Pick<PlatformBridge, "getSecureItem" | "setSecureItem"> | null {
  return getPlatformBridge();
}

function getDefaultStorage(): ConnectorKeyValueStorage {
  return {
    getItem(key: string): string | undefined {
      try {
        return getNativeOABridge()?.getSecureItem(key);
      } catch {
        return undefined;
      }
    },
    setItem(key: string, value: string): void {
      try {
        getNativeOABridge()?.setSecureItem(key, value);
      } catch {
        // Ignore storage errors on non-native runtimes (e.g. Node/Vitest).
      }
    },
  };
}

function getNativeConnectorsBridge(): OAConnectorsNativeBridge | null {
  if (cachedBridge !== undefined) return cachedBridge;
  try {
    const proxy = (globalThis as unknown as NitroProxyGlobal).NitroModulesProxy;
    const candidate = proxy?.getHybridClass?.("oaconnectors.OAConnectors") as
      | Partial<OAConnectorsNativeBridge>
      | undefined;
    if (
      candidate &&
      typeof candidate.startOAuthSession === "function" &&
      typeof candidate.getPhoneConnectorPermission === "function" &&
      typeof candidate.requestPhoneConnectorPermission === "function" &&
      typeof candidate.queryPhoneConnectorOnDemand === "function"
    ) {
      cachedBridge = candidate as OAConnectorsNativeBridge;
      return cachedBridge;
    }
  } catch {
    // Ignore when running outside native Nitro runtime (e.g. Node/Vitest).
  }
  cachedBridge = null;
  return null;
}

export function normalizeOnboardingRole(role: string | null | undefined): OnboardingRole {
  const clean = (role ?? "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (clean === "engineering" || clean === "developer" || clean === "software") return "engineering";
  if (clean === "design" || clean === "designer") return "design";
  if (clean === "marketing" || clean === "growth") return "marketing";
  if (clean === "customer_support" || clean === "support" || clean === "cx") return "customer_support";
  if (clean === "product" || clean === "pm" || clean === "product_management") return "product";
  if (clean === "ops_finance" || clean === "finance" || clean === "ops" || clean === "operations") {
    return "ops_finance";
  }
  if (clean === "recruiting" || clean === "recruiting_people" || clean === "people" || clean === "hr") {
    return "recruiting";
  }
  if (clean === "sales" || clean === "revenue" || clean === "gtm") return "sales";
  if (clean === "productivity" || clean === "personal") return "productivity";
  return "engineering";
}

export function getRecommendedConnectorsForRole(
  role: string | null | undefined,
  catalog: ReadonlyArray<ConnectorCatalogItem> = DEFAULT_CONNECTOR_CATALOG,
  connectedIds?: ReadonlySet<string>,
): ReadonlyArray<ConnectorCatalogItem> {
  const normalizedRole = normalizeOnboardingRole(role);
  const roleLabel = ROLE_LABELS[normalizedRole];
  const preferredIds = ROLE_RECOMMENDATIONS[normalizedRole];

  const activeConnected = new Set<string>(connectedIds ?? []);
  for (const item of catalog) {
    if (item.connected) activeConnected.add(item.id);
  }

  const complementaryReasonById = new Map<string, string>();
  for (const connectedId of activeConnected) {
    const comp = COMPLEMENTARY_REASONS[connectedId];
    if (comp && !activeConnected.has(comp.targetId)) {
      complementaryReasonById.set(comp.targetId, comp.reason);
    }
  }

  const byId = new Map(catalog.map((item) => [item.id, item]));
  const result: ConnectorCatalogItem[] = [];
  const seen = new Set<string>();

  for (const id of preferredIds) {
    const item = byId.get(id);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push({
      ...item,
      reason: complementaryReasonById.get(item.id) ?? `Recommended for ${roleLabel}`,
    });
  }

  // Prioritize not-yet-connected recommendations while preserving role ranking.
  result.sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? 1 : -1;
    return preferredIds.indexOf(a.id) - preferredIds.indexOf(b.id);
  });

  return result;
}

export function normalizePhonePermissionStatus(raw: string | null | undefined): PhonePermissionStatus {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "granted" || clean === "authorized" || clean === "fullaccess") return "granted";
  if (clean === "denied") return "denied";
  if (clean === "restricted") return "restricted";
  if (clean === "unavailable") return "unavailable";
  return "not_determined";
}

export function loadPhoneConnectorToggles(
  storage: ConnectorKeyValueStorage = getDefaultStorage(),
): PhoneConnectorToggleMap {
  try {
    const raw = storage.getItem(PHONE_CONNECTOR_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PHONE_CONNECTOR_TOGGLES };
    const parsed = JSON.parse(raw) as Partial<Record<PhoneConnectorKind, unknown>>;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_PHONE_CONNECTOR_TOGGLES };
    return {
      calendar: parsed.calendar === true,
      reminders: parsed.reminders === true,
      contacts: parsed.contacts === true,
    };
  } catch {
    return { ...DEFAULT_PHONE_CONNECTOR_TOGGLES };
  }
}

export function savePhoneConnectorToggles(
  toggles: PhoneConnectorToggleMap,
  storage: ConnectorKeyValueStorage = getDefaultStorage(),
): void {
  const normalized: PhoneConnectorToggleMap = {
    calendar: toggles.calendar === true,
    reminders: toggles.reminders === true,
    contacts: toggles.contacts === true,
  };
  try {
    storage.setItem(PHONE_CONNECTOR_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage errors on unsupported runtimes.
  }
}

export interface FetchCloudConnectorsOptions {
  readonly accessToken?: string | null | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly etag?: string | null | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
}

export interface FetchCloudConnectorsResult {
  readonly ok: boolean;
  readonly notModified: boolean;
  readonly etag: string | null;
  readonly connectors: ReadonlyArray<CloudConnectorRecord>;
  readonly error?: string | undefined;
}

function parseCloudConnectorList(payload: unknown): ReadonlyArray<CloudConnectorRecord> {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.connectors)
      ? root.connectors
      : Array.isArray(root?.data)
        ? root.data
        : [];
  const records: CloudConnectorRecord[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const connectorId = typeof obj.connectorId === "string"
      ? obj.connectorId
      : typeof obj.id === "string"
        ? obj.id
        : "";
    const provider = typeof obj.provider === "string" ? obj.provider.trim().toLowerCase() : "";
    if (!connectorId && !provider) continue;
    records.push({
      connectorId: connectorId || provider,
      provider: provider || connectorId.toLowerCase(),
      label: typeof obj.label === "string" && obj.label.trim().length > 0
        ? obj.label.trim()
        : provider || connectorId,
      scopes: Array.isArray(obj.scopes)
        ? obj.scopes.filter((s): s is string => typeof s === "string")
        : [],
      allowedHosts: Array.isArray(obj.allowedHosts)
        ? obj.allowedHosts.filter((s): s is string => typeof s === "string")
        : [],
      enabled: obj.enabled !== false,
      hasAccessToken: obj.hasAccessToken === true,
      needsAuth: obj.needsAuth === true,
      lastHopHandle: typeof obj.lastHopHandle === "string" ? obj.lastHopHandle : undefined,
      keyVersion: typeof obj.keyVersion === "string" ? obj.keyVersion : undefined,
      updatedAtMs: typeof obj.updatedAtMs === "number" ? obj.updatedAtMs : undefined,
    });
  }
  return records;
}

export async function fetchCloudConnectors(
  options: FetchCloudConnectorsOptions = {},
): Promise<FetchCloudConnectorsResult> {
  const baseUrl = (options.apiBaseUrl ?? OPENAGENTS_API_BASE_URL).replace(/\/+$/, "");
  const fetchFn = resolveRuntimeFetch(options.fetchImpl);
  if (typeof fetchFn !== "function") {
    return { ok: false, notModified: false, etag: options.etag ?? null, connectors: [], error: "fetch_unavailable" };
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (options.accessToken && options.accessToken.trim().length > 0) {
    headers.Authorization = `Bearer ${options.accessToken.trim()}`;
  }
  if (options.etag && options.etag.trim().length > 0) {
    headers["If-None-Match"] = options.etag.trim();
  }

  try {
    const response = await fetchFn(`${baseUrl}/connectors`, {
      method: "GET",
      headers,
    });
    const nextEtag = response.headers.get("etag") ?? options.etag ?? null;
    if (response.status === 304) {
      return { ok: true, notModified: true, etag: nextEtag, connectors: [] };
    }
    if (!response.ok) {
      return {
        ok: false,
        notModified: false,
        etag: nextEtag,
        connectors: [],
        error: `http_${response.status}`,
      };
    }
    const json = (await response.json()) as unknown;
    return {
      ok: true,
      notModified: false,
      etag: nextEtag,
      connectors: parseCloudConnectorList(json),
    };
  } catch (err) {
    return {
      ok: false,
      notModified: false,
      etag: options.etag ?? null,
      connectors: [],
      error: err instanceof Error ? err.message : "network_error",
    };
  }
}

function normalizeProviderKey(provider: string): string {
  const clean = provider.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (clean === "googlecalendar" || clean === "gcal") return "google_calendar";
  if (clean === "gdrive") return "google_drive";
  if (clean === "gdocs" || clean === "gsheets" || clean === "google_docs") return "google_docs_sheets";
  if (clean === "1password" || clean === "1p") return "onepassword";
  if (clean === "teams" || clean === "ms_teams") return "microsoft_teams";
  if (clean === "twitter" || clean === "x") return "x_twitter";
  return clean;
}

export interface HydrateConnectorCatalogInput {
  readonly baseCatalog?: ReadonlyArray<ConnectorCatalogItem> | undefined;
  readonly cloudConnectors?: ReadonlyArray<CloudConnectorRecord> | undefined;
  readonly daemonPlugins?: PsionicPluginSnapshot | null | undefined;
  readonly phoneToggles?: Partial<PhoneConnectorToggleMap> | undefined;
  readonly phonePermissions?: Partial<Record<PhoneConnectorKind, PhonePermissionStatus>> | undefined;
  readonly executorApps?: ReadonlyArray<ExecutorInventoryApp> | undefined;
  readonly customMcpServers?: ReadonlyArray<CustomMcpServerRecord> | undefined;
}

export function hydrateConnectorCatalog(
  input: HydrateConnectorCatalogInput,
): ReadonlyArray<ConnectorCatalogItem> {
  const base = input.baseCatalog ?? DEFAULT_CONNECTOR_CATALOG;
  const cloudByProvider = new Map<string, CloudConnectorRecord>();
  for (const record of input.cloudConnectors ?? []) {
    cloudByProvider.set(normalizeProviderKey(record.provider), record);
  }

  const matchedCloudProviders = new Set<string>();
  const merged: ConnectorCatalogItem[] = base.map((item) => {
    if (item.kind === "phone" && item.phoneKind) {
      const toggleOn = input.phoneToggles?.[item.phoneKind] ?? item.phoneToggleEnabled ?? false;
      const permission = input.phonePermissions?.[item.phoneKind] ?? item.phonePermission ?? "not_determined";
      const connected = toggleOn && permission === "granted";
      return {
        ...item,
        phoneToggleEnabled: toggleOn,
        phonePermission: permission,
        connected,
        needsAuth: toggleOn && permission !== "granted",
        privacyNote: item.privacyNote ?? PHONE_CONNECTOR_PRIVACY_SUBTITLE,
      };
    }

    if (item.kind === "cloud_oauth") {
      const key = normalizeProviderKey(item.provider);
      const remote = cloudByProvider.get(key);
      if (remote) {
        matchedCloudProviders.add(key);
        const connected = remote.enabled && remote.hasAccessToken && !remote.needsAuth;
        return {
          ...item,
          connected,
          needsAuth: remote.needsAuth,
          remoteConnectorId: remote.connectorId,
          lastHopHandle: remote.lastHopHandle,
          updatedAtMs: remote.updatedAtMs,
          scopes: remote.scopes.length > 0 ? remote.scopes : item.scopes,
        };
      }
    }

    return item;
  });

  // Append any additional remote cloud connectors not in the default catalog.
  for (const [providerKey, remote] of cloudByProvider.entries()) {
    if (matchedCloudProviders.has(providerKey)) continue;
    const connected = remote.enabled && remote.hasAccessToken && !remote.needsAuth;
    const glyph = remote.label.slice(0, 2).toUpperCase() || "OA";
    merged.push({
      id: `remote_${remote.connectorId}`,
      provider: providerKey,
      name: remote.label,
      category: "Productivity",
      kind: "cloud_oauth",
      description: `Managed OpenAgents vault connector for ${remote.label}.`,
      iconName: "cable.connector",
      accentColor: "#22D3EE",
      badgeGlyph: glyph,
      verified: true,
      featured: true,
      connected,
      needsAuth: remote.needsAuth,
      remoteConnectorId: remote.connectorId,
      lastHopHandle: remote.lastHopHandle,
      updatedAtMs: remote.updatedAtMs,
      scopes: remote.scopes,
      tags: [providerKey, remote.label.toLowerCase(), "managed", "vault"],
    });
  }

  // Merge local paired daemon plugins into Team plugins when a workstation is connected.
  const existingPluginIds = new Set(
    merged.filter((m) => m.pluginId).map((m) => m.pluginId!.toLowerCase()),
  );
  for (const plugin of input.daemonPlugins?.plugins ?? []) {
    const pid = plugin.pluginId.trim();
    if (!pid) continue;
    if (existingPluginIds.has(pid.toLowerCase())) {
      const idx = merged.findIndex((m) => m.pluginId?.toLowerCase() === pid.toLowerCase());
      if (idx >= 0) {
        merged[idx] = {
          ...merged[idx]!,
          connected: plugin.enabled,
          trustTier: plugin.trustTier,
        };
      }
      continue;
    }
    const label = plugin.title?.trim() || plugin.name?.trim() || pid;
    merged.push({
      id: `daemon_plugin_${pid}`,
      provider: `daemon_plugin:${pid}`,
      name: label,
      category: "Team plugins",
      kind: "team_plugin",
      pluginId: pid,
      trustTier: plugin.trustTier,
      description:
        plugin.description?.trim() || `Paired workstation plugin (${plugin.category || "installed"}).`,
      iconName: "cable.connector",
      accentColor: "#38BDF8",
      badgeGlyph: label.slice(0, 2).toUpperCase() || "PL",
      verified: plugin.trustTier === "verified" || plugin.trustTier === "core",
      featured: false,
      connected: plugin.enabled,
      needsAuth: false,
      scopes: ["daemon.plugin"],
      tags: [pid.toLowerCase(), label.toLowerCase(), plugin.category.toLowerCase(), "daemon", "plugin", "team"],
    });
  }

  // Merge connected Executor org apps into Executor & MCP category (lazy /ui — zero N+1 fan-out).
  for (const app of input.executorApps ?? []) {
    merged.push({
      id: `executor_app_${app.orgId}_${app.id}`,
      provider: `executor:${app.slug}`,
      name: app.name,
      category: "Executor & MCP",
      kind: "executor_app",
      description: app.description,
      iconName: app.iconName,
      accentColor: "#22D3EE",
      badgeGlyph: app.name.slice(0, 2).toUpperCase() || "EX",
      verified: true,
      featured: false,
      connected: app.connected,
      needsAuth: false,
      scopes: ["executor.app.run"],
      tags: [app.slug.toLowerCase(), app.name.toLowerCase(), "executor", "mcp", app.orgId.toLowerCase()],
      executorAppId: app.id,
      executorGrantKey: app.grantKey,
      executorServerOrigin: app.serverOrigin,
      toolCount: app.toolCount,
    });
  }

  // Merge saved Custom Remote MCP servers into Executor & MCP category.
  for (const server of input.customMcpServers ?? []) {
    merged.push({
      id: `custom_mcp_${server.id}`,
      provider: `mcp:${server.origin}`,
      name: server.name,
      category: "Executor & MCP",
      kind: "custom_mcp",
      description:
        server.description ||
        `${server.origin} · ${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`,
      iconName: "globe",
      accentColor: "#38BDF8",
      badgeGlyph: "MC",
      verified: false,
      featured: false,
      connected: true,
      needsAuth: server.requiresAuth,
      scopes: ["mcp.remote"],
      tags: ["mcp", "remote", "executor", server.name.toLowerCase(), server.origin.toLowerCase()],
      mcpUrl: server.url,
      toolCount: server.tools.length,
    });
  }

  return merged;
}

export interface ConnectorFilterOptions {
  readonly category?: ConnectorCategory | undefined;
  readonly connectedOnly?: boolean | undefined;
  readonly query?: string | undefined;
}

export function filterConnectors(
  catalog: ReadonlyArray<ConnectorCatalogItem>,
  options: ConnectorFilterOptions = {},
): ReadonlyArray<ConnectorCatalogItem> {
  const category = options.category ?? "All";
  const connectedOnly = options.connectedOnly === true;
  const query = (options.query ?? "").trim().toLowerCase();
  const terms = query.length > 0 ? query.split(/\s+/).filter(Boolean) : [];

  return catalog.filter((item) => {
    if (category !== "All" && item.category !== category) return false;
    if (connectedOnly && !item.connected) return false;
    if (terms.length === 0) return true;

    const haystack = [
      item.name,
      item.category,
      item.description,
      item.provider,
      item.reason ?? "",
      item.privacyNote ?? "",
      ...item.tags,
    ]
      .join(" ")
      .toLowerCase();

    return terms.every((term) => haystack.includes(term));
  });
}

export function countConnectedConnectors(catalog: ReadonlyArray<ConnectorCatalogItem>): number {
  let count = 0;
  for (const item of catalog) {
    if (item.connected) count += 1;
  }
  return count;
}

export interface ParsedOAuthCallback {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly code?: string | undefined;
  readonly state?: string | undefined;
  readonly connectorId?: string | undefined;
  readonly status?: string | undefined;
  readonly error?: string | undefined;
  readonly errorDescription?: string | undefined;
}

export function parseOAuthCallbackUrl(
  callbackUrl: string,
  expectedState?: string,
  expectedScheme: string = DEFAULT_OAUTH_CALLBACK_SCHEME,
): ParsedOAuthCallback {
  const trimmed = callbackUrl.trim();
  if (!trimmed) {
    return { ok: false, cancelled: true, error: "cancelled" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, cancelled: false, error: "invalid_callback_url" };
  }

  const normalizedScheme = expectedScheme.trim().toLowerCase().replace(/:$/, "");
  const actualScheme = parsed.protocol.toLowerCase().replace(/:$/, "");
  if (actualScheme !== normalizedScheme) {
    return { ok: false, cancelled: false, error: "unexpected_callback_scheme" };
  }

  const params = parsed.searchParams;
  // Security invariant: raw OAuth access/refresh tokens must never be accepted in mobile client redirects.
  if (
    params.has("access_token") ||
    params.has("refresh_token") ||
    parsed.hash.toLowerCase().includes("access_token=")
  ) {
    return { ok: false, cancelled: false, error: "raw_token_forbidden_in_client_callback" };
  }

  const error = params.get("error")?.trim();
  if (error) {
    return {
      ok: false,
      cancelled: error === "access_denied",
      error,
      errorDescription: params.get("error_description")?.trim() || undefined,
    };
  }

  const state = params.get("state")?.trim() || undefined;
  if (expectedState && state !== expectedState) {
    return { ok: false, cancelled: false, error: "state_mismatch", state };
  }

  const code = params.get("code")?.trim() || undefined;
  const connectorId = params.get("connector_id")?.trim() || params.get("connectorId")?.trim() || undefined;
  const status = params.get("status")?.trim() || undefined;

  if (!code && status !== "connected" && !connectorId) {
    return { ok: false, cancelled: false, error: "missing_authorization_code", state };
  }

  return {
    ok: true,
    cancelled: false,
    code,
    state,
    connectorId,
    status: status ?? "authorized",
  };
}

export const DEFAULT_PKCE_STATE_TTL_MS = 10 * 60 * 1000;
export const MAX_PENDING_PKCE_STATES = 64;

/**
 * Encodes bytes as unpadded RFC 4648 §5 base64url (no `+`, `/`, or `=`).
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  return bytesToBase64Url(bytes);
}

/**
 * Derives the RFC 7636 `S256` code challenge (`BASE64URL(SHA256(ASCII(verifier)))`).
 * Uses Web Crypto `crypto.subtle.digest("SHA-256", ...)` when available and
 * falls back to the pure-TS RFC 6234 SHA-256 implementation when `crypto.subtle`
 * is absent (e.g. Hermes on iOS/Android).
 */
export async function derivePkceChallengeS256(verifier: string): Promise<string> {
  const encoded = utf8Encode(verifier);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === "function") {
    try {
      const buffer = new ArrayBuffer(encoded.byteLength);
      new Uint8Array(buffer).set(encoded);
      const digestBuffer = await subtle.digest("SHA-256", buffer);
      return encodeBase64Url(new Uint8Array(digestBuffer));
    } catch {
      // Fall through to pure-TS RFC 6234 SHA-256 fallback.
    }
  }
  return encodeBase64Url(sha256(encoded));
}

export interface PendingPkceEntry {
  readonly state: string;
  readonly codeVerifier: string;
  readonly provider: string;
  readonly redirectUri: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export interface PendingPkceConsumeResult {
  readonly ok: boolean;
  readonly codeVerifier?: string | undefined;
  readonly provider?: string | undefined;
  readonly redirectUri?: string | undefined;
  readonly error?: "state_missing" | "state_unknown" | "state_expired" | undefined;
}

/**
 * Ephemeral in-memory store binding RFC 7636 `code_verifier` secrets to OAuth `state`
 * tokens with strict TTL expiry and single-use consumption. Never persisted to disk,
 * logs, or transcripts.
 */
export class PendingPkceStore {
  private readonly entries = new Map<string, PendingPkceEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(
    options: {
      readonly ttlMs?: number | undefined;
      readonly maxEntries?: number | undefined;
      readonly now?: (() => number) | undefined;
    } = {},
  ) {
    this.ttlMs = Math.max(1, Math.round(options.ttlMs ?? DEFAULT_PKCE_STATE_TTL_MS));
    this.maxEntries = Math.max(1, Math.round(options.maxEntries ?? MAX_PENDING_PKCE_STATES));
    this.now = options.now ?? (() => Date.now());
  }

  register(params: {
    readonly state: string;
    readonly codeVerifier: string;
    readonly provider: string;
    readonly redirectUri: string;
    readonly ttlMs?: number | undefined;
  }): void {
    const cleanState = params.state.trim();
    const cleanVerifier = params.codeVerifier.trim();
    if (!cleanState || !cleanVerifier) return;

    this.prune();
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    const createdAtMs = this.now();
    const entryTtlMs = Math.max(1, Math.round(params.ttlMs ?? this.ttlMs));
    this.entries.set(cleanState, {
      state: cleanState,
      codeVerifier: cleanVerifier,
      provider: normalizeProviderKey(params.provider),
      redirectUri: params.redirectUri,
      createdAtMs,
      expiresAtMs: createdAtMs + entryTtlMs,
    });
  }

  consume(state: string | null | undefined): PendingPkceConsumeResult {
    const cleanState = (state ?? "").trim();
    if (!cleanState) {
      return { ok: false, error: "state_missing" };
    }
    const entry = this.entries.get(cleanState);
    if (!entry) {
      return { ok: false, error: "state_unknown" };
    }
    // Single-use: always delete immediately on consumption attempt.
    this.entries.delete(cleanState);
    if (this.now() >= entry.expiresAtMs) {
      return { ok: false, error: "state_expired" };
    }
    return {
      ok: true,
      codeVerifier: entry.codeVerifier,
      provider: entry.provider,
      redirectUri: entry.redirectUri,
    };
  }

  delete(state: string): boolean {
    return this.entries.delete(state.trim());
  }

  prune(): number {
    const current = this.now();
    for (const [key, entry] of this.entries.entries()) {
      if (current >= entry.expiresAtMs) {
        this.entries.delete(key);
      }
    }
    return this.entries.size;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

export const defaultPendingPkceStore = new PendingPkceStore();

export function makeConnectorRefreshKey(hostId: string, connectorId: string): string {
  return `${hostId.trim()}::${connectorId.trim()}`;
}

export class ConnectorRefreshError extends Data.TaggedError("ConnectorRefreshError")<{
  readonly key: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

interface InFlightSlot {
  readonly semaphore: Semaphore.Semaphore;
  readonly deferred: Deferred.Deferred<unknown, unknown>;
}

/**
 * Per-key single-flight Effect `4.2.0` coalescer backed by a 1-permit `Semaphore`
 * and `Deferred`. Concurrent refresh calls for the same `(hostId, connectorId)` share
 * ONE in-flight execution instead of racing and invalidating rotating refresh tokens.
 * Once the leader completes, the key is released so future calls (including retries
 * after failure) execute cleanly.
 */
export class SingleFlightKeyedLock {
  private readonly inflight = new Map<string, InFlightSlot>();

  runEffect<A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      const existing = this.inflight.get(key);
      if (existing) {
        return Deferred.await(existing.deferred as Deferred.Deferred<A, E>);
      }

      const slot: InFlightSlot = {
        semaphore: Semaphore.makeUnsafe(1),
        deferred: Deferred.makeUnsafe<unknown, unknown>(),
      };
      this.inflight.set(key, slot);

      return slot.semaphore.withPermits(1)(
        Effect.exit(effect).pipe(
          Effect.tap((exit) => Deferred.done(slot.deferred, exit)),
          Effect.ensuring(
            Effect.sync(() => {
              if (this.inflight.get(key) === slot) {
                this.inflight.delete(key);
              }
            }),
          ),
          Effect.flatMap((exit) => exit),
        ),
      );
    });
  }

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return Effect.runPromise(
      this.runEffect(
        key,
        Effect.tryPromise({
          try: () => fn(),
          catch: (err) =>
            new ConnectorRefreshError({
              key,
              message: err instanceof Error ? err.message : String(err),
              cause: err,
            }),
        }),
      ),
    ).catch((err: unknown) => {
      if (err instanceof ConnectorRefreshError && err.cause !== undefined) {
        return Promise.reject(err.cause);
      }
      return Promise.reject(err);
    });
  }

  hasInFlight(key: string): boolean {
    return this.inflight.has(key);
  }

  get inFlightCount(): number {
    return this.inflight.size;
  }

  clear(): void {
    this.inflight.clear();
  }
}

export const connectorRefreshLock = new SingleFlightKeyedLock();

export function generateOAuthState(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildConnectorAuthorizeUrl(
  connector: Pick<ConnectorCatalogItem, "provider" | "scopes">,
  options: {
    readonly apiBaseUrl?: string | undefined;
    readonly state: string;
    readonly redirectUri?: string | undefined;
    readonly codeVerifier?: string | undefined;
    readonly codeChallenge?: string | undefined;
  },
): string {
  const baseUrl = (options.apiBaseUrl ?? OPENAGENTS_API_BASE_URL).replace(/\/+$/, "");
  const url = new URL(`${baseUrl}/connectors/oauth/start`);
  const codeChallenge =
    options.codeChallenge ??
    computePkceChallengeS256(options.codeVerifier ?? options.state);
  url.searchParams.set("provider", normalizeProviderKey(connector.provider));
  url.searchParams.set("redirect_uri", options.redirectUri ?? DEFAULT_OAUTH_REDIRECT_URI);
  url.searchParams.set("state", options.state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (connector.scopes.length > 0) {
    url.searchParams.set("scope", connector.scopes.join(" "));
  }
  return url.toString();
}

export interface AuthorizeConnectorOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly callbackScheme?: string | undefined;
  readonly redirectUri?: string | undefined;
  readonly state?: string | undefined;
  readonly codeVerifier?: string | undefined;
  readonly pkceStore?: PendingPkceStore | undefined;
  readonly pkceTtlMs?: number | undefined;
  readonly bridge?: OAConnectorsNativeBridge | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
}

export interface AuthorizeConnectorResult {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly connectorId?: string | undefined;
  readonly lastHopHandle?: string | undefined;
  readonly error?: string | undefined;
}

/**
 * Authorizes a cloud connector through native ASWebAuthenticationSession / Chrome Custom Tabs.
 * Only the single-use authorization code is returned to the client and immediately handed off
 * to OpenAgents' vault endpoint so raw OAuth tokens stay strictly server-side (`ProviderVaultCrypto`
 * + `LastHopCredentialProxy`, zero secrets ever exposed to models or mobile storage).
 */
export async function authorizeConnector(
  connector: ConnectorCatalogItem,
  accessToken: string | null | undefined,
  options: AuthorizeConnectorOptions = {},
): Promise<AuthorizeConnectorResult> {
  if (connector.kind === "phone" && connector.phoneKind) {
    const permission = await requestPhoneConnectorPermission(connector.phoneKind, options.bridge);
    return {
      ok: permission === "granted",
      cancelled: permission === "denied",
      connectorId: connector.id,
      error: permission === "granted" ? undefined : `permission_${permission}`,
    };
  }

  const bridge = options.bridge ?? getNativeConnectorsBridge();
  if (!bridge) {
    return { ok: false, cancelled: false, error: "native_connectors_module_unavailable" };
  }

  const state = options.state ?? generateOAuthState();
  const codeVerifier = options.codeVerifier ?? generatePkceVerifier();
  const codeChallenge = await derivePkceChallengeS256(codeVerifier);
  const callbackScheme = options.callbackScheme ?? DEFAULT_OAUTH_CALLBACK_SCHEME;
  const redirectUri = options.redirectUri ?? `${callbackScheme}://oauth/callback`;
  const pkceStore = options.pkceStore ?? defaultPendingPkceStore;

  pkceStore.register({
    state,
    codeVerifier,
    provider: connector.provider,
    redirectUri,
    ttlMs: options.pkceTtlMs,
  });

  const authorizeUrl = buildConnectorAuthorizeUrl(connector, {
    apiBaseUrl: options.apiBaseUrl,
    state,
    redirectUri,
    codeChallenge,
  });

  let callbackUrl: string;
  try {
    callbackUrl = await bridge.startOAuthSession(authorizeUrl, callbackScheme);
  } catch (err) {
    pkceStore.delete(state);
    return {
      ok: false,
      cancelled: false,
      error: err instanceof Error ? err.message : "oauth_session_failed",
    };
  }

  const parsed = parseOAuthCallbackUrl(callbackUrl, state, callbackScheme);
  if (!parsed.ok) {
    pkceStore.delete(state);
    return {
      ok: false,
      cancelled: parsed.cancelled,
      error: parsed.error ?? "oauth_failed",
    };
  }

  const consumedPkce = pkceStore.consume(parsed.state ?? state);
  if (!consumedPkce.ok || !consumedPkce.codeVerifier) {
    return {
      ok: false,
      cancelled: false,
      error: `pkce_${consumedPkce.error ?? "state_unknown"}`,
    };
  }

  // If the OpenAgents server already completed the vault write during the redirect callback,
  // no extra client round-trip is needed.
  if (!parsed.code && parsed.connectorId) {
    return {
      ok: true,
      cancelled: false,
      connectorId: parsed.connectorId,
    };
  }

  // Exchange the one-time authorization code directly on OpenAgents' vault so tokens never touch the device.
  const fetchFn = resolveRuntimeFetch(options.fetchImpl);
  if (typeof fetchFn !== "function") {
    return { ok: false, cancelled: false, error: "fetch_unavailable" };
  }

  const baseUrl = (options.apiBaseUrl ?? OPENAGENTS_API_BASE_URL).replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (accessToken && accessToken.trim().length > 0) {
    headers.Authorization = `Bearer ${accessToken.trim()}`;
  }

  try {
    const response = await fetchFn(`${baseUrl}/connectors`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        provider: normalizeProviderKey(connector.provider),
        label: connector.name,
        scopes: connector.scopes,
        oauthCode: parsed.code,
        oauthState: parsed.state,
        codeVerifier: consumedPkce.codeVerifier,
        redirectUri,
      }),
    });
    if (!response.ok) {
      return { ok: false, cancelled: false, error: `vault_exchange_http_${response.status}` };
    }
    const data = (await response.json()) as Record<string, unknown>;
    const meta = (data.connector && typeof data.connector === "object"
      ? data.connector
      : data) as Record<string, unknown>;
    return {
      ok: true,
      cancelled: false,
      connectorId:
        typeof meta.connectorId === "string"
          ? meta.connectorId
          : parsed.connectorId ?? connector.id,
      lastHopHandle: typeof meta.lastHopHandle === "string" ? meta.lastHopHandle : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      cancelled: false,
      error: err instanceof Error ? err.message : "vault_exchange_network_error",
    };
  }
}

export interface RefreshCloudConnectorOptions {
  readonly hostId?: string | undefined;
  readonly accessToken?: string | null | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly refreshLock?: SingleFlightKeyedLock | undefined;
}

export interface RefreshCloudConnectorResult {
  readonly ok: boolean;
  readonly connectorId: string;
  readonly refreshed: boolean;
  readonly needsAuth: boolean;
  readonly lastHopHandle?: string | undefined;
  readonly updatedAtMs?: number | undefined;
  readonly error?: string | undefined;
}

/**
 * Effect `4.2.0` server-side OAuth token refresh for a cloud connector, coalesced per
 * `(hostId, connectorId)` via `SingleFlightKeyedLock` (`Semaphore(1)` + `Deferred`).
 */
export function refreshCloudConnectorTokenEffect(
  connectorId: string,
  options: RefreshCloudConnectorOptions = {},
): Effect.Effect<RefreshCloudConnectorResult> {
  const cleanConnectorId = connectorId.trim();
  const baseUrl = (options.apiBaseUrl ?? OPENAGENTS_API_BASE_URL).replace(/\/+$/, "");
  const hostKey = (options.hostId ?? baseUrl).trim() || baseUrl;
  const lock = options.refreshLock ?? connectorRefreshLock;
  const lockKey = makeConnectorRefreshKey(hostKey, cleanConnectorId);

  return lock.runEffect(
    lockKey,
    Effect.gen(function* () {
      if (!cleanConnectorId) {
        return {
          ok: false,
          connectorId: cleanConnectorId,
          refreshed: false,
          needsAuth: true,
          error: "missing_connector_id",
        };
      }

      const fetchFn = resolveRuntimeFetch(options.fetchImpl);
      if (typeof fetchFn !== "function") {
        return {
          ok: false,
          connectorId: cleanConnectorId,
          refreshed: false,
          needsAuth: false,
          error: "fetch_unavailable",
        };
      }

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (options.accessToken && options.accessToken.trim().length > 0) {
        headers.Authorization = `Bearer ${options.accessToken.trim()}`;
      }

      return yield* Effect.tryPromise({
        try: async (): Promise<RefreshCloudConnectorResult> => {
          const response = await fetchFn(
            `${baseUrl}/connectors/${encodeURIComponent(cleanConnectorId)}/refresh`,
            {
              method: "POST",
              headers,
            },
          );
          if (!response.ok) {
            return {
              ok: false,
              connectorId: cleanConnectorId,
              refreshed: false,
              needsAuth: response.status === 401 || response.status === 403,
              error: `http_${response.status}`,
            };
          }
          const data = (await response.json()) as Record<string, unknown>;
          const meta = (
            data.connector && typeof data.connector === "object" ? data.connector : data
          ) as Record<string, unknown>;
          return {
            ok: true,
            connectorId:
              typeof meta.connectorId === "string" ? meta.connectorId : cleanConnectorId,
            refreshed: meta.refreshed !== false,
            needsAuth: meta.needsAuth === true,
            lastHopHandle:
              typeof meta.lastHopHandle === "string" ? meta.lastHopHandle : undefined,
            updatedAtMs: typeof meta.updatedAtMs === "number" ? meta.updatedAtMs : undefined,
          };
        },
        catch: (err) =>
          new ConnectorRefreshError({
            key: lockKey,
            message: err instanceof Error ? err.message : "network_error",
            cause: err,
          }),
      }).pipe(
        Effect.catch((err) =>
          Effect.succeed<RefreshCloudConnectorResult>({
            ok: false,
            connectorId: cleanConnectorId,
            refreshed: false,
            needsAuth: false,
            error: err.message,
          }),
        ),
      );
    }),
  );
}

/**
 * Triggers a server-side OAuth token refresh for a cloud connector, coalesced per
 * `(hostId, connectorId)` via `SingleFlightKeyedLock` so concurrent callers share
 * a single in-flight refresh and never race rotating refresh tokens.
 */
export function refreshCloudConnectorToken(
  connectorId: string,
  options: RefreshCloudConnectorOptions = {},
): Promise<RefreshCloudConnectorResult> {
  return Effect.runPromise(refreshCloudConnectorTokenEffect(connectorId, options));
}

export async function disconnectConnector(
  connector: ConnectorCatalogItem,
  accessToken: string | null | undefined,
  options: {
    readonly apiBaseUrl?: string | undefined;
    readonly fetchImpl?: typeof globalThis.fetch | undefined;
    readonly storage?: ConnectorKeyValueStorage | undefined;
  } = {},
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (connector.kind === "phone" && connector.phoneKind) {
    const toggles = loadPhoneConnectorToggles(options.storage);
    savePhoneConnectorToggles({ ...toggles, [connector.phoneKind]: false }, options.storage);
    return { ok: true };
  }

  const targetId = connector.remoteConnectorId ?? connector.id;
  const fetchFn = resolveRuntimeFetch(options.fetchImpl);
  if (typeof fetchFn !== "function") {
    return { ok: false, error: "fetch_unavailable" };
  }
  const baseUrl = (options.apiBaseUrl ?? OPENAGENTS_API_BASE_URL).replace(/\/+$/, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (accessToken && accessToken.trim().length > 0) {
    headers.Authorization = `Bearer ${accessToken.trim()}`;
  }
  try {
    const res = await fetchFn(`${baseUrl}/connectors/${encodeURIComponent(targetId)}`, {
      method: "DELETE",
      headers,
    });
    if (!res.ok && res.status !== 404) {
      return { ok: false, error: `http_${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "network_error" };
  }
}

export interface PhoneConnectorQueryInput {
  readonly daysAhead?: number | undefined;
  readonly limit?: number | undefined;
  readonly query?: string | undefined;
  readonly includeCompleted?: boolean | undefined;
}

export interface NormalizedPhoneConnectorQuery {
  readonly ok: true;
  readonly kind: PhoneConnectorKind;
  readonly daysAhead?: number | undefined;
  readonly limit: number;
  readonly query?: string | undefined;
  readonly includeCompleted?: boolean | undefined;
}

export interface RejectedPhoneConnectorQuery {
  readonly ok: false;
  readonly kind: PhoneConnectorKind;
  readonly error: string;
}

function clampBoundedInt(
  value: number | undefined,
  defaultValue: number,
  minValue: number,
  maxValue: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return defaultValue;
  const rounded = Math.round(value);
  return Math.max(minValue, Math.min(maxValue, rounded));
}

/**
 * Enforces strict on-demand privacy bounds on every phone connector query before crossing
 * into native OS stores:
 * - `calendar`: window clamped to 1..30 days ahead (default 7), 1..25 items (default 10).
 * - `reminders`: 1..25 items (default 10), incomplete-only by default.
 * - `contacts`: MUST supply a specific search query (>= 2 chars), capped at 1..10 items (default 5).
 */
export function normalizePhoneConnectorQuery(
  kind: PhoneConnectorKind,
  input: PhoneConnectorQueryInput = {},
): NormalizedPhoneConnectorQuery | RejectedPhoneConnectorQuery {
  const trimmedQuery = (input.query ?? "").trim();

  if (kind === "calendar") {
    const cfg = PHONE_QUERY_LIMITS.calendar;
    return {
      ok: true,
      kind,
      daysAhead: clampBoundedInt(input.daysAhead, cfg.defaultDaysAhead, cfg.minDaysAhead, cfg.maxDaysAhead),
      limit: clampBoundedInt(input.limit, cfg.defaultLimit, cfg.minLimit, cfg.maxLimit),
      ...(trimmedQuery.length > 0 ? { query: trimmedQuery.slice(0, 80) } : {}),
    };
  }

  if (kind === "reminders") {
    const cfg = PHONE_QUERY_LIMITS.reminders;
    return {
      ok: true,
      kind,
      limit: clampBoundedInt(input.limit, cfg.defaultLimit, cfg.minLimit, cfg.maxLimit),
      includeCompleted: input.includeCompleted === true,
      ...(trimmedQuery.length > 0 ? { query: trimmedQuery.slice(0, 80) } : {}),
    };
  }

  // Contacts: strictly forbid bulk address-book reads.
  const cfg = PHONE_QUERY_LIMITS.contacts;
  if (trimmedQuery.length < cfg.minQueryLength) {
    return {
      ok: false,
      kind: "contacts",
      error: "contacts_query_requires_min_2_chars",
    };
  }
  return {
    ok: true,
    kind: "contacts",
    query: trimmedQuery.slice(0, cfg.maxQueryLength),
    limit: clampBoundedInt(input.limit, cfg.defaultLimit, cfg.minLimit, cfg.maxLimit),
  };
}

export async function getPhoneConnectorPermission(
  kind: PhoneConnectorKind,
  bridge: OAConnectorsNativeBridge | null = getNativeConnectorsBridge(),
): Promise<PhonePermissionStatus> {
  if (!bridge) return "unavailable";
  try {
    const raw = await bridge.getPhoneConnectorPermission(kind);
    return normalizePhonePermissionStatus(raw);
  } catch {
    return "unavailable";
  }
}

export async function requestPhoneConnectorPermission(
  kind: PhoneConnectorKind,
  bridge: OAConnectorsNativeBridge | null = getNativeConnectorsBridge(),
): Promise<PhonePermissionStatus> {
  if (!bridge) return "unavailable";
  try {
    const raw = await bridge.requestPhoneConnectorPermission(kind);
    return normalizePhonePermissionStatus(raw);
  } catch {
    return "unavailable";
  }
}

export async function togglePhoneConnector(
  kind: PhoneConnectorKind,
  nextEnabled: boolean,
  options: {
    readonly bridge?: OAConnectorsNativeBridge | null | undefined;
    readonly storage?: ConnectorKeyValueStorage | undefined;
  } = {},
): Promise<{
  readonly enabled: boolean;
  readonly permission: PhonePermissionStatus;
  readonly toggles: PhoneConnectorToggleMap;
}> {
  const currentToggles = loadPhoneConnectorToggles(options.storage);
  if (!nextEnabled) {
    const permission = await getPhoneConnectorPermission(kind, options.bridge);
    const updated: PhoneConnectorToggleMap = { ...currentToggles, [kind]: false };
    savePhoneConnectorToggles(updated, options.storage);
    return { enabled: false, permission, toggles: updated };
  }

  let permission = await getPhoneConnectorPermission(kind, options.bridge);
  if (permission === "not_determined") {
    permission = await requestPhoneConnectorPermission(kind, options.bridge);
  }
  const granted = permission === "granted";
  const updated: PhoneConnectorToggleMap = { ...currentToggles, [kind]: granted };
  savePhoneConnectorToggles(updated, options.storage);
  return { enabled: granted, permission, toggles: updated };
}

export interface OnDemandPhoneQueryResult {
  readonly ok: boolean;
  readonly kind: PhoneConnectorKind;
  readonly items: ReadonlyArray<Record<string, unknown>>;
  readonly count: number;
  readonly truncated: boolean;
  readonly error?: string | undefined;
}

export async function queryPhoneConnectorOnDemand(
  kind: PhoneConnectorKind,
  input: PhoneConnectorQueryInput = {},
  bridge: OAConnectorsNativeBridge | null = getNativeConnectorsBridge(),
): Promise<OnDemandPhoneQueryResult> {
  const bounded = normalizePhoneConnectorQuery(kind, input);
  if (!bounded.ok) {
    return { ok: false, kind, items: [], count: 0, truncated: false, error: bounded.error };
  }
  if (!bridge) {
    return {
      ok: false,
      kind,
      items: [],
      count: 0,
      truncated: false,
      error: "native_connectors_module_unavailable",
    };
  }

  try {
    const payload: Record<string, unknown> = { limit: bounded.limit };
    if (bounded.daysAhead !== undefined) payload.daysAhead = bounded.daysAhead;
    if (bounded.query !== undefined) payload.query = bounded.query;
    if (bounded.includeCompleted !== undefined) payload.includeCompleted = bounded.includeCompleted;

    const raw = await bridge.queryPhoneConnectorOnDemand(kind, JSON.stringify(payload));
    const parsed = JSON.parse(raw) as Partial<OnDemandPhoneQueryResult>;
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const clampedItems = rawItems.slice(0, bounded.limit) as ReadonlyArray<Record<string, unknown>>;
    return {
      ok: parsed.ok === true,
      kind,
      items: clampedItems,
      count: clampedItems.length,
      truncated: parsed.truncated === true || rawItems.length > bounded.limit,
      error: typeof parsed.error === "string" ? parsed.error : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      kind,
      items: [],
      count: 0,
      truncated: false,
      error: err instanceof Error ? err.message : "query_failed",
    };
  }
}
