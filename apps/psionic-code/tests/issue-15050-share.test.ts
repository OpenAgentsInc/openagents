import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { decryptSharedSessionSnapshot } from "@openagentsinc/shared/session-shares.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import { parseCliArgs } from "../src/cliArgs.ts"
import {
  readStoredShareReceipts,
  resolveSharesReceiptFilePath,
  runShareCli
} from "../src/modes/shareMode.ts"

describe("psi share CLI & fail-closed E2EE session permalinks (#15050)", () => {
  it("respects __PSIONIC_FEATURE_CLOUD__ gating in parseCliArgs", () => {
    const cloudEnabled =
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && Boolean(__PSIONIC_FEATURE_CLOUD__)
    const parsed = parseCliArgs(["share", "--ttl", "7d", "--allow-redacted", "--json"])
    if (cloudEnabled) {
      expect(parsed.mode).toBe("share")
      expect(parsed.shareTtl).toBe("7d")
      expect(parsed.shareAllowRedacted).toBe(true)
      expect(parsed.json).toBe(true)

      const parsedRevoke = parseCliArgs(["share", "--revoke", "shr_0123456789abcdef01234567"])
      expect(parsedRevoke.mode).toBe("share")
      expect(parsedRevoke.shareRevoke).toBe("shr_0123456789abcdef01234567")
    } else {
      expect(parsed.mode).toBe("error")
      expect(parsed.error).toContain("share is not included in Psionic Code v0.2")
    }
  })

  it("refuses upload with zero network requests when secrets are detected without --allow-redacted, then encrypts fragment-only E2EE and revokes cleanly", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psi-share-15050-"))
    const homeDir = path.join(tmpRoot, "home")
    const workspaceDir = path.join(tmpRoot, "repo")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })

    try {
      const fakeSecret = `oa_pat_${"SecretValue1234567890abcd"}`
      const writer = createSessionTranscript({
        sessionId: "ses_15050_test",
        cwd: workspaceDir,
        homeDir,
        endpoint: {
          provider: "psionic",
          protocol: "openai",
          model: "local/pq4a",
          baseUrl: "http://127.0.0.1:8093/v1"
        }
      })!
      writer.recordUserPrompt(1, `Check why token ${fakeSecret} failed against local mock.`)
      writer.recordAssistantTurn({
        turn: 1,
        text: "Removed hardcoded token and switched to environment lookup.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false
      })
      writer.flushSync()

      const networkCalls: Array<{
        readonly url: string
        readonly method: string
        readonly headers: Record<string, string>
        readonly body: string
      }> = []

      let storedCiphertext: string | undefined
      let storedIv: string | undefined
      const mockShareId = "shr_TestShareId0123456789AbCd"
      const mockRevokeToken = "shr_rev_TestRevokeToken0123456789AbCdEfGhIjKlMnOpQr"

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        const method = (init?.method ?? "GET").toUpperCase()
        const headersObj: Record<string, string> = {}
        const rawHeaders = new Headers(init?.headers)
        rawHeaders.forEach((v, k) => {
          headersObj[k.toLowerCase()] = v
        })
        const body = typeof init?.body === "string" ? init.body : ""
        networkCalls.push({ url, method, headers: headersObj, body })

        if (method === "POST" && url.endsWith("/api/v1/shares")) {
          const parsedBody = JSON.parse(body) as {
            visibility: string
            ivBase64Url?: string
            ciphertext?: string
            ttlSeconds?: number
          }
          storedCiphertext = parsedBody.ciphertext
          storedIv = parsedBody.ivBase64Url
          return new Response(
            JSON.stringify({
              ok: true,
              shareId: mockShareId,
              revokeToken: mockRevokeToken,
              visibility: "e2ee",
              createdAtMs: 1_766_450_000_000,
              expiresAtMs: 1_766_450_000_000 + (parsedBody.ttlSeconds ?? 3600) * 1000
            }),
            { status: 201, headers: { "content-type": "application/json" } }
          )
        }

        if (method === "DELETE" && url.endsWith(`/api/v1/shares/${mockShareId}`)) {
          if (headersObj["x-openagents-revoke-token"] !== mockRevokeToken) {
            return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 })
          }
          return new Response(
            JSON.stringify({ ok: true, shareId: mockShareId, revoked: true }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }

        return new Response("Not Found", { status: 404 })
      }

      // 1. Fail-closed refusal when secret is present without --allow-redacted
      const stderrChunks: Array<string> = []
      const stdoutChunks: Array<string> = []
      const refusedExit = await runShareCli({
        cwd: workspaceDir,
        homeDir,
        env: { OPENAGENTS_ORIGIN: "https://openagents.com" },
        fetchImpl: mockFetch,
        stdout: (t) => stdoutChunks.push(t),
        stderr: (t) => stderrChunks.push(t)
      })
      expect(refusedExit).toBe(1)
      expect(networkCalls).toHaveLength(0)
      expect(stderrChunks.join("")).toContain("--allow-redacted")

      // 2. Clean scrubbed E2EE upload with --allow-redacted & --ttl 7d
      stdoutChunks.length = 0
      stderrChunks.length = 0
      const okExit = await runShareCli({
        cwd: workspaceDir,
        homeDir,
        ttl: "7d",
        allowRedacted: true,
        env: { OPENAGENTS_ORIGIN: "https://openagents.com" },
        fetchImpl: mockFetch,
        stdout: (t) => stdoutChunks.push(t),
        stderr: (t) => stderrChunks.push(t)
      })
      expect(okExit).toBe(0)
      expect(networkCalls).toHaveLength(1)

      const printedUrl = stdoutChunks.join("").trim()
      expect(printedUrl.startsWith(`https://openagents.com/s/${mockShareId}#`)).toBe(true)
      const fragmentKey = printedUrl.split("#")[1]!
      expect(fragmentKey.length).toBeGreaterThanOrEqual(42)

      // Fragment key and unredacted secret MUST NEVER appear in HTTP upload request
      const uploadCall = networkCalls[0]!
      expect(uploadCall.url).not.toContain("#")
      expect(uploadCall.url).not.toContain(fragmentKey)
      expect(uploadCall.body).not.toContain(fragmentKey)
      expect(uploadCall.body).not.toContain(fakeSecret)
      expect(uploadCall.body).not.toContain("Removed hardcoded token")

      // Decrypt server-stored ciphertext using URL fragment key and verify scrubbing
      const decrypted = await decryptSharedSessionSnapshot({
        ciphertextBase64Url: storedCiphertext!,
        ivBase64Url: storedIv!,
        fragmentKey
      })
      expect(JSON.stringify(decrypted)).not.toContain(fakeSecret)
      expect(decrypted.steps[0]?.message).toContain("[REDACTED_TOKEN]")

      // Verify 0600 local receipt file
      const receiptPath = resolveSharesReceiptFilePath(homeDir)
      const stat = fs.statSync(receiptPath)
      if (process.platform !== "win32") {
        expect(stat.mode & 0o777).toBe(0o600)
      }
      const storedReceipts = readStoredShareReceipts(homeDir)
      expect(storedReceipts[mockShareId]?.revokeToken).toBe(mockRevokeToken)

      // 3. Revoke using full permalink URL (proving `#<key>` is stripped before DELETE)
      stdoutChunks.length = 0
      const revokeExit = await runShareCli({
        revoke: printedUrl,
        cwd: workspaceDir,
        homeDir,
        env: { OPENAGENTS_ORIGIN: "https://openagents.com" },
        fetchImpl: mockFetch,
        stdout: (t) => stdoutChunks.push(t),
        stderr: (t) => stderrChunks.push(t)
      })
      expect(revokeExit).toBe(0)
      expect(networkCalls).toHaveLength(2)
      const deleteCall = networkCalls[1]!
      expect(deleteCall.method).toBe("DELETE")
      expect(deleteCall.url).toBe(`https://openagents.com/api/v1/shares/${mockShareId}`)
      expect(deleteCall.url).not.toContain(fragmentKey)
      expect(readStoredShareReceipts(homeDir)[mockShareId]).toBeUndefined()
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
