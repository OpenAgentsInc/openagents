import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { HttpRouter } from "effect/http"
import { describe, expect, it } from "vitest"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { resetContactRateLimitsForTests } from "../server/contactPage.ts"

const createHandler = () => {
  const web = HttpRouter.toWebHandler(AgentReadyRoutes)
  return web.handler
}

describe("Public /contact page & POST /api/contact", () => {
  it("serves Darklit /contact HTML and /contact.md without fabricated support emails", async () => {
    const handler = createHandler()
    const htmlRes = await handler(new Request("https://openagents.com/contact", { headers: { accept: "text/html" } }))
    expect(htmlRes.status).toBe(200)
    const html = await htmlRes.text()
    expect(html).toContain('data-layout="contact"')
    expect(html).toContain('id="oa-contact-form"')
    expect(html).toContain("Austin, Texas")
    expect(html).not.toContain("support@openagents.com")
    expect(html).not.toContain("enterprise@openagents.com")
    expect(html).not.toMatch(/\bSign in\b/)

    const mdRes = await handler(new Request("https://openagents.com/contact.md"))
    expect(mdRes.status).toBe(200)
    const md = await mdRes.text()
    expect(md).toContain("POST https://openagents.com/api/contact")
  })

  it("validates, persists JSONL records, supports form POST redirect, and ignores honeypot spam", async () => {
    resetContactRateLimitsForTests()
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-contact-test-"))
    const logPath = path.join(tmpDir, "inquiries.jsonl")
    const prevLogPath = process.env.OA_CONTACT_LOG_PATH
    process.env.OA_CONTACT_LOG_PATH = logPath

    try {
      const handler = createHandler()

      const badRes = await handler(
        new Request("https://openagents.com/api/contact", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ firstName: "Ada", email: "not-an-email", message: "hello world" })
        })
      )
      expect(badRes.status).toBe(400)
      const badJson = (await badRes.json()) as { ok: boolean; error: string }
      expect(badJson.ok).toBe(false)

      const okRes = await handler(
        new Request("https://openagents.com/api/contact", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            firstName: "Ada",
            lastName: "Lovelace",
            company: "Analytical Engines",
            email: "ada@example.com",
            topic: "enterprise",
            message: "Interested in deploying an Enterprise Agent Q fleet."
          })
        })
      )
      expect(okRes.status).toBe(201)
      const okJson = (await okRes.json()) as { ok: boolean; id: string; receivedAt: string }
      expect(okJson.ok).toBe(true)
      expect(okJson.id).toMatch(/^inq_[0-9a-f]{12}$/)

      const savedLines = (await fs.readFile(logPath, "utf8")).trim().split("\n")
      expect(savedLines).toHaveLength(1)
      const parsed = JSON.parse(savedLines[0]!) as Record<string, unknown>
      expect(parsed.id).toBe(okJson.id)
      expect(parsed.email).toBe("ada@example.com")
      expect(parsed.topic).toBe("enterprise")

      // Honeypot returns 201 silently without writing a second record
      const hpRes = await handler(
        new Request("https://openagents.com/api/contact", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            firstName: "Spam",
            email: "spam@example.com",
            message: "Buy links",
            website_hp: "http://spam.invalid"
          })
        })
      )
      expect(hpRes.status).toBe(201)
      const afterHpLines = (await fs.readFile(logPath, "utf8")).trim().split("\n")
      expect(afterHpLines).toHaveLength(1)

      // Form-urlencoded non-JS POST redirects cleanly to /contact?sent=1&id=...
      const formRes = await handler(
        new Request("https://openagents.com/api/contact", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
          body: new URLSearchParams({
            firstName: "Grace",
            email: "grace@example.com",
            topic: "pro",
            message: "Checking Pro USD credit spend caps."
          }).toString()
        })
      )
      expect(formRes.status).toBe(303)
      expect(formRes.headers.get("location")).toMatch(/^\/contact\?sent=1&id=inq_[0-9a-f]{12}$/)
    } finally {
      if (prevLogPath === undefined) delete process.env.OA_CONTACT_LOG_PATH
      else process.env.OA_CONTACT_LOG_PATH = prevLogPath
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})
