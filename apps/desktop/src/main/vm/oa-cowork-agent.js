// Firm reason: 6 (QuickJS guest OpenCode tool agent inside Cowork Linux micro-VM #14270)
import * as os from "os"
import * as std from "std"

const MOUNT_ROOT = "/workspace"

function normalizePosixPath(rawPath, baseDir = MOUNT_ROOT) {
  const str = typeof rawPath === "string" && rawPath.trim().length > 0 ? rawPath.trim() : baseDir
  const joined = str.startsWith("/") ? str : `${baseDir}/${str}`
  const parts = joined.split("/")
  const stack = []
  for (const part of parts) {
    if (!part || part === ".") continue
    if (part === "..") {
      stack.pop()
    } else {
      stack.push(part)
    }
  }
  const resolved = `/${stack.join("/")}`
  if (resolved !== MOUNT_ROOT && !resolved.startsWith(`${MOUNT_ROOT}/`)) {
    throw new Error(`Refused: guest path "${rawPath}" escapes "${MOUNT_ROOT}".`)
  }
  return resolved
}

function ensureParentDirs(absFilePath) {
  const idx = absFilePath.lastIndexOf("/")
  if (idx <= 0) return
  const dir = absFilePath.slice(0, idx)
  const segments = dir.split("/").filter(Boolean)
  let cur = ""
  for (const seg of segments) {
    cur += `/${seg}`
    const [, err] = os.stat(cur)
    if (err !== 0) {
      os.mkdir(cur, 0o755)
    }
  }
}

function runShellCommand(command, cwd) {
  const pipes = os.pipe()
  if (!pipes) {
    throw new Error("Failed to allocate guest shell pipe.")
  }
  const [readFd, writeFd] = pipes
  const pid = os.exec(["/bin/sh", "-c", command], {
    block: false,
    usePath: true,
    cwd,
    stdout: writeFd,
    stderr: writeFd
  })
  os.close(writeFd)

  const chunks = []
  const buf = new Uint8Array(16384)
  for (;;) {
    const n = os.read(readFd, buf.buffer, 0, buf.byteLength)
    if (n <= 0) break
    chunks.push(buf.slice(0, n))
  }
  os.close(readFd)

  const [, status] = os.waitpid(pid, 0)
  const sig = status & 0x7f
  const exitCode = sig === 0 ? (status >> 8) & 0xff : 128 + sig

  let total = 0
  for (const c of chunks) total += c.byteLength
  const merged = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    merged.set(c, off)
    off += c.byteLength
  }

  // Decode UTF-8 losslessly via temp in-memory or UTF-8 decoder
  let text = ""
  let i = 0
  while (i < merged.length) {
    const b0 = merged[i]
    if (b0 < 0x80) {
      text += String.fromCharCode(b0)
      i += 1
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < merged.length) {
      const cp = ((b0 & 0x1f) << 6) | (merged[i + 1] & 0x3f)
      text += String.fromCharCode(cp)
      i += 2
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < merged.length) {
      const cp = ((b0 & 0x0f) << 12) | ((merged[i + 1] & 0x3f) << 6) | (merged[i + 2] & 0x3f)
      text += String.fromCharCode(cp)
      i += 3
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < merged.length) {
      const cp =
        ((b0 & 0x07) << 18) |
        ((merged[i + 1] & 0x3f) << 12) |
        ((merged[i + 2] & 0x3f) << 6) |
        (merged[i + 3] & 0x3f)
      text += String.fromCodePoint(cp)
      i += 4
    } else {
      text += "\ufffd"
      i += 1
    }
  }
  return { exitCode, output: text }
}

function globToRegExp(pattern) {
  let re = "^"
  let i = 0
  while (i < pattern.length) {
    const c = pattern[i]
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?"
          i += 3
          continue
        }
        re += ".*"
        i += 2
        continue
      }
      re += "[^/]*"
      i += 1
      continue
    }
    if (c === "?") {
      re += "[^/]"
      i += 1
      continue
    }
    if ("\\.^$+()[]{}|".includes(c)) {
      re += `\\${c}`
    } else {
      re += c
    }
    i += 1
  }
  re += "$"
  return new RegExp(re)
}

function walkWorkspaceFiles(dir, out = []) {
  const [entries, err] = os.readdir(dir)
  if (err !== 0 || !Array.isArray(entries)) return out
  entries.sort()
  for (const name of entries) {
    if (name === "." || name === ".." || name === ".git" || name === "node_modules") continue
    const child = `${dir}/${name}`
    const [st, stErr] = os.stat(child)
    if (stErr !== 0 || !st) continue
    if ((st.mode & os.S_IFMT) === os.S_IFDIR) {
      walkWorkspaceFiles(child, out)
    } else if ((st.mode & os.S_IFMT) === os.S_IFREG) {
      out.push(child)
    }
  }
  return out
}

function resolveInputPath(input) {
  const raw = input.filePath ?? input.file_path ?? input.path ?? MOUNT_ROOT
  return normalizePosixPath(String(raw), MOUNT_ROOT)
}

function handleToolInvoke(req) {
  const input = req.input && typeof req.input === "object" ? req.input : {}
  const tool = String(req.tool || "")

  if (tool === "shell") {
    const cmd = String(input.command ?? "")
    const cwd = normalizePosixPath(String(input.workdir ?? input.cwd ?? MOUNT_ROOT), MOUNT_ROOT)
    const { exitCode, output } = runShellCommand(cmd, cwd)
    return {
      id: req.id,
      type: "tool.result",
      ok: exitCode === 0,
      exitCode,
      output,
      ...(exitCode !== 0 ? { error: `Shell command exited with code ${exitCode}` } : {})
    }
  }

  if (tool === "read") {
    const target = resolveInputPath(input)
    const content = std.loadFile(target)
    if (content === null) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: `ENOENT: File not found inside Cowork guest: ${target}`
      }
    }
    const lines = content.split("\n")
    const offset = Math.max(1, Number(input.offset ?? 1) || 1)
    const limit = Math.max(1, Number(input.limit ?? 2000) || 2000)
    const slice = lines.slice(offset - 1, offset - 1 + limit)
    const numbered = slice.map((line, idx) => `${offset + idx}: ${line}`).join("\n")
    return {
      id: req.id,
      type: "tool.result",
      ok: true,
      exitCode: 0,
      output: numbered
    }
  }

  if (tool === "write") {
    const target = resolveInputPath(input)
    const content = String(input.content ?? "")
    ensureParentDirs(target)
    const errObj = {}
    const fp = std.open(target, "w", errObj)
    if (!fp) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: `Failed to write ${target} (errno=${String(errObj.errno)})`
      }
    }
    fp.puts(content)
    fp.close()
    return {
      id: req.id,
      type: "tool.result",
      ok: true,
      exitCode: 0,
      output: `Wrote ${content.length} bytes to ${target}`
    }
  }

  if (tool === "edit") {
    const target = resolveInputPath(input)
    const existing = std.loadFile(target)
    if (existing === null) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: `ENOENT: Cannot edit missing file ${target}`
      }
    }
    const oldStr = String(input.oldString ?? input.old_string ?? "")
    const newStr = String(input.newString ?? input.new_string ?? "")
    const replaceAll = Boolean(input.replaceAll ?? input.replace_all ?? false)
    if (!oldStr) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: "edit requires non-empty oldString."
      }
    }
    const firstIdx = existing.indexOf(oldStr)
    if (firstIdx < 0) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: `oldString not found in ${target}`
      }
    }
    if (!replaceAll && existing.indexOf(oldStr, firstIdx + oldStr.length) >= 0) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: `oldString matched multiple occurrences in ${target}; pass replaceAll: true or provide more context.`
      }
    }
    const updated = replaceAll
      ? existing.split(oldStr).join(newStr)
      : `${existing.slice(0, firstIdx)}${newStr}${existing.slice(firstIdx + oldStr.length)}`
    const fp = std.open(target, "w")
    if (!fp) {
      return {
        id: req.id,
        type: "tool.result",
        ok: false,
        exitCode: 1,
        error: `Failed to open ${target} for writing`
      }
    }
    fp.puts(updated)
    fp.close()
    return {
      id: req.id,
      type: "tool.result",
      ok: true,
      exitCode: 0,
      output: `Edited ${target} successfully.`
    }
  }

  if (tool === "glob") {
    const base = resolveInputPath(input)
    const pattern = String(input.pattern ?? "**/*")
    const rx = globToRegExp(pattern)
    const files = walkWorkspaceFiles(base)
    const matches = []
    for (const f of files) {
      const rel = f.startsWith(`${base}/`) ? f.slice(base.length + 1) : f
      if (rx.test(rel)) {
        matches.push(f)
      }
    }
    return {
      id: req.id,
      type: "tool.result",
      ok: true,
      exitCode: 0,
      output: matches.join("\n")
    }
  }

  if (tool === "grep") {
    const base = resolveInputPath(input)
    const pattern = String(input.pattern ?? "")
    const rx = new RegExp(pattern)
    const [st, stErr] = os.stat(base)
    const files =
      stErr === 0 && st && (st.mode & os.S_IFMT) === os.S_IFREG ? [base] : walkWorkspaceFiles(base)
    const hits = []
    for (const f of files) {
      const body = std.loadFile(f)
      if (body === null) continue
      const lines = body.split("\n")
      for (let i = 0; i < lines.length; i++) {
        if (rx.test(lines[i])) {
          hits.push(`${f}:${i + 1}:${lines[i]}`)
          if (hits.length >= 250) break
        }
      }
      if (hits.length >= 250) break
    }
    return {
      id: req.id,
      type: "tool.result",
      ok: true,
      exitCode: 0,
      output: hits.join("\n")
    }
  }

  return {
    id: req.id,
    type: "tool.result",
    ok: false,
    exitCode: 1,
    error: `Unsupported Cowork guest tool: ${tool}`
  }
}

for (;;) {
  const line = std.in.getline()
  if (line === null) break
  const trimmed = line.trim()
  if (!trimmed) continue
  let res
  try {
    const req = JSON.parse(trimmed)
    res = handleToolInvoke(req)
  } catch (err) {
    res = {
      id: "unknown",
      type: "tool.result",
      ok: false,
      exitCode: 1,
      error: err instanceof Error ? err.message : String(err)
    }
  }
  std.out.puts(`${JSON.stringify(res)}\n`)
  std.out.flush()
}
