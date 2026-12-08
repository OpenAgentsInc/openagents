#!/usr/bin/env node
/**
 * Live OA_WORKLOAD_TOKEN E2E smoke test for the canonical generated TypeScript & Python 3.11+
 * OpenAgents Workspace SDKs (`packages/workspace-sdk/Generated/{ts,py}`) against the built
 * `apps/web/dist/server/index.js` control plane (`#14561`).
 *
 * Usage:
 *   node --experimental-strip-types evals/workspace-sdk-smoke/smoke.mjs
 */
import { execFile } from "node:child_process"
import http from "node:http"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, "../..")
const builtServerPath = path.join(repoRoot, "apps/web/dist/server/index.js")
const tsSdkPath = path.join(repoRoot, "packages/workspace-sdk/Generated/ts/workspace-client.ts")
const pySdkDir = path.join(repoRoot, "packages/workspace-sdk/Generated/py")

const main = async () => {
  const mod = await import(pathToFileURL(builtServerPath).href)
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
    const addr = server.address()
    const port = typeof addr === "object" && addr ? addr.port : 0
    const headers = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v
    }
    const webReq = new Request(`http://127.0.0.1:${port}${req.url || "/"}`, {
      method: req.method || "GET",
      headers,
      ...(body && req.method !== "GET" && req.method !== "HEAD" ? { body } : {})
    })
    const webRes = await mod.handler(webReq)
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()))
    res.end(Buffer.from(await webRes.arrayBuffer()))
  })

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const addr = server.address()
  const origin = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`

  try {
    // 1. Discover local dev principal and mint a real scoped OA_WORKLOAD_TOKEN (oa_collab1...)
    const meRes = await fetch(`${origin}/api/auth/me`, { signal: AbortSignal.timeout(10_000) })
    const meJson = await meRes.json()
    const accountId = meJson?.principal?.accountId || "acct_local_dev"
    const scope = "project"
    const scopeId = "proj_sdk_smoke_wave5"

    const credRes = await fetch(`${origin}/api/v1/invoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "openagents.credential.create",
        scope,
        scope_id: scopeId,
        input: {
          principal_kind: "workload",
          principal_id: "sa_sdk_smoke",
          label: "SDK Smoke Workload Token",
          max_effect: "read",
          allowed_actions: [
            "openagents.docs.catalog_read",
            "openagents.function.list",
            "openagents.function.starter_template"
          ],
          ttl_seconds: 300
        },
        options: { version: 1 }
      }),
      signal: AbortSignal.timeout(10_000)
    })
    const credJson = await credRes.json()
    const workloadToken = credJson?.result?.token
    if (credRes.status !== 200 || typeof workloadToken !== "string" || !workloadToken.startsWith("oa_collab1.")) {
      throw new Error(`Failed to mint OA_WORKLOAD_TOKEN: HTTP ${credRes.status} ${JSON.stringify(credJson)}`)
    }

    // 2. Execute canonical generated TypeScript SDK with OA_WORKLOAD_TOKEN
    const sdkMod = await import(pathToFileURL(tsSdkPath).href)
    const tsClient = sdkMod.createOpenAgentsWorkspaceClient({
      origin,
      bearerToken: workloadToken,
      defaultScope: scope,
      defaultScopeId: scopeId,
      timeoutMs: 10_000
    })

    const tsDocs = await tsClient.docs.catalogRead({})
    const tsFns = await tsClient.function_.list({})
    const tsStarter = await tsClient.function_.starterTemplate({ runtime: "nodejs24" })
    if (!tsDocs?.result || !Array.isArray(tsFns?.result?.functions)) {
      throw new Error(`Unexpected TS SDK response: ${JSON.stringify({ tsDocs, tsFns })}`)
    }
    const tsStarterCode = String(tsStarter?.result?.template?.sourceCode ?? "")
    if (!tsStarterCode.includes("createOpenAgentsWorkspaceClient") || !tsStarterCode.includes("OA_WORKLOAD_TOKEN")) {
      throw new Error("TS starter template missing createOpenAgentsWorkspaceClient / OA_WORKLOAD_TOKEN dogfooding.")
    }

    // Fail-closed check: read-only workload token MUST be rejected (403) on write action
    let tsDeniedStatus = 0
    try {
      await tsClient.schedule.create({
        name: "should-be-denied",
        rrule: "FREQ=HOURLY;INTERVAL=1",
        timezone: "UTC"
      })
    } catch (err) {
      tsDeniedStatus = Number(err?.status ?? 0)
    }
    if (tsDeniedStatus !== 403) {
      throw new Error(`Expected TS SDK write denial 403 for read-only OA_WORKLOAD_TOKEN, got ${tsDeniedStatus}`)
    }

    // 3. Execute canonical generated Python 3.11+ SDK with OA_WORKLOAD_TOKEN
    const pyScript = `
import json, os, sys
sys.path.insert(0, os.environ["OA_PY_SDK_DIR"])
from workspace_client import OpenAgentsWorkspaceClient, WorkspaceActionError

client = OpenAgentsWorkspaceClient(
    origin=os.environ["OA_API_ORIGIN"],
    bearer_token=os.environ["OA_WORKLOAD_TOKEN"],
    default_scope=os.environ["OA_SCOPE"],
    default_scope_id=os.environ["OA_SCOPE_ID"],
    timeout_seconds=10.0,
)
docs = client.docs.catalog_read({})
fns = client.function.list({})
tpl = client.function.starter_template({"runtime": "python3"})
denied_status = 0
try:
    client.schedule.create({"name": "py-denied", "rrule": "FREQ=HOURLY;INTERVAL=1", "timezone": "UTC"})
except WorkspaceActionError as e:
    denied_status = e.status
print(json.dumps({
    "docs_ok": bool(docs.get("result")),
    "fn_count": len(fns.get("result", {}).get("functions", [])),
    "has_py_template": "OpenAgentsWorkspaceClient" in str(tpl.get("result", {}).get("template", {}).get("sourceCode", "")),
    "denied_status": denied_status,
}))
`
    const { stdout: pyStdout } = await execFileAsync("python3", ["-c", pyScript], {
      env: {
        ...process.env,
        OA_PY_SDK_DIR: pySdkDir,
        OA_API_ORIGIN: origin,
        OA_WORKLOAD_TOKEN: workloadToken,
        OA_SCOPE: scope,
        OA_SCOPE_ID: scopeId
      },
      timeout: 20_000
    })
    const pyOut = JSON.parse(pyStdout.trim())
    if (!pyOut.docs_ok || !pyOut.has_py_template || pyOut.denied_status !== 403) {
      throw new Error(`Unexpected Python SDK smoke output: ${JSON.stringify(pyOut)}`)
    }

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        accountId,
        scope,
        scopeId,
        ts: { docsOk: true, fnCount: tsFns.result.functions.length, deniedStatus: tsDeniedStatus },
        py: pyOut
      })}\n`
    )
  } finally {
    server.closeAllConnections()
    server.close()
    if (typeof mod.dispose === "function") {
      await mod.dispose()
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    process.stderr.write(`workspace-sdk-smoke failed: ${err instanceof Error ? err.stack || err.message : String(err)}\n`)
    process.exit(1)
  })
