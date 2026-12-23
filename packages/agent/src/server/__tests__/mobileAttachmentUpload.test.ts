import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import { makeWithContext } from "../fetch.ts"
import { startPairedNetworkGateway } from "../pairedGateway.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("POST /api/session/:id/upload & psf1.* confinement (#15040)", () => {
  it("stores 0600 uploads outside session.cwd, serves 1h psf1.* Range tickets, and isolates cross-session access", async () => {
    const repoDir = makeTempDir("oa-upload-repo-")
    const stateDir = makeTempDir("oa-upload-state-")
    const uploadsRoot = path.join(stateDir, "uploads")
    const dummyCatalogDir = path.join(stateDir, "empty-catalog")
    fs.mkdirSync(dummyCatalogDir, { recursive: true })

    execFileSync("git", ["init", "-q"], { cwd: repoDir })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir })
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Clean Repo\n")
    execFileSync("git", ["add", "README.md"], { cwd: repoDir })
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir })

    const masterSecret = "master_secret_upload_test_15040_32chars"
    const scope = Effect.runSync(Scope.make())
    try {
      const server = await Effect.runPromise(
        makeWithContext({
          token: masterSecret,
          defaultDirectory: repoDir,
          pairingStateDir: path.join(stateDir, "pair"),
          uploadsRoot,
          externalCatalogRoots: [{ harness: "claude-code", dir: dummyCatalogDir }]
        }).pipe(Scope.provide(scope))
      )

      const authHeaders = {
        authorization: `Bearer ${masterSecret}`,
        "content-type": "application/json"
      }

      const s1Res = await server.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ sessionID: "ses_upload_1", cwd: repoDir, title: "Upload 1" })
        })
      )
      expect(s1Res.status).toBe(200)

      const s2Res = await server.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ sessionID: "ses_upload_2", cwd: repoDir, title: "Upload 2" })
        })
      )
      expect(s2Res.status).toBe(200)

      const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
      const upRes = await server.handler(
        new Request("http://127.0.0.1/api/session/ses_upload_1/upload", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            fileName: "../../etc/evil-shot.png",
            mediaType: "image/png",
            base64Data: fakePng.toString("base64"),
            width: 800,
            height: 600
          })
        })
      )
      expect(upRes.status).toBe(200)
      const upBody = (await upRes.json()) as {
        ok: boolean
        previewUrl: string
        ticket: string
        attachment: {
          kind: string
          fileName: string
          storedPath: string
          image?: { mediaType: string; base64Data: string; width?: number; height?: number }
        }
      }
      expect(upBody.ok).toBe(true)
      expect(upBody.ticket.startsWith("psf1.")).toBe(true)
      expect(upBody.attachment.kind).toBe("image")
      expect(upBody.attachment.fileName).toBe("evil-shot.png")
      expect(upBody.attachment.storedPath.startsWith(fs.realpathSync(uploadsRoot))).toBe(true)
      expect(upBody.attachment.storedPath.startsWith(fs.realpathSync(repoDir))).toBe(false)
      expect(upBody.attachment.image?.width).toBe(800)

      // POSIX 0600 file permissions & 100% clean git working tree in session.cwd
      const mode = fs.statSync(upBody.attachment.storedPath).mode & 0o777
      expect(mode).toBe(0o600)
      const gitStatus = execFileSync("git", ["status", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8"
      })
      expect(gitStatus.trim()).toBe("")

      // Unauthenticated GET with valid psf1.* ticket streams full & 206 Range bytes!
      const previewRes = await server.handler(new Request(`http://127.0.0.1${upBody.previewUrl}`))
      expect(previewRes.status).toBe(200)
      expect(Buffer.from(await previewRes.arrayBuffer())).toEqual(fakePng)

      const rangeRes = await server.handler(
        new Request(`http://127.0.0.1${upBody.previewUrl}`, {
          headers: { range: "bytes=0-3" }
        })
      )
      expect(rangeRes.status).toBe(206)
      expect(Buffer.from(await rangeRes.arrayBuffer())).toEqual(fakePng.subarray(0, 4))

      // Sibling session ses_upload_2 cannot read ses_upload_1's upload (403 confinement)!
      const crossRes = await server.handler(
        new Request(
          `http://127.0.0.1/api/session/ses_upload_2/file?path=${encodeURIComponent(upBody.attachment.storedPath)}`,
          { headers: { authorization: `Bearer ${masterSecret}` } }
        )
      )
      expect(crossRes.status).toBe(403)

      // Multipart upload of a PDF document also works and lists in GET /upload
      const boundary = "----PsionicBoundary15040"
      const pdfBytes = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf8")
      const multipartBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="spec.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
          "utf8"
        ),
        pdfBytes,
        Buffer.from(`\r\n--${boundary}--\r\n`, "utf8")
      ])
      const mpRes = await server.handler(
        new Request("http://127.0.0.1/api/session/ses_upload_1/upload", {
          method: "POST",
          headers: {
            authorization: `Bearer ${masterSecret}`,
            "content-type": `multipart/form-data; boundary=${boundary}`
          },
          body: multipartBody
        })
      )
      expect(mpRes.status).toBe(200)
      const mpJson = (await mpRes.json()) as { attachment: { kind: string; mediaType: string } }
      expect(mpJson.attachment.kind).toBe("file")
      expect(mpJson.attachment.mediaType).toBe("application/pdf")

      // Disallowed MIME types are rejected with 415
      const badMimeRes = await server.handler(
        new Request("http://127.0.0.1/api/session/ses_upload_1/upload", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            fileName: "payload.html",
            mediaType: "text/html",
            base64Data: Buffer.from("<script>alert(1)</script>").toString("base64")
          })
        })
      )
      expect(badMimeRes.status).toBe(415)
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
    }
  })

  it("admits ~27 MiB wire base64 bodies (20 MiB decoded) over PairedNetworkGateway while rejecting >25 MiB decoded and >16 MiB non-upload routes", async () => {
    const repoDir = makeTempDir("oa-upload-gw-repo-")
    const stateDir = makeTempDir("oa-upload-gw-state-")
    const dummyCatalogDir = path.join(stateDir, "empty-cat")
    fs.mkdirSync(dummyCatalogDir, { recursive: true })

    const masterSecret = "master_secret_gateway_36mib_test_15040"
    const scope = Effect.runSync(Scope.make())
    let gateway: Awaited<ReturnType<typeof startPairedNetworkGateway>> | undefined
    try {
      const server = await Effect.runPromise(
        makeWithContext({
          token: masterSecret,
          defaultDirectory: repoDir,
          pairingStateDir: path.join(stateDir, "pair"),
          uploadsRoot: path.join(stateDir, "uploads"),
          externalCatalogRoots: [{ harness: "claude-code", dir: dummyCatalogDir }]
        }).pipe(Scope.provide(scope))
      )

      gateway = await startPairedNetworkGateway({
        handler: server.handler,
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0
      })
      const baseUrl = `http://127.0.0.1:${gateway.port}`
      const headers = {
        authorization: `Bearer ${masterSecret}`,
        "content-type": "application/json"
      }

      const createRes = await fetch(`${baseUrl}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionID: "ses_big_1", cwd: repoDir })
      })
      expect(createRes.status).toBe(200)

      // 1. 20 MiB decoded (~26.7 MiB base64 JSON > 16 MiB default cap, <= 36 MiB upload cap) -> 200 OK!
      const twentyMib = Buffer.alloc(20 * 1024 * 1024, 0x42)
      const okBigRes = await fetch(`${baseUrl}/api/session/ses_big_1/upload`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          fileName: "highres.jpg",
          mediaType: "image/jpeg",
          base64Data: twentyMib.toString("base64")
        })
      })
      expect(okBigRes.status).toBe(200)

      // 2. 25.2 MiB decoded (~33.6 MiB wire <= 36 MiB wire cap, > 25 MiB decoded cap) -> 413!
      const over25Mib = Buffer.alloc(25 * 1024 * 1024 + 200_000, 0x43)
      const tooBigDecodedRes = await fetch(`${baseUrl}/api/session/ses_big_1/upload`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          fileName: "oversize.png",
          mediaType: "image/png",
          base64Data: over25Mib.toString("base64")
        })
      })
      expect(tooBigDecodedRes.status).toBe(413)

      // 3. Non-upload route > 16 MiB still fails with 413 at the gateway!
      const seventeenMibStr = "x".repeat(17 * 1024 * 1024)
      const nonUploadBigRes = await fetch(`${baseUrl}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: seventeenMibStr })
      })
      expect(nonUploadBigRes.status).toBe(413)
    } finally {
      if (gateway) await gateway.close()
      await Effect.runPromise(Scope.close(scope, Exit.void))
    }
  })
})
