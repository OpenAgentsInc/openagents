import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { renderMessageRow } from "@openagentsinc/ui/ai"
import { describe, expect, it } from "vitest"
import { resetUiHttpTransportForTests, setUiHttpTransport } from "@openagentsinc/ui/dom"
import { validateConnectorMountPolicy } from "@openagentsinc/shared/scoped-connectors.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
import {
  makeConvexScopedConnectorBackend,
  makeMemoryScopedConnectorBackend,
  pickConnectionMutationArgs,
  pickMountMutationArgs
} from "../server/connectors/ScopedConnectorStore.ts"
import { buildProviderVaultKeyRingFromEnv } from "../server/ProviderVaultCrypto.ts"
import { runCli as runOaMcpCli } from "../standalone/oa-mcp.ts"
// @ts-expect-error untyped ESM CLI script
import { runOaProjectCli } from "../../scripts/oa-project.mjs"

const makeMockDriveFetch = () => {
  const files = new Map<
    string,
    {
      id: string
      name: string
      mimeType: string
      parents: Array<string>
      content: string
      modifiedTime: string
      trashed?: boolean
    }
  >([
    [
      "folder_grotto_docs",
      {
        id: "folder_grotto_docs",
        name: "Graphene Grotto Docs",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["root"],
        content: "",
        modifiedTime: "2026-12-03T10:00:00Z"
      }
    ],
    [
      "folder_nested_specs",
      {
        id: "folder_nested_specs",
        name: "Specs",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["folder_grotto_docs"],
        content: "",
        modifiedTime: "2026-12-03T10:01:00Z"
      }
    ],
    [
      "file_inside_doc",
      {
        id: "file_inside_doc",
        name: "Architecture.gdoc",
        mimeType: "application/vnd.google-apps.document",
        parents: ["folder_nested_specs"],
        content: "# Graphene Grotto Architecture\n\nAll projects share this doc.",
        modifiedTime: "2026-12-03T10:05:00Z"
      }
    ],
    [
      "file_outside_secret",
      {
        id: "file_outside_secret",
        name: "Personal Taxes.pdf",
        mimeType: "application/pdf",
        parents: ["root"],
        content: "TOP SECRET",
        modifiedTime: "2026-12-03T09:00:00Z"
      }
    ]
  ])

  let createdSeq = 1
  const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input.toString()
    const url = new URL(urlStr)
    const method = (init?.method ?? "GET").toUpperCase()

    // OAuth token exchange
    if (urlStr.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(
        JSON.stringify({
          access_token: "ya29.mock_access_token",
          refresh_token: "1//mock_refresh_token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/drive openid email"
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (urlStr.startsWith("https://www.googleapis.com/oauth2/v2/userinfo")) {
      return new Response(JSON.stringify({ email: "chris@graphenegrotto.org" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    if (urlStr.startsWith("https://oauth2.googleapis.com/revoke")) {
      return new Response("", { status: 200 })
    }

    // Shared drives list
    if (url.pathname === "/drive/v3/drives") {
      return new Response(JSON.stringify({ drives: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // startPageToken
    if (url.pathname === "/drive/v3/changes/startPageToken") {
      return new Response(JSON.stringify({ startPageToken: "cursor_v1" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // changes.list
    if (url.pathname === "/drive/v3/changes") {
      return new Response(
        JSON.stringify({
          newStartPageToken: "cursor_v2",
          changes: [
            {
              fileId: "file_inside_doc",
              removed: false,
              file: files.get("file_inside_doc")
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // Multipart upload create
    if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
      const id = `file_created_${createdSeq++}`
      const rawBody = String(init?.body ?? "")
      const metaMatch = rawBody.match(/Content-Type: application\/json[^\r\n]*\r\n\r\n([^\r\n]+)/)
      const meta = metaMatch ? (JSON.parse(metaMatch[1]!) as { name: string; mimeType: string; parents: Array<string> }) : { name: "New.md", mimeType: "text/markdown", parents: ["folder_grotto_docs"] }
      const parts = rawBody.split("\r\n\r\n")
      const content = (parts[2] ?? "").split("\r\n--")[0] ?? ""
      const entry = {
        id,
        name: meta.name,
        mimeType: meta.mimeType,
        parents: meta.parents,
        content,
        modifiedTime: "2026-12-03T12:00:00Z"
      }
      files.set(id, entry)
      return new Response(JSON.stringify(entry), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // List files
    if (url.pathname === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") ?? ""
      const parentMatch = q.match(/'([^']+)' in parents/)
      const parentId = parentMatch?.[1]
      const list = Array.from(files.values()).filter((f) => {
        if (f.trashed) return false
        if (parentId && !f.parents.includes(parentId)) return false
        if (q.includes("application/vnd.google-apps.folder") && f.mimeType !== "application/vnd.google-apps.folder") {
          return false
        }
        return true
      })
      return new Response(JSON.stringify({ files: list }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // Export Google Doc
    const exportMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)\/export$/)
    if (exportMatch) {
      const file = files.get(decodeURIComponent(exportMatch[1]!))
      if (!file) return new Response("Not found", { status: 404 })
      return new Response(file.content, {
        status: 200,
        headers: { "content-type": "text/markdown; charset=utf-8" }
      })
    }

    // Single file metadata / media / trash
    const fileMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/)
    if (fileMatch) {
      const fid = decodeURIComponent(fileMatch[1]!)
      const file = files.get(fid)
      if (!file) return new Response("Not found", { status: 404 })
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { trashed?: boolean }
        if (body.trashed) file.trashed = true
        return new Response(JSON.stringify(file), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.searchParams.get("alt") === "media") {
        return new Response(file.content, {
          status: 200,
          headers: { "content-type": `${file.mimeType}; charset=utf-8` }
        })
      }
      return new Response(JSON.stringify(file), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    return new Response(`Unhandled mock URL: ${method} ${urlStr}`, { status: 404 })
  }

  return { mockFetch, files }
}

describe("Scoped OAuth Connectors & Google Drive Integration", () => {
  it("enforces public read-only and explicit folder jail policy invariants", () => {
    expect(
      validateConnectorMountPolicy({
        targetScope: "team",
        visibility: "public",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_123",
          rootFolderName: "Docs",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      }).ok
    ).toBe(false)

    expect(
      validateConnectorMountPolicy({
        targetScope: "team",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "root",
          rootFolderName: "My Drive",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      }).ok
    ).toBe(false)

    expect(
      validateConnectorMountPolicy({
        targetScope: "team",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_grotto_docs",
          rootFolderName: "Graphene Grotto Docs",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      }).ok
    ).toBe(true)
  })

  it("supports OAuth PKCE, team-to-project inheritance, folder jail, read-write, sync, and revocation cascade", async () => {
    const { mockFetch } = makeMockDriveFetch()
    const svc = ScopedConnectorService.makeMemory({ fetchFn: mockFetch })

    // 1. Start & complete Google Drive OAuth PKCE
    const started = await Effect.runPromise(
      svc.startOAuth("acct_chris", "google_drive", {
        ownerScope: "account",
        accessMode: "read_write",
        returnTo: "/teams"
      })
    )
    expect(started.authorizeUrl).toContain("code_challenge_method=S256")
    expect(started.scopes).toContain("https://www.googleapis.com/auth/drive")

    const completed = await Effect.runPromise(
      svc.completeOAuth({ state: started.state, code: "auth_code_123" })
    )
    expect(completed.connection.status).toBe("connected")
    expect(completed.connection.accountLabel).toBe("chris@graphenegrotto.org")
    expect(JSON.stringify(completed.connection)).not.toContain("ya29.mock_access_token")

    // Replaying single-use state fails closed
    await expect(
      Effect.runPromise(svc.completeOAuth({ state: started.state, code: "auth_code_123" }))
    ).rejects.toBeDefined()

    // 2. Browse folders and mount Graphene Grotto Docs to the Graphene Grotto team
    const folders = await Effect.runPromise(
      svc.browseResources("acct_chris", completed.connection.connectionId)
    )
    expect(folders.some((f) => f.id === "folder_grotto_docs")).toBe(true)

    const teamMount = await Effect.runPromise(
      svc.upsertMount("acct_chris", "team", "team_graphene_grotto", {
        connectionId: completed.connection.connectionId,
        provider: "google_drive",
        alias: "grotto-docs",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_grotto_docs",
          rootFolderName: "Graphene Grotto Docs",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      })
    )
    expect(teamMount.liveToolsMounted).toBe(true)

    // 3. Both projects in Graphene Grotto inherit the team mount automatically
    const effA = await Effect.runPromise(
      svc.resolveEffectiveProjectConnectors({
        callerAccountId: "acct_teammate",
        projectId: "proj_alpha",
        teamId: "team_graphene_grotto",
        teamName: "Graphene Grotto",
        isTeamMember: true
      })
    )
    expect(effA.inheritedTeamMounts).toHaveLength(1)
    expect(effA.effectiveMounts[0]?.mountId).toBe(teamMount.mountId)
    expect(effA.effectiveMounts[0]?.inheritedFromTeamName).toBe("Graphene Grotto")

    // Project B disables the inherited mount without affecting Project A
    await Effect.runPromise(
      svc.setProjectOverride("acct_chris", "proj_beta", teamMount.mountId, false)
    )
    const effB = await Effect.runPromise(
      svc.resolveEffectiveProjectConnectors({
        callerAccountId: "acct_chris",
        projectId: "proj_beta",
        teamId: "team_graphene_grotto",
        teamName: "Graphene Grotto",
        isTeamMember: true
      })
    )
    expect(effB.effectiveMounts).toHaveLength(0)

    // 4. Read a nested Google Doc inside the mounted folder -> succeeds & exports Markdown
    const readInside = await Effect.runPromise(
      svc.driveReadFile("acct_teammate", teamMount.mountId, "file_inside_doc")
    )
    expect(readInside.content).toContain("Graphene Grotto Architecture")

    // Reading a sibling file outside the mounted folder -> FAILS CLOSED (403 forbidden_outside_mount)
    const outsideErr = await Effect.runPromise(
      svc.driveReadFile("acct_teammate", teamMount.mountId, "file_outside_secret").pipe(
        Effect.flip
      )
    )
    expect(outsideErr.status).toBe(403)
    expect(outsideErr.code).toBe("forbidden_outside_mount")

    // 5. Bidirectional sync + read-write create + recoverable trash
    const sync1 = await Effect.runPromise(svc.driveSyncNow("acct_chris", teamMount.mountId))
    expect(sync1.syncedCount).toBe(1)
    expect(sync1.cursor).toBe("cursor_v1")

    const created = await Effect.runPromise(
      svc.driveCreateOrUpdateFile("acct_teammate", teamMount.mountId, {
        name: "Roadmap.md",
        content: "# Q1 Roadmap\n- Ship Google Drive team mount"
      })
    )
    expect(created.name).toBe("Roadmap.md")

    const syncedFiles = await Effect.runPromise(svc.listSyncedFiles(teamMount.mountId))
    expect(syncedFiles.some((f) => f.externalFileId === created.id)).toBe(true)

    const trashed = await Effect.runPromise(
      svc.driveTrashFile("acct_teammate", teamMount.mountId, created.id)
    )
    expect(trashed.trashed).toBe(true)
    const afterTrash = await Effect.runPromise(svc.listSyncedFiles(teamMount.mountId))
    expect(afterTrash.some((f) => f.externalFileId === created.id)).toBe(false)

    // 6. Revoking connection cascades and disables dependent team mount
    const rev = await Effect.runPromise(
      svc.revokeConnection("acct_chris", completed.connection.connectionId)
    )
    expect(rev.revoked).toBe(true)
    expect(rev.disabledMountCount).toBe(1)

    const effAfterRevoke = await Effect.runPromise(
      svc.resolveEffectiveProjectConnectors({
        callerAccountId: "acct_teammate",
        projectId: "proj_alpha",
        teamId: "team_graphene_grotto",
        teamName: "Graphene Grotto",
        isTeamMember: true
      })
    )
    expect(effAfterRevoke.effectiveMounts).toHaveLength(0)
  })

  it("supports programmatic oa-project connectors CLI mount & list commands", async () => {
    const out: Array<string> = []
    const err: Array<string> = []
    const mockFetch = async (url: string, init?: RequestInit) => {
      if (url.includes("/api/scopes/team/team_graphene_grotto/connectors") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            mount: {
              mountId: "mnt_cli_1",
              alias: "grotto-docs",
              displayName: "Google Drive — Graphene Grotto Docs",
              visibility: "team",
              accessMode: "read_write"
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 })
    }

    const exitCode = await runOaProjectCli(
      [
        "connectors",
        "mount",
        "--scope",
        "team",
        "--scope-id",
        "team_graphene_grotto",
        "--connection",
        "conn_1",
        "--provider",
        "google_drive",
        "--alias",
        "grotto-docs",
        "--folder-id",
        "folder_grotto_docs",
        "--visibility",
        "team",
        "--access-mode",
        "read_write",
        "--origin",
        "https://openagents.com"
      ],
      {
        env: { OA_DESKTOP_TOKEN: "tok_test_123456" },
        fetchImpl: mockFetch as typeof fetch,
        stdout: (s: string) => out.push(s),
        stderr: (s: string) => err.push(s)
      }
    )
    expect(exitCode).toBe(0)
    expect(err.join("")).toBe("")
    expect(out.join("")).toContain("mnt_cli_1")
  })

  it("extracts readable text & metadata from Google Drive PDFs by default, supports pages/includeRawBase64, and supports oa-mcp --save-file", async () => {
    const p1 = "BT /F1 14 Tf 72 720 Td (Graphene Grotto Drive Board) Tj ET"
    const p2 = "BT /F1 14 Tf 72 720 Td (Drive Page Two Summary) Tj ET"
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Length ${p1.length} >>\nstream\n${p1}\nendstream`,
      `<< /Length ${p2.length} >>\nstream\n${p2}\nendstream`,
      "<< /Title (Graphene Grotto Drive PDF) /Producer (Skia/PDF Figma) >>"
    ]
    const chunks = ["%PDF-1.4\n"]
    const offs = [0]
    let pos = chunks[0]!.length
    for (let i = 0; i < objs.length; i += 1) {
      offs.push(pos)
      const entry = `${i + 1} 0 obj\n${objs[i]}\nendobj\n`
      chunks.push(entry)
      pos += entry.length
    }
    chunks.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`)
    for (let i = 1; i <= objs.length; i += 1) {
      chunks.push(`${String(offs[i]!).padStart(10, "0")} 00000 n \n`)
    }
    chunks.push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${pos}\n%%EOF\n`)
    const pdfBuf = Buffer.from(chunks.join(""), "latin1")
    const pdfB64 = pdfBuf.toString("base64")

    const stubFetch = (async (url: string | URL) => {
      const s = String(url)
      if (s.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({ access_token: "ya29.pdf-test", expires_in: 3600, refresh_token: "1//pdf-r" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (s.includes("oauth2/v2/userinfo")) {
        return new Response(
          JSON.stringify({ id: "g_pdf_1", email: "chris@openagents.com", name: "Chris" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (s.includes("/drive/v3/files/folder_pdf_root")) {
        return new Response(
          JSON.stringify({
            id: "folder_pdf_root",
            name: "Grotto PDFs",
            mimeType: "application/vnd.google-apps.folder",
            parents: ["root"]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (s.includes("/drive/v3/files/file_board_pdf") && s.includes("alt=media")) {
        return new Response(pdfBuf, { status: 200, headers: { "content-type": "application/pdf" } })
      }
      if (s.includes("/drive/v3/files/file_board_pdf")) {
        return new Response(
          JSON.stringify({
            id: "file_board_pdf",
            name: "board_dec1.pdf",
            mimeType: "application/pdf",
            parents: ["folder_pdf_root"],
            size: String(pdfBuf.byteLength)
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(JSON.stringify({ error: `unexpected ${s}` }), { status: 404 })
    }) as unknown as typeof fetch

    process.env["GOOGLE_DRIVE_CLIENT_ID"] = "test-client-id"
    process.env["GOOGLE_DRIVE_CLIENT_SECRET"] = "test-client-secret"

    const svc = ScopedConnectorService.makeMemory({ fetchFn: stubFetch })
    const start = await Effect.runPromise(
      svc.startOAuth("acct_pdf", "google_drive", {
        ownerScope: "account",
        accessMode: "read_only",
        returnTo: "/settings"
      })
    )
    const completed = await Effect.runPromise(
      svc.completeOAuth({ code: "code_pdf", state: start.state })
    )
    const mount = await Effect.runPromise(
      svc.upsertMount("acct_pdf", "account", "acct_pdf", {
        connectionId: completed.connection.connectionId,
        provider: "google_drive",
        alias: "grotto-pdfs",
        visibility: "private",
        accessMode: "read_only",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_pdf_root",
          rootFolderName: "Grotto PDFs",
          includeSubfolders: true,
          syncMode: "mcp_only"
        }
      })
    )

    // Default call returns clean extracted UTF-8 text + PDF metadata + visual hint
    const readDefault = await Effect.runPromise(
      svc.driveReadFile("acct_pdf", mount.mountId, "file_board_pdf")
    )
    expect(readDefault.encoding).toBe("utf8")
    expect(readDefault.contentType).toBe("application/pdf")
    expect(readDefault.content).toContain("Graphene Grotto Drive Board")
    expect(readDefault.content).toContain("Drive Page Two Summary")
    expect(readDefault.extraction?.pageCount).toBe(2)
    expect(readDefault.extraction?.title).toBe("Graphene Grotto Drive PDF")
    expect(readDefault.extraction?.likelyVisualOrScanned).toBe(true)
    expect(readDefault.extraction?.hint).toContain("include_raw_base64")

    // Page range selection returns only page 2
    const readPage2 = await Effect.runPromise(
      svc.driveReadFile("acct_pdf", mount.mountId, "file_board_pdf", { pages: "2" })
    )
    expect(readPage2.content).toContain("Drive Page Two Summary")
    expect(readPage2.content).not.toContain("Graphene Grotto Drive Board")
    expect(readPage2.extraction?.pagesReturned).toEqual([2])

    // includeRawBase64 keeps raw base64 in content AND attaches extractedText
    const readRaw = await Effect.runPromise(
      svc.driveReadFile("acct_pdf", mount.mountId, "file_board_pdf", { includeRawBase64: true })
    )
    expect(readRaw.encoding).toBe("base64")
    expect(readRaw.content).toBe(pdfB64)
    expect(readRaw.extractedText).toContain("Graphene Grotto Drive Board")

    // oa-mcp call --save-file decodes base64 result straight to disk and omits huge payload from stdout
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-mcp-save-test-"))
    const savedPath = path.join(tmpDir, "board_dec1.pdf")
    try {
      const mcpOut: Array<string> = []
      const mcpErr: Array<string> = []
      const code = await runOaMcpCli(
        [
          "call",
          "openagents.drive.read_file",
          JSON.stringify({ mount_id: mount.mountId, file_id: "file_board_pdf", include_raw_base64: true }),
          "--save-file",
          savedPath
        ],
        {
          env: {
            OA_SANDBOX_GATEWAY_URL: "http://127.0.0.1:43199/local/gateway",
            OA_SANDBOX_GATEWAY_SECRET: "sec_test"
          },
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                results: [{ ok: true, path: "openagents.drive.read_file", value: readRaw }]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )) as unknown as typeof fetch,
          stdout: (s) => mcpOut.push(s),
          stderr: (s) => mcpErr.push(s)
        }
      )
      expect(code).toBe(0)
      expect(mcpErr.join("")).toBe("")
      const parsedOut = JSON.parse(mcpOut.join("")) as {
        results: Array<{ value: { content: string; savedTo: string; savedBytes: number } }>
      }
      expect(parsedOut.results[0]?.value.savedTo).toBe(savedPath)
      expect(parsedOut.results[0]?.value.savedBytes).toBe(pdfBuf.byteLength)
      expect(parsedOut.results[0]?.value.content).toContain("[saved to ")
      const diskBytes = await fs.readFile(savedPath)
      expect(diskBytes.equals(pdfBuf)).toBe(true)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("sets include_granted_scopes=false, marks expired on HTTP 400 invalid_grant, deduplicates concurrent refreshes, heals mounts on reconnect, and survives cross-instance PKCE state", async () => {
    let clockMs = 1_800_000_000_000
    let refreshCalls = 0
    let refreshMode: "ok" | "invalid_grant" = "ok"
    let tokenSeq = 0

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://oauth2.googleapis.com/token") {
        const body = String(init?.body ?? "")
        if (body.includes("grant_type=refresh_token")) {
          refreshCalls += 1
          await new Promise((r) => setTimeout(r, 15))
          if (refreshMode === "invalid_grant") {
            return new Response(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "Token has been expired or revoked.",
                error_subtype: "invalid_rapt"
              }),
              { status: 400, headers: { "content-type": "application/json" } }
            )
          }
          tokenSeq += 1
          return new Response(
            JSON.stringify({
              access_token: `ya29.refreshed_${tokenSeq}`,
              expires_in: 3600,
              token_type: "Bearer"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        tokenSeq += 1
        return new Response(
          JSON.stringify({
            access_token: `ya29.initial_${tokenSeq}`,
            refresh_token: `1//refresh_${tokenSeq}`,
            expires_in: 3600,
            token_type: "Bearer",
            scope: "https://www.googleapis.com/auth/drive openid email"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("googleapis.com/oauth2/v2/userinfo")) {
        return new Response(JSON.stringify({ email: "chris@openagents.com" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/drive/v3/files")) {
        return new Response(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ error: `unexpected ${url}` }), { status: 404 })
    }) as unknown as typeof fetch

    const sharedBackend = makeMemoryScopedConnectorBackend()
    const sharedKeyRing = buildProviderVaultKeyRingFromEnv({
      OA_PROVIDER_VAULT_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    })
    const svcA = ScopedConnectorService.makeMemory({
      backend: sharedBackend,
      keyRing: sharedKeyRing,
      fetchFn: mockFetch,
      nowMs: () => clockMs
    })
    const svcB = ScopedConnectorService.makeMemory({
      backend: sharedBackend,
      keyRing: sharedKeyRing,
      fetchFn: mockFetch,
      nowMs: () => clockMs
    })

    // 1. startOAuth must NOT send include_granted_scopes=true (prevents cloud-platform RAPT contamination)
    const started = await Effect.runPromise(
      svcA.startOAuth("acct_chris", "google_drive", {
        ownerScope: "account",
        accessMode: "read_write",
        returnTo: "/settings"
      })
    )
    const authUrl = new URL(started.authorizeUrl)
    expect(authUrl.searchParams.get("include_granted_scopes")).toBe("false")
    expect(authUrl.searchParams.get("access_type")).toBe("offline")
    expect(authUrl.searchParams.get("prompt")).toBe("consent")

    // 2. Callback landing on a different serverless instance (svcB) still succeeds via encrypted state
    const completed = await Effect.runPromise(
      svcB.completeOAuth({ state: started.state, code: "auth_code_cross_instance" })
    )
    const connId = completed.connection.connectionId
    expect(completed.connection.status).toBe("connected")

    // Replaying the same state on svcB fails closed
    const replayErr = await Effect.runPromise(
      svcB.completeOAuth({ state: started.state, code: "auth_code_cross_instance" }).pipe(Effect.flip)
    )
    expect(replayErr.code).toBe("oauth_state_mismatch")

    // Mount a folder on the connection
    const mount = await Effect.runPromise(
      svcB.upsertMount("acct_chris", "team", "team_grotto", {
        connectionId: connId,
        provider: "google_drive",
        alias: "cakbam",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_cakbam",
          rootFolderName: "Cakbam",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      })
    )

    // 3. Advance past access token expiry -> concurrent requests coalesce into a SINGLE refresh call
    clockMs += 3_600_000
    await Promise.all([
      Effect.runPromise(svcB.browseResources("acct_chris", connId)),
      Effect.runPromise(svcB.browseResources("acct_chris", connId)),
      Effect.runPromise(svcB.browseResources("acct_chris", connId))
    ])
    expect(refreshCalls).toBe(1)

    // 4. Advance past expiry again with Google returning HTTP 400 invalid_grant -> surfaces exact detail & marks status="expired"
    clockMs += 3_600_000
    refreshMode = "invalid_grant"
    const err = await Effect.runPromise(
      svcB.browseResources("acct_chris", connId).pipe(Effect.flip)
    )
    expect(err.status).toBe(401)
    expect(err.message).toContain("HTTP 400")
    expect(err.message).toContain("invalid_grant")
    expect(err.message).toContain("Token has been expired or revoked")

    const expiredConn = await Effect.runPromise(svcB.getConnection(connId))
    expect(expiredConn?.status).toBe("expired")
    expect(expiredConn?.lastError).toContain("invalid_grant")

    // 5. Reconnecting the same account reuses connId, resets status="connected", clears lastError, and heals existing mount in place
    refreshMode = "ok"
    const reStart = await Effect.runPromise(
      svcA.startOAuth("acct_chris", "google_drive", {
        ownerScope: "account",
        accessMode: "read_write"
      })
    )
    const reCompleted = await Effect.runPromise(
      svcB.completeOAuth({ state: reStart.state, code: "auth_code_reconnect" })
    )
    expect(reCompleted.connection.connectionId).toBe(connId)
    expect(reCompleted.connection.status).toBe("connected")
    expect(reCompleted.connection.lastError).toBeUndefined()
    expect(reCompleted.connection.mountCount).toBe(1)

    const healedMount = await Effect.runPromise(svcB.getMount(mount.mountId))
    expect(healedMount?.connectionId).toBe(connId)
    expect(healedMount?.liveToolsMounted).toBe(true)

    // 6. Convex mutation arg pickers strip _id and _creationTime so Convex validators never reject refreshed docs
    const mutatedCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
    const convexBackend = makeConvexScopedConnectorBackend({
      query: () => Effect.succeed(null),
      mutation: (fn: string, args: unknown) => {
        mutatedCalls.push({ fn, args: args as Record<string, unknown> })
        return Effect.succeed(args as never)
      }
    } as never)
    const rawConvexConn = {
      _id: "j57123",
      _creationTime: 123456,
      connectionId: connId,
      ownerScope: "account" as const,
      ownerId: "acct_chris",
      createdByAccountId: "acct_chris",
      provider: "google_drive" as const,
      authKind: "oauth2_pkce" as const,
      displayName: "Google Drive",
      accountLabel: "chris@openagents.com",
      grantedScopes: ["https://www.googleapis.com/auth/drive"],
      status: "connected" as const,
      tokenEnc: "v1:k1:a:b:c",
      keyVersion: "k1",
      connectedMs: 1000,
      updatedMs: 2000
    }
    const strippedConn = pickConnectionMutationArgs(rawConvexConn)
    expect("_id" in strippedConn).toBe(false)
    expect("_creationTime" in strippedConn).toBe(false)
    await Effect.runPromise(convexBackend.upsertConnection(rawConvexConn))
    expect(mutatedCalls[0]?.args["_id"]).toBeUndefined()
    expect(mutatedCalls[0]?.args["_creationTime"]).toBeUndefined()

    const strippedMount = pickMountMutationArgs({
      _id: "m57123",
      _creationTime: 123456,
      mountId: mount.mountId,
      targetScope: "team",
      targetId: "team_grotto",
      connectionId: connId,
      provider: "google_drive",
      alias: "cakbam",
      displayName: "Cakbam",
      visibility: "team",
      accessMode: "read_write",
      enabled: true,
      resourceFilterJson: "{}",
      createdByAccountId: "acct_chris",
      createdMs: 1000,
      updatedMs: 2000
    } as never)
    expect("_id" in strippedMount).toBe(false)
    expect("_creationTime" in strippedMount).toBe(false)
  })

  it("renders inline ConnectorActionCard inside MessageRow and starts 1-click Google Drive OAuth via uiFetch", async () => {
    const oauthStarts: Array<{ url: string; body: Record<string, unknown> }> = []
    setUiHttpTransport(
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes("/api/oauth-connections/google_drive/start")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
          oauthStarts.push({ url, body })
          return new Response(
            JSON.stringify({
              provider: "google_drive",
              authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=oa_sc_v1.mock",
              clientConfigured: true
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ error: `unexpected ${url}` }), { status: 404 })
      }) as typeof fetch
    )

    try {
      const assistantMsg = {
        id: "msg-kiki-drive",
        role: "assistant" as const,
        turn: 1,
        thinking: "",
        text: [
          "I checked your connected Google Drive mount (`Cakbam`, `mnt_72462c7412f5fac6313a`) and hit a live auth error:",
          "",
          "`OAuth token refresh failed for Google Drive (HTTP 400).`",
          "",
          "1. **Reconnect Google Drive** in OpenAgents settings (1-click OAuth refresh for `chris@openagents.com`)."
        ].join("\n"),
        tools: [],
        ending: "end_turn" as const,
        streaming: false
      }

      const Host = Html.component({
        name: "ConnectorCardRowHost",
        model: Schema.Struct({}),
        message: UiSchema.TaggedEnum({}),
        restore: false
      }).make({
        init: () => ({}),
        update: {},
        view: (h) => renderMessageRow(h, assistantMsg, { projectId: "7435540b-021d-4fd3-a4ee-073907892ad4" })
      })

      const ssr = await Effect.runPromise(HtmlServer.renderToHtml(Host, {}))
      expect(ssr.html).toContain("Reconnect Google Drive")
      expect(ssr.html).toContain("Open Connectors")
      expect(ssr.html).toContain("/teams?tab=connectors")
      expect(ssr.html).toContain("Cakbam (mnt_72462c7412f5fac6313a)")
      expect(ssr.html).toContain("chris@openagents.com")

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function*() {
            const play = yield* HtmlPlay.make(Host, {})
            yield* play.expect(Locator.testId("message-connector-action-msg-kiki-drive-0")).toExist()
            yield* play.expect(Locator.testId("connector-action-nav-google_drive")).toExist()
            yield* play.click(Locator.testId("connector-action-oauth-google_drive"))
            // Button is immediately replaced by the loading indicator and stays loading through redirect
            yield* play.expect(Locator.testId("connector-action-oauth-google_drive")).toBeAbsent()
            yield* play.expect(Locator.testId("connector-action-loading-google_drive")).toExist()
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
            yield* play.expect(Locator.testId("connector-action-oauth-google_drive")).toBeAbsent()
            yield* play.expect(Locator.testId("connector-action-loading-google_drive")).toExist()
            yield* play.expect(Locator.testId("connector-action-oauth-link-google_drive")).toExist()
          })
        ).pipe(Effect.provide(TestHost.layer()))
      )

      // Also verify live status check flips the card to Connected with zero URL query params
      setUiHttpTransport(
        (async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          if (url.includes("/api/oauth-connections?ownerScope=account")) {
            return new Response(
              JSON.stringify({
                connections: [
                  {
                    connectionId: "conn_live_1",
                    provider: "google_drive",
                    status: "connected",
                    accountLabel: "chris@openagents.com"
                  }
                ]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch
      )
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function*() {
            const play = yield* HtmlPlay.make(Host, {})
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
            yield* play.expect(Locator.testId("connector-action-status")).toHaveText("Connected")
            yield* play.expect(Locator.testId("connector-action-oauth-google_drive")).toBeAbsent()
          })
        ).pipe(Effect.provide(TestHost.layer()))
      )

      // Also verify user message author stacks above message text (not inline inside <p data-slot="message-text">)
      const userMsg = {
        id: "msg-user-try-again",
        role: "user" as const,
        turn: 2,
        thinking: "",
        text: "try again",
        author: { accountId: "acc_1", name: "Christopher David" },
        tools: [],
        ending: "end_turn" as const,
        streaming: false
      }
      const UserHost = Html.component({
        name: "UserAuthorRowHost",
        model: Schema.Struct({}),
        message: UiSchema.TaggedEnum({}),
        restore: false
      }).make({
        init: () => ({}),
        update: {},
        view: (h) => renderMessageRow(h, userMsg, { showUserAuthor: true })
      })
      const userSsr = await Effect.runPromise(HtmlServer.renderToHtml(UserHost, {}))
      expect(userSsr.html).toContain('data-slot="message-user-body"')
      expect(userSsr.html).toMatch(/<div[^>]*data-slot="message-author"[^>]*>Christopher David<\/div>/)
      expect(userSsr.html).toMatch(/<p[^>]*data-slot="message-text"[^>]*>try again<\/p>/)

      expect(oauthStarts).toHaveLength(1)
      expect(oauthStarts[0]?.body["ownerScope"]).toBe("account")
      expect(oauthStarts[0]?.body["accessMode"]).toBe("read_write")
      expect(oauthStarts[0]?.body["accountHint"]).toBe("chris@openagents.com")
    } finally {
      resetUiHttpTransportForTests()
    }
  })
})
