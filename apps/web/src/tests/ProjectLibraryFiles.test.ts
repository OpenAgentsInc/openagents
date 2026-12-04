// @vitest-environment happy-dom
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import {
  buildSandboxLibraryFiles,
  buildSandboxLibraryRelativePath,
  inferLibraryMimeType,
  isSafeLibraryRelativePath,
  isTextLibraryMimeType,
  materializeSandboxLibraryFiles,
  MAX_LIBRARY_UPLOAD_BYTES,
  MAX_SANDBOX_LIBRARY_FILE_BYTES,
  MAX_SANDBOX_LIBRARY_FILES,
  MAX_SANDBOX_LIBRARY_TOTAL_BYTES,
  parseSandboxLibraryFilesPayload,
  planSandboxLibraryWrites,
  sanitizeLibrarySegment,
  type SandboxLibraryFile
} from "@openagentsinc/shared/project-library-files.ts"
import {
  LibraryFilePicker,
  type SelectedLibraryFile
} from "@openagentsinc/ui/primitives"

const nodeFsAdapter = {
  sep: path.sep,
  resolve: path.resolve,
  dirname: path.dirname,
  mkdirSync: fs.mkdirSync,
  writeFileSync: fs.writeFileSync
} as const

describe("Shared Project Library file utilities", () => {
  it("exposes expected upload and sandbox materialization limits", () => {
    assert.strictEqual(MAX_LIBRARY_UPLOAD_BYTES, 10 * 1024 * 1024)
    assert.strictEqual(MAX_SANDBOX_LIBRARY_FILES, 32)
    assert.strictEqual(MAX_SANDBOX_LIBRARY_TOTAL_BYTES, 256 * 1024)
    assert.strictEqual(MAX_SANDBOX_LIBRARY_FILE_BYTES, 48 * 1024)
  })

  it("classifies text vs binary MIME types and extensions accurately", () => {
    assert.isTrue(isTextLibraryMimeType("text/markdown"))
    assert.isTrue(isTextLibraryMimeType("text/plain; charset=utf-8"))
    assert.isTrue(isTextLibraryMimeType("application/json"))
    assert.isTrue(isTextLibraryMimeType("application/xml"))
    assert.isTrue(isTextLibraryMimeType("application/yaml"))
    assert.isTrue(isTextLibraryMimeType("application/toml"))
    assert.isTrue(isTextLibraryMimeType("application/javascript"))
    assert.isTrue(isTextLibraryMimeType("application/typescript"))
    assert.isTrue(isTextLibraryMimeType("application/octet-stream", "kernel.coax"))
    assert.isTrue(isTextLibraryMimeType("video/mp2t", "router.ts"))
    assert.isTrue(isTextLibraryMimeType("", "schema.sql"))
    assert.isTrue(isTextLibraryMimeType("", "diagram.svg"))
    assert.isTrue(isTextLibraryMimeType("", "worker.rs"))

    assert.isFalse(isTextLibraryMimeType("application/pdf", "report.pdf"))
    assert.isFalse(isTextLibraryMimeType("image/png", "mockup.png"))
    assert.isFalse(isTextLibraryMimeType("application/zip", "bundle.zip"))
    assert.isFalse(isTextLibraryMimeType("application/octet-stream", "weights.bin"))
    assert.isFalse(isTextLibraryMimeType(""))
  })

  it("infers MIME types from extensions with fallback support", () => {
    assert.strictEqual(inferLibraryMimeType("architecture.md"), "text/markdown")
    assert.strictEqual(inferLibraryMimeType("config.yaml"), "application/yaml")
    assert.strictEqual(inferLibraryMimeType("app.ts", "video/mp2t"), "application/typescript")
    assert.strictEqual(inferLibraryMimeType("spec.pdf"), "application/pdf")
    assert.strictEqual(inferLibraryMimeType("README", "text/plain; charset=utf-8"), "text/plain")
    assert.strictEqual(inferLibraryMimeType("mystery.bin"), "application/octet-stream")
  })

  it("sanitizes path segments and strips traversal, separators, leading dots, and control chars", () => {
    assert.strictEqual(sanitizeLibrarySegment("Uploads", "General"), "Uploads")
    assert.strictEqual(sanitizeLibrarySegment("Architecture Docs", "General"), "Architecture-Docs")
    assert.strictEqual(sanitizeLibrarySegment("../../etc/passwd", "doc"), "etc-passwd")
    assert.strictEqual(sanitizeLibrarySegment("..\\..\\windows\\system32", "doc"), "windows-system32")
    assert.strictEqual(sanitizeLibrarySegment(".env.local", "doc"), "env.local")
    assert.strictEqual(sanitizeLibrarySegment("hello (v2).md", "doc"), "hello-v2.md")
    assert.strictEqual(sanitizeLibrarySegment("a..b.txt", "doc"), "a-b.txt")
    assert.strictEqual(sanitizeLibrarySegment("a.-.b.txt", "doc"), "a-b.txt")
    assert.strictEqual(sanitizeLibrarySegment("bad\x00name\r\n.txt", "doc"), "badname.txt")
    assert.strictEqual(sanitizeLibrarySegment("...", "General"), "General")
    assert.strictEqual(sanitizeLibrarySegment("", "General"), "General")
    assert.strictEqual(sanitizeLibrarySegment("node_modules", "General"), "node-modules")
  })

  it("builds safe 2-segment relative paths from folder, fileName, title, and mimeType", () => {
    assert.strictEqual(
      buildSandboxLibraryRelativePath({
        folder: "Uploads",
        title: "Architecture Spec",
        fileName: "architecture-spec.md",
        mimeType: "text/markdown"
      }),
      "Uploads/architecture-spec.md"
    )
    assert.strictEqual(
      buildSandboxLibraryRelativePath({
        folder: "Artifacts",
        title: "Q4 Audit",
        mimeType: "text/markdown"
      }),
      "Artifacts/q4-audit.md"
    )
    assert.strictEqual(
      buildSandboxLibraryRelativePath({
        folder: "../../evil",
        title: "Secret",
        fileName: "C:\\fakepath\\../../etc/passwd",
        mimeType: "text/plain"
      }),
      "evil/passwd.txt"
    )
    const built = buildSandboxLibraryRelativePath({
      folder: "",
      title: "Metrics Export",
      mimeType: "application/json"
    })
    assert.strictEqual(built, "General/metrics-export.json")
    assert.isTrue(isSafeLibraryRelativePath(built))
    assert.strictEqual(built.split("/").length, 2)
  })

  it("prioritizes pinned items then newest, skips binary/empty, deduplicates names, and enforces caps", () => {
    const oversized = "x".repeat(MAX_SANDBOX_LIBRARY_FILE_BYTES + 10_000)
    const items = buildSandboxLibraryFiles([
      {
        title: "Old Unpinned",
        folder: "Uploads",
        fileName: "spec.md",
        content: "old unpinned",
        mimeType: "text/markdown",
        pinned: false,
        updatedAtMs: 100
      },
      {
        title: "New Unpinned",
        folder: "Uploads",
        fileName: "spec.md",
        content: "new unpinned",
        mimeType: "text/markdown",
        pinned: false,
        updatedAtMs: 300
      },
      {
        title: "Pinned Spec",
        folder: "Uploads",
        fileName: "spec.md",
        content: "pinned content",
        mimeType: "text/markdown",
        pinned: true,
        updatedAtMs: 50
      },
      {
        title: "Binary PDF",
        folder: "Uploads",
        fileName: "deck.pdf",
        content: "%PDF-1.7",
        mimeType: "application/pdf",
        pinned: true,
        updatedAtMs: 500
      },
      {
        title: "Empty Note",
        folder: "Notes",
        content: "   \n  ",
        mimeType: "text/plain",
        updatedAtMs: 500
      },
      {
        title: "Large Spec",
        folder: "Specs",
        fileName: "large.md",
        content: oversized,
        mimeType: "text/markdown",
        updatedAtMs: 200
      }
    ])

    assert.strictEqual(items.length, 4)
    assert.strictEqual(items[0]?.title, "Pinned Spec")
    assert.strictEqual(items[0]?.relativePath, "Uploads/spec.md")
    assert.strictEqual(items[1]?.title, "New Unpinned")
    assert.strictEqual(items[1]?.relativePath, "Uploads/spec-2.md")
    assert.strictEqual(items[2]?.title, "Large Spec")
    assert.isTrue(
      new TextEncoder().encode(items[2]?.content ?? "").byteLength <= MAX_SANDBOX_LIBRARY_FILE_BYTES
    )
    assert.strictEqual(items[3]?.title, "Old Unpinned")
    assert.strictEqual(items[3]?.relativePath, "Uploads/spec-3.md")

    // Extracted PDF text (not raw %PDF- or Binary file placeholder) IS materialized as .extracted.md
    const withExtractedPdf = buildSandboxLibraryFiles([
      {
        title: "Board Deck",
        folder: "Uploads",
        fileName: "board_dec1.pdf",
        content: "--- Page 1 ---\nGraphene Grotto Board",
        mimeType: "application/pdf",
        pinned: true,
        updatedAtMs: 600
      },
      {
        title: "Placeholder PDF",
        folder: "Uploads",
        fileName: "locked.pdf",
        content: "Binary file: locked.pdf (application/pdf, 12,000 bytes)",
        mimeType: "application/pdf",
        pinned: true,
        updatedAtMs: 500
      }
    ])
    assert.strictEqual(withExtractedPdf.length, 1)
    assert.strictEqual(withExtractedPdf[0]?.relativePath, "Uploads/board_dec1.extracted.md")
    assert.isTrue(withExtractedPdf[0]?.content.includes("Graphene Grotto Board"))
  })

  it("enforces MAX_SANDBOX_LIBRARY_FILES and MAX_SANDBOX_LIBRARY_TOTAL_BYTES", () => {
    const manyItems = Array.from({ length: MAX_SANDBOX_LIBRARY_FILES + 10 }, (_, idx) => ({
      title: `Doc ${idx}`,
      folder: "Uploads",
      content: `hello ${idx}`,
      mimeType: "text/plain",
      updatedAtMs: 1000 + idx
    }))
    const builtMany = buildSandboxLibraryFiles(manyItems)
    assert.strictEqual(builtMany.length, MAX_SANDBOX_LIBRARY_FILES)

    const chunk40k = "a".repeat(40 * 1024)
    const heavyItems = Array.from({ length: 10 }, (_, idx) => ({
      title: `Heavy ${idx}`,
      folder: "Specs",
      content: chunk40k,
      mimeType: "text/markdown",
      updatedAtMs: 2000 + idx
    }))
    const builtHeavy = buildSandboxLibraryFiles(heavyItems)
    // 6 * 40 KB = 240 KB <= 256 KB; 7th would be 280 KB > 256 KB
    assert.strictEqual(builtHeavy.length, 6)
    const totalBytes = builtHeavy.reduce(
      (sum, f) => sum + new TextEncoder().encode(f.content).byteLength,
      0
    )
    assert.isTrue(totalBytes <= MAX_SANDBOX_LIBRARY_TOTAL_BYTES)
  })

  it("strictly rejects traversal attacks, reserved paths, and oversize payloads in parseSandboxLibraryFilesPayload", () => {
    const maliciousPayload = [
      { relativePath: "../../etc/passwd", content: "root:x:0:0", title: "x", folder: "x", mimeType: "text/plain" },
      { relativePath: "Uploads/../../etc/passwd", content: "nope", title: "x", folder: "x", mimeType: "text/plain" },
      { relativePath: "/etc/shadow", content: "nope", title: "x", folder: "x", mimeType: "text/plain" },
      { relativePath: "Uploads\\evil.md", content: "nope", title: "x", folder: "x", mimeType: "text/plain" },
      { relativePath: "Uploads/null\x00byte.md", content: "nope", title: "x", folder: "x", mimeType: "text/plain" },
      { relativePath: "INDEX.md", content: "spoofed index", title: "x", folder: "x", mimeType: "text/markdown" },
      { relativePath: "index.md", content: "spoofed index", title: "x", folder: "x", mimeType: "text/markdown" },
      { relativePath: ".git/config", content: "nope", title: "x", folder: "x", mimeType: "text/plain" },
      { relativePath: "node_modules/pkg.js", content: "nope", title: "x", folder: "x", mimeType: "application/javascript" },
      {
        relativePath: "Uploads/too-big.md",
        content: "b".repeat(MAX_SANDBOX_LIBRARY_FILE_BYTES + 1),
        title: "Too Big",
        folder: "Uploads",
        mimeType: "text/markdown"
      },
      {
        relativePath: "Uploads/legit.md",
        content: "# Legitimate Doc\n",
        title: "Legitimate Doc",
        folder: "Uploads",
        mimeType: "text/markdown",
        pinned: true
      },
      {
        relativePath: "uploads/LEGIT.md",
        content: "case-insensitive duplicate",
        title: "Dup",
        folder: "Uploads",
        mimeType: "text/markdown"
      }
    ]

    const parsed = parseSandboxLibraryFilesPayload(maliciousPayload)
    assert.strictEqual(parsed.length, 1)
    assert.strictEqual(parsed[0]?.relativePath, "Uploads/legit.md")
    assert.strictEqual(parsed[0]?.pinned, true)
    assert.deepStrictEqual(parseSandboxLibraryFilesPayload("not-an-array"), [])
  })

  it("generates INDEX.md in planSandboxLibraryWrites and materializes files safely into a real temp dir", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-project-library-test-"))
    try {
      const files: ReadonlyArray<SandboxLibraryFile> = [
        {
          relativePath: "Uploads/architecture-spec.md",
          content: "# Architecture\n\nCoax worker + sandbox bridge.\n",
          title: "Architecture | Spec",
          folder: "Uploads",
          mimeType: "text/markdown",
          pinned: true
        },
        {
          relativePath: "Artifacts/q4-audit.md",
          content: "All checks passed.\n",
          title: "Q4 Audit",
          folder: "Artifacts",
          mimeType: "text/markdown"
        },
        // Attempt traversal even if caller bypassed parseSandboxLibraryFilesPayload
        {
          relativePath: "../../escaped.txt",
          content: "should never be written",
          title: "Escape",
          folder: "Evil",
          mimeType: "text/plain"
        }
      ]

      const plan = planSandboxLibraryWrites(files)
      assert.strictEqual(plan.includedFiles.length, 2)
      assert.strictEqual(plan.skippedCount, 1)
      assert.strictEqual(plan.writes.length, 3)
      assert.strictEqual(plan.writes[2]?.relativePath, "INDEX.md")
      assert.isTrue(plan.indexMarkdown.includes("[Pinned] Architecture \\| Spec"))
      assert.isTrue(plan.indexMarkdown.includes("`.library/Uploads/architecture-spec.md`"))
      assert.isTrue(plan.indexMarkdown.includes("`.library/Artifacts/q4-audit.md`"))

      const result = materializeSandboxLibraryFiles(tmpDir, files, nodeFsAdapter)
      assert.strictEqual(result.skippedCount, 1)
      assert.deepStrictEqual(result.writtenPaths, [
        "Uploads/architecture-spec.md",
        "Artifacts/q4-audit.md",
        "INDEX.md"
      ])

      const archOnDisk = fs.readFileSync(
        path.join(tmpDir, ".library", "Uploads", "architecture-spec.md"),
        "utf8"
      )
      assert.strictEqual(archOnDisk, "# Architecture\n\nCoax worker + sandbox bridge.\n")

      const auditOnDisk = fs.readFileSync(
        path.join(tmpDir, ".library", "Artifacts", "q4-audit.md"),
        "utf8"
      )
      assert.strictEqual(auditOnDisk, "All checks passed.\n")

      const indexOnDisk = fs.readFileSync(path.join(tmpDir, ".library", "INDEX.md"), "utf8")
      assert.strictEqual(indexOnDisk, plan.indexMarkdown)

      assert.isFalse(fs.existsSync(path.resolve(tmpDir, ".library", "../../escaped.txt")))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it.effect("renders LibraryFilePicker in @effect/ui and emits selected file metadata unless disabled", () =>
    Effect.gen(function*() {
      const captured: Array<SelectedLibraryFile> = []

      const HarnessProps = Schema.Struct({
        disabled: Schema.optional(Schema.Boolean)
      })
      const HarnessModel = Schema.Struct({
        lastName: Schema.String,
        lastMime: Schema.String,
        lastSize: Schema.Number
      })
      const HarnessMessage = UiSchema.TaggedEnum({
        PickedFile: {
          name: Schema.String,
          mimeType: Schema.String,
          size: Schema.Number
        }
      })

      const PickerHarness = Html.component({
        name: "PickerHarness",
        props: HarnessProps,
        model: HarnessModel,
        message: HarnessMessage
      }).make({
        init: () => ({ lastName: "", lastMime: "", lastSize: 0 }),
        update: {
          PickedFile: ($, { name, mimeType, size }) =>
            $.evolve({ lastName: name, lastMime: mimeType, lastSize: size })
        },
        view: (h, model) =>
          h.div.children(
            LibraryFilePicker(h, {
              label: "Upload doc",
              accept: ".md,.txt,.pdf",
              disabled: h.props.disabled,
              testId: "library-file-picker",
              onFileSelected: (selected) => {
                captured.push(selected)
                return HarnessMessage.PickedFile({
                  name: selected.name,
                  mimeType: selected.mimeType,
                  size: selected.size
                })
              }
            }),
            h.span.attrs({ "data-testid": "picked-summary" }).children(
              `${model.lastName}|${model.lastMime}|${model.lastSize}`
            )
          )
      })

      const mdFile = new File(["# Hello\n"], "architecture.md", { type: "" })
      const enabledScene = yield* HtmlScene.make(PickerHarness, {})
      enabledScene
        .change(HtmlLocator.label("Upload doc"), { files: [mdFile] })
        .expect(Locator.testId("picked-summary"))
        .toHaveText("architecture.md|text/markdown|8")
      assert.strictEqual(captured.length, 1)
      assert.strictEqual(captured[0]?.file, mdFile)

      const disabledScene = yield* HtmlScene.make(PickerHarness, { disabled: true })
      disabledScene
        .expect(Locator.testId("library-file-picker"))
        .toHaveAttribute("data-disabled", "")
        .expect(Locator.testId("library-file-picker"))
        .toHaveAttribute("aria-disabled", "true")
        .expect(Locator.testId("picked-summary"))
        .toHaveText("||0")
    })
  )
})
