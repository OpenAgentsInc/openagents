/**
 * OpenAgents Product Reliability Static Guards (Gate 8 in `check:arch`).
 *
 * Prevents high-impact production regressions from slipping back into `main`:
 *   1. Org-credit billing bypass: server routes checking credits (`assertCreditsAvailable`)
 *      must use `resolveEffectiveBillingTarget` so funded org credits are always billed
 *      when personal starter credits are $0 or expired.
 *   2. Fake draft-slash navigation: `RequestedOpen*` / `ToggledSettings` update handlers
 *      must never set `draft: "/..."` (ProseMirror ignores `model.draft` mutations).
 *   3. Lying connector indicators: UI connector views must never set `connected: s.enabled`
 *      without checking auth state (`needsAuth` / `hasAccessToken`).
 *   4. Desktop MCP engine sync & non-deprecated catalog endpoints: Desktop must sync
 *      managed MCP servers into `OpenAgentsEngine`, and `RECOMMENDED_LOCAL_MCP_CATALOG`
 *      must never regress to retired `https://mcp.linear.app/sse`.
 *   5. Local <-> Cloud session preservation: `exitLocalOnlyMode` must restore verified
 *      sessions rather than unconditionally bouncing signed-in users to `signed_out`.
 */
import fs from "node:fs/promises"
import path from "node:path"

async function readTextIfExists(absPath) {
  try {
    return await fs.readFile(absPath, "utf8")
  } catch {
    return null
  }
}

async function listNonTestTsFiles(dir) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await listNonTestTsFiles(full)))
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".spec.ts") &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full)
    }
  }
  return out
}

export async function auditProductReliabilityGuards(webRoot, monorepoRoot) {
  const violations = []

  // 1. Org-credit billing fallback guard on all credit-gated server routes/session modules
  const billingDirs = [
    path.join(webRoot, "src/server/routes"),
    path.join(webRoot, "src/server/session")
  ]
  for (const dir of billingDirs) {
    const files = await listNonTestTsFiles(dir)
    for (const abs of files) {
      const src = await readTextIfExists(abs)
      if (!src) continue
      if (/\bassertCreditsAvailable\s*\(/.test(src) && !/\bresolveEffectiveBillingTarget\b/.test(src)) {
        const rel = path.relative(monorepoRoot, abs).replaceAll(path.sep, "/")
        violations.push(
          `${rel}: calls assertCreditsAvailable() without resolveEffectiveBillingTarget() (funded org/team credit fallback must never be bypassed)`
        )
      }
    }
  }

  // Verify neonProviderPlugin propagates X-OpenAgents-Team-Id
  const neonPluginPath = path.join(monorepoRoot, "packages/agent/src/neonProviderPlugin.ts")
  const neonPluginSrc = await readTextIfExists(neonPluginPath)
  if (neonPluginSrc && !/x-openagents-team-id/i.test(neonPluginSrc)) {
    violations.push(
      "packages/agent/src/neonProviderPlugin.ts: missing x-openagents-team-id billing header propagation"
    )
  }

  // 2. No fake draft-slash navigation in client update handlers
  const updateDir = path.join(webRoot, "src/client/app/update")
  for (const abs of await listNonTestTsFiles(updateDir)) {
    const src = await readTextIfExists(abs)
    if (!src) continue
    const badHandlerRe =
      /\b(?:RequestedOpen[A-Za-z0-9_]*|ToggledSettings)\s*:\s*[\s\S]{0,400}?\bdraft\s*:\s*["'`]\/[a-z]/g
    if (badHandlerRe.test(src)) {
      const rel = path.relative(monorepoRoot, abs).replaceAll(path.sep, "/")
      violations.push(
        `${rel}: RequestedOpen*/ToggledSettings handler writes a slash command into model.draft (ProseMirror ignores draft mutations; open the real UI dialog/panel instead)`
      )
    }
  }

  // 3. No lying connector status dot in chatInfoView.ts
  const chatInfoViewPath = path.join(webRoot, "src/client/app/views/chatInfoView.ts")
  const chatInfoViewSrc = await readTextIfExists(chatInfoViewPath)
  if (chatInfoViewSrc) {
    if (/\bconnected\s*:\s*s\.enabled\s*(?:,|\})/.test(chatInfoViewSrc)) {
      violations.push(
        "apps/web/src/client/app/views/chatInfoView.ts: sets `connected: s.enabled` without checking auth (`needsAuth` / `hasAccessToken`), which displays a false green dot for unauthenticated OAuth connectors like Linear"
      )
    }
  }

  // 4. Desktop MCP catalog non-deprecated endpoints + OpenAgentsEngine sync wiring
  const mcpTypesPath = path.join(monorepoRoot, "packages/agent/src/mcp/mcpTypes.ts")
  const mcpTypesSrc = await readTextIfExists(mcpTypesPath)
  if (mcpTypesSrc && /https:\/\/mcp\.linear\.app\/sse\b/i.test(mcpTypesSrc)) {
    violations.push(
      "packages/agent/src/mcp/mcpTypes.ts: deprecated Linear SSE URL (`https://mcp.linear.app/sse`) found; use `https://mcp.linear.app/mcp`"
    )
  }

  const desktopMainPath = path.join(monorepoRoot, "apps/desktop/src/main/desktop.ts")
  const desktopMainSrc = await readTextIfExists(desktopMainPath)
  if (desktopMainSrc && !/\bsyncDesktopMcpServersToEngine\s*\(/.test(desktopMainSrc)) {
    violations.push(
      "apps/desktop/src/main/desktop.ts: must call syncDesktopMcpServersToEngine() when SessionMcpHost starts or cwd changes so Desktop chat receives MCP tools (Linear, etc.)"
    )
  }

  const mcpIpcPath = path.join(monorepoRoot, "apps/desktop/src/main/ipc/antigravityAndMcpIpc.ts")
  const mcpIpcSrc = await readTextIfExists(mcpIpcPath)
  if (mcpIpcSrc && !/\bsyncDesktopMcpServersToEngine\s*\(/.test(mcpIpcSrc)) {
    violations.push(
      "apps/desktop/src/main/ipc/antigravityAndMcpIpc.ts: must call syncDesktopMcpServersToEngine() on MCP state changes / OAuth completion"
    )
  }

  // 5. Local <-> Cloud session preservation guard
  const authCoordPath = path.join(monorepoRoot, "apps/desktop/src/main/authModeCoordinator.ts")
  const authCoordSrc = await readTextIfExists(authCoordPath)
  if (authCoordSrc) {
    const exitMatch = /exitLocalOnlyMode\s*(?:=\s*)?\([^)]*\)[^{]*\{([\s\S]{0,1600})/.exec(authCoordSrc)
    if (!exitMatch || !/\bactivateVerifiedSession\b/.test(exitMatch[1])) {
      violations.push(
        "apps/desktop/src/main/authModeCoordinator.ts: exitLocalOnlyMode() must restore verified sessions via activateVerifiedSession() so toggling Local <-> Cloud never forces re-login"
      )
    }
  }

  // 6. Team Docs routes must remain real first-class routes (never retired to blank chat redirects)
  const appTypesPath = path.join(webRoot, "src/client/slices/AppTypes.ts")
  const appTypesSrc = await readTextIfExists(appTypesPath)
  if (appTypesSrc) {
    const retiredMatch = /export const isLegacyRetiredWorkspaceRoute[\s\S]{0,400}/.exec(appTypesSrc)
    if (retiredMatch && (/"TeamDocs"/.test(retiredMatch[0]) || /"TeamDoc"/.test(retiredMatch[0]))) {
      violations.push(
        "apps/web/src/client/slices/AppTypes.ts: TeamDocs/TeamDoc must never be placed in isLegacyRetiredWorkspaceRoute (breaks /teams/:teamId/docs/:docId links into blank pages)"
      )
    }
  }

  // 7. call_dynamic_tool must strip undeclared `output` from inner MCP tool results
  const toolRegPath = path.join(monorepoRoot, "packages/agent/src/plugin/toolRegistration.ts")
  const toolRegSrc = await readTextIfExists(toolRegPath)
  if (toolRegSrc) {
    if (
      !/\bstripUndeclaredDynamicToolOutput\b/.test(toolRegSrc) ||
      !/Effect\.map\(\s*stripUndeclaredDynamicToolOutput\s*\)/.test(toolRegSrc)
    ) {
      violations.push(
        "packages/agent/src/plugin/toolRegistration.ts: call_dynamic_tool must pipe toolCtx.tool.call() through Effect.map(stripUndeclaredDynamicToolOutput) so MCP servers returning structuredContent (Linear, etc.) never die with 'Tool result declared output without an output schema'"
      )
    }
  }

  // 8. Desktop model sync must never hardcode `selectedModel: "agent-q/agent-q"` over user/cloud model selections
  const sessionIpcPath = path.join(monorepoRoot, "apps/desktop/src/main/ipc/session.ts")
  const sessionIpcSrc = await readTextIfExists(sessionIpcPath)
  if (sessionIpcSrc) {
    const ideSetPrefsMatch = /case "ideSetPrefs":[\s\S]{0,600}/.exec(sessionIpcSrc)
    if (ideSetPrefsMatch && /selectedModel:\s*"agent-q\/agent-q"/.test(ideSetPrefsMatch[0])) {
      violations.push(
        "apps/desktop/src/main/ipc/session.ts: ideSetPrefs must honor params['selectedModel'], never overwrite it with hardcoded 'agent-q/agent-q'"
      )
    }
  }

  const appSubsPath = path.join(webRoot, "src/client/app/subscriptions.ts")
  const appSubsSrc = await readTextIfExists(appSubsPath)
  if (appSubsSrc) {
    const ideSyncMatch = /AppMsg\.IdePreferencesSynced\s*\(\s*\{[\s\S]{0,250}/.exec(appSubsSrc)
    if (ideSyncMatch && /selectedModel:\s*"agent-q\/agent-q"/.test(ideSyncMatch[0])) {
      violations.push(
        "apps/web/src/client/app/subscriptions.ts: IdePreferencesSynced must forward the parsed selectedModel, never hardcode 'agent-q/agent-q'"
      )
    }
  }

  // 9. ProseMirror composer prefill safety + concise "Settings" sidebar account menu label
  const sessionCmdsPath = path.join(webRoot, "src/client/commands/SessionCommands.ts")
  const sessionCmdsSrc = await readTextIfExists(sessionCmdsPath)
  if (sessionCmdsSrc && !/\bapplyComposerDomPrefill\b/.test(sessionCmdsSrc)) {
    violations.push(
      "apps/web/src/client/commands/SessionCommands.ts: PrefillComposerCommand must delegate to applyComposerDomPrefill so ProseMirror contenteditable composers never throw TypeError: setSelectionRange is not a function"
    )
  }
  const prefillDomPath = path.join(webRoot, "src/client/commands/composerPrefillDom.ts")
  const prefillDomSrc = await readTextIfExists(prefillDomPath)
  if (!prefillDomSrc || !/\bisTextInputControl\b/.test(prefillDomSrc)) {
    violations.push(
      "apps/web/src/client/commands/composerPrefillDom.ts: must guard setSelectionRange behind isTextInputControl"
    )
  }

  const sidebarUiPath = path.join(monorepoRoot, "packages/ui/src/Sidebar.ts")
  const sidebarUiSrc = await readTextIfExists(sidebarUiPath)
  if (sidebarUiSrc && /Open Settings in chat/.test(sidebarUiSrc)) {
    violations.push(
      'packages/ui/src/Sidebar.ts: use concise "Settings" label instead of "Open Settings in chat"'
    )
  }

  return violations
}
