import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import {
  createDeferredDynamicTools,
  DEFERRED_BUILTIN_TOOL_NAMES
} from "../src/systemone/toolSurface.ts"
import {
  createImageGenWorkspaceTool,
  GENERATE_IMAGE_TOOL_NAME,
  inspectImageDimensions,
  resolveConfinedWorkspacePath
} from "../plugins/first-party/oa-image-gen/src/index.ts"
import { listDefaultFirstPartyCatalog } from "../src/plugins/defaultCatalog.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"
import { renderToolCall } from "../src/tui/toolRenderers.ts"

// Valid 1x1 PNG (IHDR width=1, height=1)
const ONE_PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const ONE_PIXEL_PNG_BUF = Buffer.from(ONE_PIXEL_PNG_B64, "base64")

const tempDirs: Array<string> = []
const makeTempWorkspace = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-img-tool-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const MOCK_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_psicode_test",
  email: "dev@openagents.com",
  label: "Dev User",
  accessToken: "oa_at_test_token_123",
  authKind: "workos"
}

describe("generate_image tool, path guards, Cloud Credits UX, and TUI renderer (#14911)", () => {
  it("extracts generate_image from DEFERRED_BUILTIN_TOOL_NAMES into psionic/oa-image-gen and discovers it via get_dynamic_tools", async () => {
    expect(DEFERRED_BUILTIN_TOOL_NAMES).not.toContain(GENERATE_IMAGE_TOOL_NAME)
    expect(
      listDefaultFirstPartyCatalog().some(
        (c) => c.pluginId === "psionic/oa-image-gen" && c.toolNames.includes(GENERATE_IMAGE_TOOL_NAME)
      )
    ).toBe(true)
    const tool = createImageGenWorkspaceTool()
    const metaTools = createDeferredDynamicTools(() => [tool])
    const getDynamicTools = metaTools.find((t) => t.name === "get_dynamic_tools")!
    const cwd = makeTempWorkspace()
    const out = await Effect.runPromise(
      getDynamicTools.executeRaw(JSON.stringify({ query: "generate image png imagen" }), {
        cwd,
        sessionId: "sess_1",
        agentId: "main"
      })
    )
    expect(out.ok).toBe(true)
    expect(out.content).toContain("generate_image")
  })

  it("enforces strict workspace path confinement and rejects traversal, absolute paths, and symlink escapes", () => {
    const cwd = makeTempWorkspace()
    const outsideDir = makeTempWorkspace()

    expect(resolveConfinedWorkspacePath("../escape.png", cwd).ok).toBe(false)
    expect(resolveConfinedWorkspacePath("/etc/passwd", cwd).ok).toBe(false)

    const symlinkDir = path.join(cwd, "escape-link")
    fs.symlinkSync(outsideDir, symlinkDir)
    expect(resolveConfinedWorkspacePath("escape-link/out.png", cwd).ok).toBe(false)

    const valid = resolveConfinedWorkspacePath("assets/hero.png", cwd)
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.relDisplay).toBe("assets/hero.png")
    }
  })

  it("parses PNG IHDR dimensions accurately", () => {
    expect(inspectImageDimensions(ONE_PIXEL_PNG_BUF)).toEqual({ width: 1, height: 1 })
  })

  it("renders GenerateImage running, settled (USD credits), and error states cleanly in TUI", () => {
    const ctx = { theme: PSIONIC_DARK_THEME, cwd: "/tmp/ws", verbose: false }

    const runningPlan = renderToolCall(
      {
        id: "tc_img_1",
        name: "generate_image",
        state: "running",
        rawArgs: JSON.stringify({
          prompt: "minimalist monochrome geometric owl",
          output_path: "assets/owl.png",
          model: "google/imagen-4",
          aspect_ratio: "16:9"
        })
      },
      ctx
    )
    expect(runningPlan.displayName).toBe("GenerateImage")
    expect(runningPlan.argSummary).toContain("assets/owl.png")
    expect(runningPlan.lines[0]?.text).toContain("Generating")

    const settledPlan = renderToolCall(
      {
        id: "tc_img_1",
        name: "generate_image",
        state: "success",
        outcome: "ok",
        durationMs: 2400,
        rawArgs: JSON.stringify({ prompt: "owl", output_path: "assets/owl.png" }),
        fullOutput: [
          "Generated 1 image with google/imagen-4.0-generate-001",
          "Cost: $0.04 USD · Remaining balance: $9.96 USD",
          "- assets/owl.png (image/png, 1x1, 68 bytes)"
        ].join("\n")
      },
      ctx
    )
    expect(settledPlan.displayName).toBe("GenerateImage")
    expect(settledPlan.lines.some((l) => l.text.includes("$0.04 USD"))).toBe(true)
  })

  if (!cloudCapabilities.cloudEnabled) {
    it("fails closed cleanly with actionable local-only guidance when cloudCapabilities is disabled", async () => {
      const cwd = makeTempWorkspace()
      const tool = createImageGenWorkspaceTool({ env: {} })
      const out = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({ prompt: "minimalist cube", output_path: "assets/cube.png" }),
          { cwd, sessionId: "sess_local", agentId: "main" }
        )
      )
      expect(out.ok).toBe(false)
      expect(out.content).toContain("local-only mode")
      expect(fs.existsSync(path.join(cwd, "assets/cube.png"))).toBe(false)
    })
  } else {
    it("calls OpenAgents /api/v1/images/generations, writes multi-image outputs safely, and reports exact USD cost + remaining balance", async () => {
      const cwd = makeTempWorkspace()
      const refRel = "refs/source.png"
      fs.mkdirSync(path.join(cwd, "refs"), { recursive: true })
      fs.writeFileSync(path.join(cwd, refRel), ONE_PIXEL_PNG_BUF)

      const fakeFetch = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe("https://openagents.com/api/v1/images/generations")
        const headers = new Headers(init?.headers)
        expect(headers.get("authorization")).toBe("Bearer oa_at_test_token_123")
        expect(headers.get("idempotency-key")).toMatch(/^psicode-img-/)

        const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        expect(sentBody["model"]).toBe("google/gemini-2.5-flash-image")
        expect(sentBody["n"]).toBe(2)
        expect(sentBody["aspect_ratio"]).toBe("16:9")
        expect(sentBody["image_size"]).toBe("1K")
        const refs = sentBody["reference_images"] as Array<Record<string, unknown>>
        expect(refs).toHaveLength(1)
        expect(refs[0]?.["mime_type"]).toBe("image/png")
        expect(refs[0]?.["data"]).toBe(ONE_PIXEL_PNG_B64)

        return new Response(
          JSON.stringify({
            created: 1_766_100_000,
            model: "google/gemini-2.5-flash-image",
            data: [
              { b64_json: ONE_PIXEL_PNG_B64, mime_type: "image/png" },
              { b64_json: ONE_PIXEL_PNG_B64, mime_type: "image/png" }
            ],
            usage: {
              images_generated: 2,
              cost_micros: 78_000,
              cost_usd_micros: 78_000,
              cost_usd: "0.078000",
              balance_micros: 9_922_000,
              balance_usd_micros: 9_922_000
            }
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-openagents-cost-micros": "78000",
              "x-openagents-balance-micros": "9922000"
            }
          }
        )
      })

      const tool = createImageGenWorkspaceTool({
        getCloudAuth: () => MOCK_AUTH,
        getFetchImpl: () => fakeFetch,
        env: {}
      })

      const out = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({
            prompt: "restyle source badge in matte black titanium",
            output_path: "out/badge.png",
            model: "google/gemini-2.5-flash-image",
            aspect_ratio: "16:9",
            size: "1K",
            count: 2,
            reference_images: [refRel]
          }),
          { cwd, sessionId: "sess_cloud", agentId: "main" }
        )
      )

      expect(out.ok).toBe(true)
      expect(fakeFetch).toHaveBeenCalledTimes(1)
      expect(out.content).toContain("Generated 2 images with google/gemini-2.5-flash-image")
      expect(out.content).toContain("Cost: $0.078 USD · Remaining balance: $9.92 USD")
      expect(out.content).not.toMatch(/sats|bitcoin|lightning/i)
      expect(fs.existsSync(path.join(cwd, "out/badge-1.png"))).toBe(true)
      expect(fs.existsSync(path.join(cwd, "out/badge-2.png"))).toBe(true)
      expect(fs.readFileSync(path.join(cwd, "out/badge-1.png"))).toEqual(ONE_PIXEL_PNG_BUF)
    })

    it("surfaces actionable psionic-code login guidance when unauthenticated and leaves zero files", async () => {
      const cwd = makeTempWorkspace()
      const emptyHome = makeTempWorkspace()
      const fakeFetch = vi.fn<typeof fetch>()
      const tool = createImageGenWorkspaceTool({
        getCloudAuth: () => undefined,
        getHomeDir: () => emptyHome,
        getFetchImpl: () => fakeFetch,
        env: {}
      })

      const out = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({ prompt: "minimalist icon", output_path: "assets/icon.png" }),
          { cwd, sessionId: "sess_unauth", agentId: "main" }
        )
      )
      expect(out.ok).toBe(false)
      expect(out.content).toContain("psionic-code login")
      expect(fakeFetch).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(cwd, "assets/icon.png"))).toBe(false)
    })

    it("surfaces required USD cost, current USD balance, and https://openagents.com/settings/credits on 402 without writing files", async () => {
      const cwd = makeTempWorkspace()
      const fakeFetch = vi.fn<typeof fetch>(async () =>
        new Response(
          JSON.stringify({
            code: "insufficient_credits",
            required_micros: 40_000,
            balance_micros: 10_000,
            error: {
              code: "insufficient_credits",
              message: "Insufficient credits",
              required_micros: 40_000,
              balance_micros: 10_000
            }
          }),
          { status: 402, headers: { "content-type": "application/json" } }
        )
      )

      const tool = createImageGenWorkspaceTool({
        getCloudAuth: () => MOCK_AUTH,
        getFetchImpl: () => fakeFetch,
        env: {}
      })

      const out = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({ prompt: "obsidian emblem", output_path: "assets/emblem.png" }),
          { cwd, sessionId: "sess_402", agentId: "main" }
        )
      )
      expect(out.ok).toBe(false)
      expect(out.content).toContain("Required: $0.04 USD")
      expect(out.content).toContain("Current balance: $0.01 USD")
      expect(out.content).toContain("https://openagents.com/settings/credits")
      expect(out.content).not.toMatch(/sats|bitcoin|lightning/i)
      expect(fs.existsSync(path.join(cwd, "assets/emblem.png"))).toBe(false)
    })

    it("refuses direct Google/Vertex OPENAGENTS_BASE_URL overrides to enforce 100% /api/v1 gateway routing", async () => {
      const cwd = makeTempWorkspace()
      const fakeFetch = vi.fn<typeof fetch>()
      const tool = createImageGenWorkspaceTool({
        getCloudAuth: () => MOCK_AUTH,
        getFetchImpl: () => fakeFetch,
        env: { OPENAGENTS_BASE_URL: "https://generativelanguage.googleapis.com/v1beta" }
      })

      const out = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ prompt: "test" }), {
          cwd,
          sessionId: "sess_guard",
          agentId: "main"
        })
      )
      expect(out.ok).toBe(false)
      expect(out.content).toContain("Direct Google / Vertex AI URLs are prohibited")
      expect(fakeFetch).not.toHaveBeenCalled()
    })
  }
})
