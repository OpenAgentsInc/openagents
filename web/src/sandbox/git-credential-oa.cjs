#!/usr/bin/env node
/**
 * Ephemeral git credential helper for OpenAgents Cloud Sandboxes.
 *
 * Primary mode (zero secret files on disk): requests the session's GitHub
 * credential over loopback HTTP (`OA_GIT_CREDENTIAL_URL` + `OA_GIT_CREDENTIAL_SECRET`)
 * strictly on 127.0.0.1 / localhost so GitHub OAuth tokens are never written to /tmp.
 *
 * Legacy fallback: if `OA_GIT_CREDENTIAL_URL` is unset and `OA_GIT_AUTH_FILE` is set,
 * reads the JSON file (used only in local unit tests).
 *
 * Responds only to `get` requests targeting `github.com`.
 */
const fs = require("node:fs")
const http = require("node:http")

const action = process.argv[2] || ""
if (action !== "get") {
  process.exit(0)
}

const emitCredential = (data) => {
  if (data && typeof data.token === "string" && data.token.length > 0) {
    const user =
      typeof data.login === "string" && data.login.length > 0 ? data.login : "x-access-token"
    process.stdout.write(
      `protocol=https\nhost=github.com\nusername=${user}\npassword=${data.token}\n\n`
    )
  }
}

const fetchLoopbackCredential = (rawUrl, secret) =>
  new Promise((resolve) => {
    try {
      const parsed = new URL(rawUrl)
      if (
        parsed.protocol !== "http:" ||
        (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost" && parsed.hostname !== "::1")
      ) {
        resolve(null)
        return
      }
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || 80,
          path: parsed.pathname + parsed.search,
          method: "POST",
          headers: {
            "x-oa-git-secret": secret,
            "content-length": "0"
          },
          timeout: 4000
        },
        (res) => {
          let body = ""
          res.setEncoding("utf8")
          res.on("data", (chunk) => {
            body += chunk
          })
          res.on("end", () => {
            if (res.statusCode !== 200) {
              resolve(null)
              return
            }
            try {
              resolve(JSON.parse(body))
            } catch {
              resolve(null)
            }
          })
        }
      )
      req.on("error", () => resolve(null))
      req.on("timeout", () => {
        req.destroy()
        resolve(null)
      })
      req.end()
    } catch {
      resolve(null)
    }
  })

let stdin = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  stdin += chunk
})
process.stdin.on("end", async () => {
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

  const credUrl = (process.env.OA_GIT_CREDENTIAL_URL || "").trim()
  const credSecret = (process.env.OA_GIT_CREDENTIAL_SECRET || "").trim()
  if (credUrl && credSecret) {
    const data = await fetchLoopbackCredential(credUrl, credSecret)
    emitCredential(data)
    return
  }

  const authFile = (process.env.OA_GIT_AUTH_FILE || "").trim()
  if (!authFile) {
    process.exit(0)
  }
  try {
    const raw = fs.readFileSync(authFile, "utf8")
    emitCredential(JSON.parse(raw))
  } catch {
    // ignore missing or unreadable auth file
  }
})
