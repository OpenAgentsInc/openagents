import fs from "node:fs/promises"
import http from "node:http"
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

  it("validates, persists JSONL, emails chris@openagents.com via Resend when configured, and ignores honeypot spam", async () => {
    resetContactRateLimitsForTests()
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-contact-test-"))
    const logPath = path.join(tmpDir, "inquiries.jsonl")

    const receivedEmails: Array<{
      readonly auth: string | undefined
      readonly body: Record<string, unknown>
    }> = []

    const mockResend = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8")
        receivedEmails.push({
          auth: req.headers.authorization,
          body: JSON.parse(raw) as Record<string, unknown>
        })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ id: `re_msg_${receivedEmails.length}` }))
      })
    })
    await new Promise<void>((resolve) => mockResend.listen(0, "127.0.0.1", () => resolve()))
    const addr = mockResend.address()
    const port = typeof addr === "object" && addr ? addr.port : 0

    const prevEnv = {
      OA_CONTACT_LOG_PATH: process.env.OA_CONTACT_LOG_PATH,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      OA_RESEND_API_KEY: process.env.OA_RESEND_API_KEY,
      OA_RESEND_API_URL: process.env.OA_RESEND_API_URL,
      OA_CONTACT_NOTIFY_EMAIL: process.env.OA_CONTACT_NOTIFY_EMAIL,
      OA_CONTACT_FROM_EMAIL: process.env.OA_CONTACT_FROM_EMAIL
    }

    process.env.OA_CONTACT_LOG_PATH = logPath
    process.env.RESEND_API_KEY = "re_test_contact_key_123"
    delete process.env.OA_RESEND_API_KEY
    process.env.OA_RESEND_API_URL = `http://127.0.0.1:${port}/emails`
    delete process.env.OA_CONTACT_NOTIFY_EMAIL
    delete process.env.OA_CONTACT_FROM_EMAIL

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
      expect(receivedEmails).toHaveLength(0)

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
      const okJson = (await okRes.json()) as {
        ok: boolean
        id: string
        receivedAt: string
        emailDelivered: boolean
        emailMode: string
      }
      expect(okJson.ok).toBe(true)
      expect(okJson.id).toMatch(/^inq_[0-9a-f]{12}$/)
      expect(okJson.emailDelivered).toBe(true)
      expect(okJson.emailMode).toBe("live")

      // Verify exact Resend payload sent to chris@openagents.com
      expect(receivedEmails).toHaveLength(1)
      const sent = receivedEmails[0]!
      expect(sent.auth).toBe("Bearer re_test_contact_key_123")
      expect(sent.body.from).toBe("OpenAgents <no-reply@openagents.com>")
      expect(sent.body.to).toEqual(["chris@openagents.com"])
      expect(sent.body.reply_to).toBe("ada@example.com")
      expect(String(sent.body.subject)).toContain("Enterprise fleet & ZDR")
      expect(String(sent.body.subject)).toContain("Ada Lovelace")
      expect(String(sent.body.text)).toContain("Analytical Engines")
      expect(String(sent.body.text)).toContain("Interested in deploying an Enterprise Agent Q fleet.")
      expect(String(sent.body.text)).toContain(okJson.id)
      expect(String(sent.body.html)).toContain("Analytical Engines")
      expect(String(sent.body.html)).toContain("Interested in deploying an Enterprise Agent Q fleet.")

      const savedLines = (await fs.readFile(logPath, "utf8")).trim().split("\n")
      expect(savedLines).toHaveLength(1)

      // Honeypot returns 201 silently without writing to disk or emailing Chris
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
      expect(receivedEmails).toHaveLength(1)
      expect((await fs.readFile(logPath, "utf8")).trim().split("\n")).toHaveLength(1)

      // Without RESEND_API_KEY, reports honest dry_run mode while still persisting JSONL
      delete process.env.RESEND_API_KEY
      const dryRes = await handler(
        new Request("https://openagents.com/api/contact", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            firstName: "Alan",
            email: "alan@example.com",
            topic: "general",
            message: "Dry run check without Resend key."
          })
        })
      )
      expect(dryRes.status).toBe(201)
      const dryJson = (await dryRes.json()) as { emailDelivered: boolean; emailMode: string }
      expect(dryJson.emailDelivered).toBe(false)
      expect(dryJson.emailMode).toBe("dry_run")
      expect(receivedEmails).toHaveLength(1)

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
      await new Promise<void>((resolve) => mockResend.close(() => resolve()))
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})
