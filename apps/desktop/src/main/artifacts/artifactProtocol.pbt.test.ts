// Firm reason: 6 (Tear PBT suite for oa-artifact:// protocol URLs, CSP, and frame process isolation #14842).
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect } from "vitest"
import { ARTIFACT_HOST, ARTIFACT_PROTOCOL } from "../../shared/ipc.ts"
import {
  buildArtifactSandboxCsp,
  DesktopArtifactStore,
  formatArtifactPreviewUrl,
  serveArtifactProtocolRequest
} from "./artifactProtocol.ts"
import {
  compactCdpAccessibilityTree,
  verifyArtifactFrameProcessIsolation,
  type CdpAxNodeInput
} from "../security/artifactFrameAndTls.ts"

describe("Desktop artifact protocol & frame isolation (Tear PBT)", () => {
  let tmpWorkspace = ""
  let validArtifactRel = ""

  beforeAll(() => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "oa-artifact-pbt-"))
    const subDir = path.join(tmpWorkspace, ".context", "artifacts", "demo")
    fs.mkdirSync(subDir, { recursive: true })
    fs.writeFileSync(path.join(subDir, "index.html"), "<h1>ok</h1>", "utf8")
    fs.writeFileSync(path.join(tmpWorkspace, "secret.txt"), "top-secret", "utf8")
    validArtifactRel = "demo/index.html"
  })

  afterAll(() => {
    if (tmpWorkspace) {
      fs.rmSync(tmpWorkspace, { recursive: true, force: true })
    }
  })

  propTest(
    "formatArtifactPreviewUrl always produces a parseable oa-artifact:// URL with sanitized ID and >=1 version",
    property(
      gen.string({ minLength: 1, maxLength: 40 }),
      gen.oneOf(gen.constant(undefined), gen.int({ min: -50, max: 500 })),
      (artifactId, version) => {
        const formatted = formatArtifactPreviewUrl(artifactId, version)
        const parsed = new URL(formatted)
        expect(parsed.protocol).toBe(`${ARTIFACT_PROTOCOL}:`)
        expect(parsed.host).toBe(ARTIFACT_HOST)
        if (version !== undefined) {
          const v = Number.parseInt(parsed.searchParams.get("v") ?? "", 10)
          expect(v).toBeGreaterThanOrEqual(1)
          expect(v).toBe(Math.max(1, Math.floor(version)))
        } else {
          expect(parsed.searchParams.get("v")).toBeNull()
        }
      }
    )
  )

  propTest(
    "buildArtifactSandboxCsp always forbids external network, frames, workers, objects, base-uri, and forms",
    property(gen.bool(), (forMeta) => {
      const csp = buildArtifactSandboxCsp({ forMeta })
      expect(csp).toContain("default-src 'none'")
      expect(csp).toContain("connect-src 'none'")
      expect(csp).toContain("frame-src 'none'")
      expect(csp).toContain("worker-src 'none'")
      expect(csp).toContain("object-src 'none'")
      expect(csp).toContain("base-uri 'none'")
      expect(csp).toContain("form-action 'none'")
      if (forMeta) {
        expect(csp).not.toContain("frame-ancestors")
      } else {
        expect(csp).toContain("frame-ancestors ")
      }
    })
  )

  propTest(
    "serveArtifactProtocolRequest fails closed with 400/404 for malformed or non-artifact URLs",
    property(
      gen.oneOf(
        gen.string({ minLength: 0, maxLength: 32 }).map((s) => `not-a-url-${s}`),
        gen.string({ minLength: 1, maxLength: 24 }).map((s) => `https://evil.example/${encodeURIComponent(s)}`),
        gen.string({ minLength: 1, maxLength: 24 }).map((s) => `file:///${encodeURIComponent(s)}`),
        gen.string({ minLength: 1, maxLength: 24 }).map((s) => `${ARTIFACT_PROTOCOL}://wrong-host/${encodeURIComponent(s)}`),
        gen.string({ minLength: 1, maxLength: 24 }).map((s) => `${ARTIFACT_PROTOCOL}://${ARTIFACT_HOST}/missing-${encodeURIComponent(s)}`)
      ),
      (url) => {
        const emptyStore = new DesktopArtifactStore()
        const res = serveArtifactProtocolRequest(url, emptyStore)
        expect([400, 404]).toContain(res.status)
      }
    )
  )

  propTest(
    "verifyArtifactFrameProcessIsolation always refuses same-process, invalid PID, or path traversal escapes",
    property(
      gen.int({ min: 10, max: 50_000 }),
      gen.oneOf(
        gen.constant(0),
        gen.int({ min: -50_000, max: -1 }),
        gen.int({ min: 1, max: 50_000 })
      ),
      gen.oneOf(
        gen.constant("../../secret.txt"),
        gen.constant("../artifacts/../../secret.txt"),
        gen.constant("/etc/hosts"),
        gen.constant("demo/nonexistent.html"),
        gen.constant("demo/index.html")
      ),
      (appPid, delta, escape) => {
        const framePid = delta < 0 ? delta : appPid + delta
        const verdict = verifyArtifactFrameProcessIsolation({
          frameProcessId: framePid,
          appPageProcessId: appPid,
          workspaceDir: tmpWorkspace,
          artifactSubpath: escape
        })

        const pidValid = framePid > 0 && framePid !== appPid
        const pathValid = escape === validArtifactRel
        if (!pidValid || !pathValid) {
          expect(verdict.ok).toBe(false)
        } else {
          expect(verdict.ok).toBe(true)
          if (verdict.ok) {
            expect(verdict.canonicalFilePath.endsWith(path.join("demo", "index.html"))).toBe(true)
          }
        }
      }
    )
  )

  propTest(
    "compactCdpAccessibilityTree always respects maxBytes and assigns unique ref_N identifiers",
    property(
      gen.int({ min: 128, max: 4096 }),
      gen.array(
        gen.record({
          role: gen.oneOf(
            gen.constant("button"),
            gen.constant("link"),
            gen.constant("textbox"),
            gen.constant("heading"),
            gen.constant("generic"),
            gen.constant("StaticText")
          ),
          name: gen.string({ minLength: 0, maxLength: 80 }),
          ignored: gen.bool()
        }),
        { minLength: 0, maxLength: 40 }
      ),
      (maxBytes, nodes) => {
        const axNodes: CdpAxNodeInput[] = nodes.map((n, idx) => ({
          nodeId: `n_${idx}`,
          role: { value: n.role },
          name: { value: n.name },
          ignored: n.ignored,
          backendDOMNodeId: idx + 1
        }))
        const out = compactCdpAccessibilityTree(axNodes, { maxBytes })
        expect(out.byteLength).toBeLessThanOrEqual(maxBytes)
        const refKeys = Object.keys(out.refToBackendNodeId)
        expect(new Set(refKeys).size).toBe(refKeys.length)
        for (const k of refKeys) {
          expect(k).toMatch(/^ref_\d+$/)
        }
      }
    )
  )
})
