import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  CHAT_CONTROL_TOOL_NAMES,
  ChatActionCardPayload,
  ChatSettingChange,
  DEFAULT_CHAT_SETTINGS,
  extractChatControlCards,
  formatActionCardBlock,
  formatSettingConfirmBlock,
  formatSettingsSummaryMarkdown,
  parseSettingsSlashCommand,
  redactChatControlSecrets,
  sanitizeActionCardHref
} from "../src/chat-control-tools.ts"

describe("chat-control-tools schemas, redaction, extraction & /settings parser (#14574)", () => {
  it("exports all 24 chat-control tool names (including 6 conversational RSI tools)", () => {
    expect(CHAT_CONTROL_TOOL_NAMES).toHaveLength(24)
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.settings.get")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.settings.set")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.project.list")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.project.create")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.project.update")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.project.archive")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.team.list")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.team.create")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.team.invite")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.team.switch")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.environment.list")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.environment.upsert")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.environment.select")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.connectors.start_oauth")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.local_model.status")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.local_model.download")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.local_model.select")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.local_model.sharing")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.rsi_chat.onboard")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.rsi_chat.start")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.rsi_chat.pause")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.rsi_chat.resume")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.rsi_chat.set_cap")
    expect(CHAT_CONTROL_TOOL_NAMES).toContain("openagents.rsi_chat.status")
  })

  it("validates ChatSettingChange and ChatActionCardPayload schemas", () => {
    const change = Schema.decodeUnknownSync(ChatSettingChange)({
      id: "chg_1",
      setting: "Approvals",
      key: "approvals",
      previousValue: "Ask",
      nextValue: "Auto",
      previousRaw: "ask",
      undoable: true
    })
    expect(change.setting).toBe("Approvals")
    expect(change.nextValue).toBe("Auto")

    const card = Schema.decodeUnknownSync(ChatActionCardPayload)({
      id: "act_1",
      kind: "oauth",
      icon: "plug",
      title: "Connect Google Drive",
      detail: "Read and sync files from selected folders.",
      actionLabel: "Connect Google Drive",
      href: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
      external: true,
      provider: "google_drive"
    })
    expect(card.kind).toBe("oauth")
    expect(card.title).toBe("Connect Google Drive")
  })

  it("strictly redacts secret keys and credential patterns recursively", () => {
    const dirty = {
      ok: true,
      provider: "google_drive",
      access_token: "ya29.super-secret-oauth-token-1234567890",
      refreshToken: "1//camel-case-refresh-secret",
      clientSecret: "GOCSPX-camel-secret",
      codeVerifier: "pkce-camel-verifier",
      client_secret: "GOCSPX-secret",
      code_verifier: "pkce-verifier-xyz",
      nested: {
        api_key: "sk-proj-abcdefghijklmnopqrstuvwx",
        apiKey: "sk-proj-camel-secret-value",
        note: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890",
        url: "https://example.com/cb?access_token=tok123&ok=1"
      }
    }
    const clean = redactChatControlSecrets(dirty) as Record<string, unknown>
    expect(clean["access_token"]).toBeUndefined()
    expect(clean["refreshToken"]).toBeUndefined()
    expect(clean["clientSecret"]).toBeUndefined()
    expect(clean["codeVerifier"]).toBeUndefined()
    expect(clean["client_secret"]).toBeUndefined()
    expect(clean["code_verifier"]).toBeUndefined()
    const nested = clean["nested"] as Record<string, unknown>
    expect(nested["api_key"]).toBeUndefined()
    expect(nested["apiKey"]).toBeUndefined()
    expect(String(nested["note"])).not.toContain("eyJhbGciOiJIUzI1NiJ9")
    expect(String(nested["note"])).toContain("[REDACTED]")
    expect(String(nested["url"])).toBe("https://example.com/cb?access_token=[REDACTED]&ok=1")
  })

  it("sanitizes ActionCard hrefs and rejects unsafe schemes", () => {
    expect(sanitizeActionCardHref("/settings/usage")).toBe("/settings/usage")
    expect(sanitizeActionCardHref("https://accounts.google.com/o/oauth2/v2/auth")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth"
    )
    expect(sanitizeActionCardHref("http://127.0.0.1:4321/callback")).toBe(
      "http://127.0.0.1:4321/callback"
    )
    expect(sanitizeActionCardHref("javascript:alert(1)")).toBeUndefined()
    expect(sanitizeActionCardHref("data:text/html,<script>alert(1)</script>")).toBeUndefined()
    expect(sanitizeActionCardHref("//evil.example/phish")).toBeUndefined()
    expect(sanitizeActionCardHref("http://insecure.example.com/oauth")).toBeUndefined()
  })

  it("encodes and extracts inline oa-setting-confirm and oa-action-card blocks safely", () => {
    const changeBlock = formatSettingConfirmBlock({
      id: "chg_approvals",
      setting: "Approvals",
      key: "approvals",
      previousValue: "Ask",
      nextValue: "Auto",
      previousRaw: "ask",
      undoable: true
    })
    const actionBlock = formatActionCardBlock({
      id: "act_credits",
      kind: "credits",
      icon: "gauge",
      title: "Add credits",
      detail: "Top up USD credits for cloud runs.",
      actionLabel: "Add credits",
      href: "/settings/usage"
    })
    const rawMessage = `Updated your approval preference.\n\n${changeBlock}\n\n${actionBlock}`
    const extracted = extractChatControlCards(rawMessage)
    expect(extracted.textWithoutBlocks).toBe("Updated your approval preference.")
    expect(extracted.settingChanges).toHaveLength(1)
    expect(extracted.settingChanges[0]?.setting).toBe("Approvals")
    expect(extracted.actionCards).toHaveLength(1)
    expect(extracted.actionCards[0]?.title).toBe("Add credits")
    expect(extracted.actionCards[0]?.href).toBe("/settings/usage")
  })

  it("parses /settings slash commands and formats a live summary", () => {
    expect(parseSettingsSlashCommand("hello")).toBeNull()
    expect(parseSettingsSlashCommand("/settings")).toEqual({ kind: "summary" })
    expect(parseSettingsSlashCommand("/settings status")).toEqual({ kind: "summary" })
    expect(parseSettingsSlashCommand("/settings approvals auto")).toEqual({
      kind: "set",
      patch: { approvals: "auto" }
    })
    expect(parseSettingsSlashCommand("/settings activity zen")).toEqual({
      kind: "set",
      patch: { activityLogMode: "zen" }
    })
    expect(parseSettingsSlashCommand("/settings notifications off")).toEqual({
      kind: "set",
      patch: { notifications: { desktop: false, push: false } }
    })
    expect(parseSettingsSlashCommand("/settings voice off")).toEqual({
      kind: "set",
      patch: { voice: { enabled: false } }
    })
    expect(parseSettingsSlashCommand("/settings model anthropic/claude-sonnet-4")).toEqual({
      kind: "set",
      patch: { defaultModel: "anthropic/claude-sonnet-4" }
    })
    expect(parseSettingsSlashCommand("/settings approvals bogus")).toEqual({
      kind: "invalid",
      message: "Usage: `/settings approvals ask | plan | auto`"
    })

    const md = formatSettingsSummaryMarkdown({
      ...DEFAULT_CHAT_SETTINGS,
      updatedAtMs: 1_700_000_000_000
    })
    expect(md).toContain("Approvals:")
    expect(md).toContain("Ask")
    expect(md).not.toMatch(/\bsats\b|\bBitcoin\b|\bLightning\b/i)
  })
})
