#!/usr/bin/env node
/**
 * Ephemeral git credential helper for OpenAgents Cloud Sandboxes.
 *
 * Reads a per-session 0600 JSON file pointed to by OA_GIT_AUTH_FILE
 * (stored in /tmp outside /workspace so tokens are never written to
 * .git/config or leaked in `git remote -v`).
 *
 * Responds only to `get` requests targeting `github.com`.
 */
const fs = require("node:fs")

const action = process.argv[2] || ""
if (action !== "get") {
  process.exit(0)
}

const authFile = process.env.OA_GIT_AUTH_FILE || ""
if (!authFile) {
  process.exit(0)
}

let stdin = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  stdin += chunk
})
process.stdin.on("end", () => {
  let host = ""
  for (const line of stdin.split("\n")) {
    const eq = line.indexOf("=")
    if (eq > 0 && line.slice(0, eq).trim() === "host") {
      host = line.slice(eq + 1).trim().toLowerCase()
    }
  }
  if (host !== "github.com" && host !== "www.github.com") {
    process.exit(0)
  }
  try {
    const raw = fs.readFileSync(authFile, "utf8")
    const data = JSON.parse(raw)
    if (typeof data.token === "string" && data.token.length > 0) {
      const user = typeof data.login === "string" && data.login.length > 0 ? data.login : "x-access-token"
      process.stdout.write(`protocol=https\nhost=github.com\nusername=${user}\npassword=${data.token}\n\n`)
    }
  } catch {
    // ignore missing or unreadable auth file
  }
})
