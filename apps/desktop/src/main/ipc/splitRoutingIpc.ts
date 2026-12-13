// Firm reason: 6 (Electron main IPC + slash-command handler for Agent Q split inference & execution routing #14393 Wave S4).
import {
  makeRemoteHostExecutionWorld,
  type AgentQConnectedHostSummary,
  type AgentQRoutingSnapshot,
  type DiscoveredInferenceHost,
  type RemoteHostExecutionWorldBundle
} from "@openagentsinc/agent"
import {
  parseExecSlashCommand,
  parseInferSlashCommand,
  redactCloudTunnelInvitesInText
} from "@openagentsinc/shared/composer.ts"
import {
  DEFAULT_HOST_TAILNET_RPC_PORT
} from "@openagentsinc/shared/agent-q-routing.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { syncEarnTomlPatch } from "../psionic/earnConfig.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const SPLIT_ROUTING_METHODS = new Set<string>([
  "splitRoutingListHosts",
  "splitRoutingGetState",
  "splitRoutingSetInferenceTarget",
  "splitRoutingSetExecutionTarget",
  "splitRoutingQualifyHost",
  "splitRoutingRevokeHost",
  "splitRoutingUpdateShareSettings"
])

export const isSplitRoutingIdeMethod = (method: string): boolean =>
  SPLIT_ROUTING_METHODS.has(method)

const activeRemoteWorldsByKey = new Map<string, RemoteHostExecutionWorldBundle>()

export const toConnectedHostSummary = (
  h: DiscoveredInferenceHost
): AgentQConnectedHostSummary => ({
  hostId: h.hostId,
  hostLabel: h.hostLabel,
  hostname: h.hostname,
  os: h.os,
  source: h.source,
  baseUrl: h.baseUrl,
  ...(h.tailnetIpv4 ? { tailnetIpv4: h.tailnetIpv4 } : {}),
  directP2p: h.directP2p,
  ...(h.rttMs !== undefined ? { rttMs: h.rttMs } : {}),
  online: h.online,
  state: h.state,
  backend: h.backend,
  ...(h.gpuName ? { gpuName: h.gpuName } : {}),
  ...(h.vramTotalGb !== undefined ? { vramTotalGb: h.vramTotalGb } : {}),
  ...(h.vramFreeGb !== undefined ? { vramFreeGb: h.vramFreeGb } : {}),
  activeModelId: h.activeModelId,
  contextTokens: h.contextTokens,
  mtpReady: h.mtpReady,
  visionReady: h.visionReady,
  ...(h.measuredTokPerSec !== undefined ? { measuredTokPerSec: h.measuredTokPerSec } : {}),
  queueDepth: h.queueDepth
})

export const buildRoutingSnapshotForRuntime = (
  rt: DesktopRuntime,
  conversationId?: string
): AgentQRoutingSnapshot => {
  const sid = conversationId
    ? rt.engine.resolveSessionIdForConversation(conversationId) ?? conversationId
    : undefined
  const targets = rt.agentQSplitRouter?.getEffectiveTargets(sid) ?? {
    inferenceTarget: rt.prefs.agentQInferenceTarget ?? "local",
    executionTarget: rt.prefs.agentQExecutionTarget ?? "local"
  }
  const remoteExec = rt.engine.getConversationRemoteExecution(conversationId)
  return {
    inferenceTarget: targets.inferenceTarget,
    executionTarget: remoteExec?.hostLabel ?? targets.executionTarget,
    executionCwd: remoteExec?.cwd ?? rt.activeCwd,
    secretEgressPolicy: rt.prefs.agentQSecretEgressPolicy ?? "scrub_secrets",
    failoverPolicy: rt.prefs.agentQFailoverPolicy ?? "ask",
    shareInferenceOverTailnet: rt.prefs.tailnetInferenceShareEnabled === true,
    idleUnloadMin: rt.prefs.tailnetInferenceIdleUnloadMin ?? 15
  }
}

export async function applyInferenceTargetForRuntime(
  rt: DesktopRuntime,
  target: string,
  conversationId?: string
): Promise<AgentQRoutingSnapshot> {
  const clean = target.trim() || "local"
  const convKey = conversationId?.trim() || rt.engine.getActiveConversationId() || "__default__"
  const sid = rt.engine.resolveSessionIdForConversation(convKey) ?? convKey
  if (conversationId && conversationId.trim().length > 0) {
    rt.agentQSplitRouter?.setSessionInferenceTarget(sid, clean)
  }
  rt.prefs = rt.store.savePrefs({ agentQInferenceTarget: clean })
  if (clean === "local") {
    rt.agentQSplitRouter?.disconnectCloudGpu(conversationId)
    rt.qwen4TelemetryHub.setRemoteInferenceRoute({ location: "local" })
  }
  if (rt.agentQSplitRouter) {
    const binding = await rt.agentQSplitRouter.switchConversationInferenceTarget(convKey, clean, {
      sessionId: sid
    })
    rt.engine.setConversationSplitBinding(convKey, binding)
  }
  rt.windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
  const snapshot = buildRoutingSnapshotForRuntime(rt, conversationId)
  rt.windowBus.pushIdeEventToWeb({ kind: "split_routing", routing: snapshot })
  return snapshot
}

export async function applyExecutionTargetForRuntime(
  rt: DesktopRuntime,
  target: string,
  cwd?: string,
  conversationId?: string
): Promise<AgentQRoutingSnapshot> {
  const clean = target.trim() || "local"
  const convKey = conversationId?.trim() || rt.engine.getActiveConversationId() || "__default__"
  const sid = rt.engine.resolveSessionIdForConversation(convKey) ?? convKey
  if (clean === "local") {
    const prev = activeRemoteWorldsByKey.get(convKey)
    if (prev) {
      prev.close()
      activeRemoteWorldsByKey.delete(convKey)
    }
    const localCwd = cwd?.trim() || rt.activeCwd
    rt.agentQSplitRouter?.setSessionExecutionTarget(convKey, "local")
    if (rt.agentQSplitRouter) {
      const switched = await rt.agentQSplitRouter.switchConversationExecutionTarget(
        convKey,
        { kind: "local", cwd: localCwd, sandbox: "host" },
        { sessionId: sid }
      )
      rt.engine.setConversationSplitBinding(convKey, switched.binding)
      await rt.engine.bindConversationRemoteExecution(convKey, null, {
        probeOnSwitch: false,
        emitContextDelta: false
      })
      const delta =
        rt.agentQSplitRouter.bindingManager.consumePendingContextDelta(convKey) ??
        switched.contextDelta
      if (delta) {
        rt.engine.queueConversationContextNote(convKey, delta)
      }
    } else {
      await rt.engine.bindConversationRemoteExecution(convKey, null, { probeOnSwitch: false })
    }
    if (cwd && cwd.trim().length > 0) {
      rt.engine.setCwd(cwd.trim())
    }
    rt.prefs = rt.store.savePrefs({ agentQExecutionTarget: "local" })
  } else {
    const hosts = (await rt.agentQSplitRouter?.refreshHosts()) ?? []
    const needle = clean.replace(/^remote:/i, "").replace(/^tailnet:/i, "").toLowerCase()
    const match = hosts.find(
      (h) =>
        h.hostId.toLowerCase() === needle ||
        h.hostLabel.toLowerCase() === needle ||
        h.hostname.toLowerCase() === needle ||
        h.tailnetIpv4?.toLowerCase() === needle
    )
    const hostIp = match?.tailnetIpv4 ?? (/^100\./.test(needle) ? needle : "")
    if (!hostIp) {
      throw new Error(`Connected execution host "${clean}" is not reachable on Tailscale.`)
    }
    const remoteCwd = cwd?.trim() || match?.workspaceRoots?.[0] || "/home"
    const hostId = match?.hostId ?? hostIp
    const hostLabel = match?.hostLabel ?? clean
    const prev = activeRemoteWorldsByKey.get(convKey)
    if (prev) {
      prev.close()
      activeRemoteWorldsByKey.delete(convKey)
    }
    rt.agentQSplitRouter?.setSessionExecutionTarget(convKey, hostLabel)
    if (rt.agentQSplitRouter) {
      const switched = await rt.agentQSplitRouter.switchConversationExecutionTarget(
        convKey,
        {
          kind: "connected_host",
          hostId,
          hostLabel,
          cwd: remoteCwd,
          sandbox: "host"
        },
        { hostIp, sessionId: sid }
      )
      rt.engine.setConversationSplitBinding(convKey, switched.binding)
      const bundle =
        switched.bundle ??
        makeRemoteHostExecutionWorld({
          hostIp,
          port: DEFAULT_HOST_TAILNET_RPC_PORT,
          hostLabel,
          rootCwd: remoteCwd
        })
      if (!switched.bundle) {
        activeRemoteWorldsByKey.set(convKey, bundle)
      }
      await rt.engine.bindConversationRemoteExecution(
        convKey,
        {
          hostId,
          hostLabel,
          cwd: remoteCwd,
          bundle
        },
        { probeOnSwitch: false, emitContextDelta: false }
      )
      const delta =
        rt.agentQSplitRouter.bindingManager.consumePendingContextDelta(convKey) ??
        switched.contextDelta
      if (delta) {
        rt.engine.queueConversationContextNote(convKey, delta)
      }
    } else {
      const bundle = makeRemoteHostExecutionWorld({
        hostIp,
        port: DEFAULT_HOST_TAILNET_RPC_PORT,
        hostLabel,
        rootCwd: remoteCwd
      })
      activeRemoteWorldsByKey.set(convKey, bundle)
      await rt.engine.bindConversationRemoteExecution(convKey, {
        hostId,
        hostLabel,
        cwd: remoteCwd,
        bundle
      })
    }
    rt.prefs = rt.store.savePrefs({ agentQExecutionTarget: hostLabel })
  }
  rt.windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
  const snapshot = buildRoutingSnapshotForRuntime(rt, conversationId)
  rt.windowBus.pushIdeEventToWeb({ kind: "split_routing", routing: snapshot })
  return snapshot
}

export async function qualifyInferenceHostForRuntime(
  rt: DesktopRuntime,
  hostIdOrUrl?: string
): Promise<Record<string, unknown>> {
  const router = rt.agentQSplitRouter
  if (!router) {
    return { ok: false, error: "AgentQSplitRouter is not initialized." }
  }
  const hosts = await router.refreshHosts({ force: true })
  const target = (hostIdOrUrl?.trim() || rt.prefs.agentQInferenceTarget || "").trim()
  if (!target || target === "local") {
    return {
      ok: true,
      location: "local",
      hostLabel: "This Computer",
      note: "Local inference active ($0.00). Specify a Tailscale host to qualify remotely."
    }
  }
  const needle = target.replace(/^tailnet:/i, "").toLowerCase()
  const match = hosts.find(
    (h) =>
      h.hostId.toLowerCase() === needle ||
      h.hostLabel.toLowerCase() === needle ||
      h.tailnetIpv4?.toLowerCase() === needle ||
      h.baseUrl.toLowerCase() === needle
  )
  const baseUrl = match?.baseUrl ?? (/^https?:\/\//i.test(target) ? target : "")
  if (!baseUrl) {
    return { ok: false, error: `Connected inference host "${target}" not found on Tailscale.` }
  }
  const qual = await router.client.qualifyRemoteHost(baseUrl)
  const refreshed = await router.refreshHosts({ force: true })
  return {
    ok: qual["ok"] !== false,
    hostLabel: match?.hostLabel ?? baseUrl,
    baseUrl,
    rttMs: typeof qual["rttMs"] === "number" ? qual["rttMs"] : match?.rttMs,
    tokPerSec: typeof qual["tokPerSec"] === "number" ? qual["tokPerSec"] : undefined,
    qualify: qual,
    hosts: refreshed.map(toConnectedHostSummary)
  }
}

export async function handleSplitRoutingIdeInvoke(
  ctx: IdeInvokeContext,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()
  const conversationId =
    typeof params["conversationId"] === "string" && params["conversationId"].trim().length > 0
      ? params["conversationId"].trim()
      : undefined

  if (method === "splitRoutingListHosts") {
    const force = params["force"] === true
    const hosts = (await rt.agentQSplitRouter?.refreshHosts({ force })) ?? []
    return {
      ok: true,
      hosts: hosts.map(toConnectedHostSummary),
      routing: buildRoutingSnapshotForRuntime(rt, conversationId)
    }
  }

  if (method === "splitRoutingGetState") {
    const hosts = rt.agentQSplitRouter?.getCachedHosts() ?? []
    return {
      ok: true,
      hosts: hosts.map(toConnectedHostSummary),
      routing: buildRoutingSnapshotForRuntime(rt, conversationId)
    }
  }

  if (method === "splitRoutingSetInferenceTarget") {
    const target = typeof params["target"] === "string" ? params["target"] : "local"
    const routing = await applyInferenceTargetForRuntime(rt, target, conversationId)
    return { ok: true, routing }
  }

  if (method === "splitRoutingSetExecutionTarget") {
    const target = typeof params["target"] === "string" ? params["target"] : "local"
    const cwd = typeof params["cwd"] === "string" ? params["cwd"] : undefined
    try {
      const routing = await applyExecutionTargetForRuntime(rt, target, cwd, conversationId)
      return { ok: true, routing }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  if (method === "splitRoutingQualifyHost") {
    const host =
      typeof params["host"] === "string"
        ? params["host"]
        : typeof params["hostId"] === "string"
          ? params["hostId"]
          : undefined
    return await qualifyInferenceHostForRuntime(rt, host)
  }

  if (method === "splitRoutingRevokeHost") {
    const hostIdOrUrl =
      typeof params["hostId"] === "string"
        ? params["hostId"].trim()
        : typeof params["baseUrl"] === "string"
          ? params["baseUrl"].trim()
          : ""
    const hosts = rt.agentQSplitRouter?.getCachedHosts() ?? []
    const match = hosts.find(
      (h) =>
        h.hostId === hostIdOrUrl ||
        h.hostLabel === hostIdOrUrl ||
        h.baseUrl === hostIdOrUrl ||
        h.tailnetIpv4 === hostIdOrUrl
    )
    if (match) {
      rt.agentQSplitRouter?.client.invalidateGrant(match.baseUrl)
    } else if (/^https?:\/\//i.test(hostIdOrUrl)) {
      rt.agentQSplitRouter?.client.invalidateGrant(hostIdOrUrl)
    }
    const label = match?.hostLabel ?? hostIdOrUrl
    for (const [k, bundle] of [...activeRemoteWorldsByKey.entries()]) {
      if (label && k) {
        const cur = rt.engine.getConversationRemoteExecution(k)
        if (cur && (cur.hostId === match?.hostId || cur.hostLabel === label)) {
          bundle.close()
          activeRemoteWorldsByKey.delete(k)
          rt.agentQSplitRouter?.bindingManager.disposeSession(k)
          await rt.engine.bindConversationRemoteExecution(k, null, { probeOnSwitch: false })
        }
      }
    }
    if (conversationId) {
      const bound = rt.agentQSplitRouter?.bindingManager.getBinding(conversationId)
      if (
        bound?.execution.kind === "connected_host" &&
        (bound.execution.hostId === match?.hostId || bound.execution.hostLabel === label)
      ) {
        await applyExecutionTargetForRuntime(rt, "local", rt.activeCwd, conversationId)
      }
    }
    const currentInf = rt.prefs.agentQInferenceTarget ?? "local"
    if (
      currentInf === hostIdOrUrl ||
      (match && (currentInf === match.hostId || currentInf === match.hostLabel || currentInf === match.baseUrl))
    ) {
      await applyInferenceTargetForRuntime(rt, "local", conversationId)
    }
    const routing = buildRoutingSnapshotForRuntime(rt, conversationId)
    rt.windowBus.pushIdeEventToWeb({ kind: "split_routing", routing })
    return { ok: true, revoked: label || hostIdOrUrl, routing }
  }

  if (method === "splitRoutingUpdateShareSettings") {
    const patch: Record<string, unknown> = {}
    if (typeof params["shareInferenceOverTailnet"] === "boolean") {
      patch["tailnetInferenceShareEnabled"] = params["shareInferenceOverTailnet"]
    }
    if (typeof params["idleUnloadMin"] === "number" && Number.isFinite(params["idleUnloadMin"])) {
      patch["tailnetInferenceIdleUnloadMin"] = Math.max(0, Math.min(1440, Math.round(params["idleUnloadMin"])))
    }
    if (
      params["secretEgressPolicy"] === "scrub_secrets" ||
      params["secretEgressPolicy"] === "raw_owner_only"
    ) {
      patch["agentQSecretEgressPolicy"] = params["secretEgressPolicy"]
    }
    if (
      params["failoverPolicy"] === "ask" ||
      params["failoverPolicy"] === "fallback_local" ||
      params["failoverPolicy"] === "fail_closed"
    ) {
      patch["agentQFailoverPolicy"] = params["failoverPolicy"]
    }
    if (Array.isArray(params["manualInferenceUrls"])) {
      patch["agentQManualInferenceUrls"] = params["manualInferenceUrls"]
    }
    rt.prefs = rt.store.savePrefs(patch as never)
    if (typeof params["shareInferenceOverTailnet"] === "boolean") {
      const share = params["shareInferenceOverTailnet"]
      try {
        syncEarnTomlPatch({
          classes: { pylon: share },
          ...(share ? { enabled: true } : {})
        })
      } catch {
        // Best-effort sync to ~/.openagents/earn/earn.toml
      }
      if (rt.hostInferLocal?.getLatestGatewayTelemetry()) {
        void rt.hostInferLocal.controlPylon({ earnEnabled: share }).catch(() => undefined)
      }
    }
    rt.windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
    const routing = buildRoutingSnapshotForRuntime(rt, conversationId)
    rt.windowBus.pushIdeEventToWeb({ kind: "split_routing", routing })
    return { ok: true, prefs: rt.prefs, routing }
  }

  return { ok: false, error: `Unknown split routing method: ${method}` }
}

/** Executes `/infer ...` or `/exec ...` slash commands directly inside a Desktop chat thread. */
export async function executeSplitSlashCommandInDesktop(
  rt: DesktopRuntime,
  input: { readonly commandText: string; readonly conversationId?: string | undefined }
): Promise<boolean> {
  const inferCmd = parseInferSlashCommand(input.commandText)
  const execCmd = inferCmd ? null : parseExecSlashCommand(input.commandText)
  if (!inferCmd && !execCmd) return false

  const convField =
    input.conversationId && input.conversationId.trim().length > 0
      ? { conversationId: input.conversationId.trim() }
      : {}
  const emitReply = (text: string) => {
    rt.windowBus.pushEventToWeb({ kind: "reply", text, ...convField })
    rt.windowBus.pushEventToWeb({ kind: "ended", ending: "finished", text: "", ...convField })
  }

  try {
    if (inferCmd) {
      if (inferCmd.action === "connect") {
        if (!inferCmd.invite) {
          emitReply("Usage: `/infer connect <oat1_...>` (paste the single-use invite printed on your cloud GPU).")
          return true
        }
        const splitRouter = rt.agentQSplitRouter
        if (!splitRouter) {
          emitReply("Cloud GPU split router is not initialized on this Desktop runtime.")
          return true
        }
        const summary = await splitRouter.connectCloudTunnelInvite(inferCmd.invite, {
          ...(input.conversationId ? { sessionId: input.conversationId } : {})
        })
        const convIdForCloud =
          input.conversationId?.trim() || rt.engine.getActiveConversationId() || "__default__"
        const cloudBinding = await splitRouter.switchConversationInferenceTarget(
          convIdForCloud,
          `${summary.kind}:${summary.hostLabel}`,
          { sessionId: input.conversationId }
        )
        rt.engine.setConversationSplitBinding(convIdForCloud, cloudBinding)
        const attLine =
          summary.attestationKind !== "none"
            ? `\n- **Confidential Attestation:** \`${summary.attestationKind}\` verified`
            : ""
        const kexLabel =
          summary.kexMode === "hybrid_x25519_mlkem768_v2"
            ? "ChaCha20-Poly1305 · X25519+ML-KEM-768"
            : "ChaCha20-Poly1305 · X25519+HKDF"
        const pathLabel =
          summary.transportPath === "direct_udp"
            ? `Direct UDP${summary.directUdpRttMs !== undefined ? ` (${summary.directUdpRttMs} ms)` : ""}`
            : "Relay — upgrading Direct UDP"
        emitReply(
          `Connected to Cloud GPU via E2EE Tunnel (invite burned & redacted).\n` +
            `- **Brain:** ${summary.gpuName || summary.hostLabel} (\`${summary.backend}\`, \`ZDR: ${summary.zdr ? "ON (RAM-only)" : "OFF"}\`)\n` +
            `- **Transport:** \`${pathLabel}\` (${kexLabel}) · **Trust Tier:** \`external_cloud\` (Secret Scrubbing **ON**)${attLine}\n` +
            `- **Hands:** Local repo (\`${rt.activeCwd}\`, 0 MB local GPU VRAM)\n\n` +
            `Run \`/infer disconnect\` or \`/infer local\` at any time to tear down the tunnel and return to local inference.`
        )
        return true
      }
      if (inferCmd.action === "disconnect") {
        const wasConnected = rt.agentQSplitRouter?.disconnectCloudGpu(input.conversationId) === true
        await applyInferenceTargetForRuntime(rt, "local", input.conversationId)
        emitReply(
          wasConnected
            ? "Disconnected Cloud GPU E2EE tunnel and reverted Agent Q to local inference."
            : "No active Cloud GPU tunnel; Agent Q is routed to local inference."
        )
        return true
      }
      if (inferCmd.action === "help") {
        emitReply(
          "Agent Q `/infer` commands:\n" +
            "- `/infer connect <oat1_...>` — Claim & pin a single-use non-Tailscale Cloud GPU E2EE tunnel\n" +
            "- `/infer disconnect` (or `/infer local`) — Disconnect Cloud GPU / remote host and revert to local inference\n" +
            "- `/infer <host>` / `/infer list` / `/infer qualify [host]` — Route to a connected Tailscale inference host\n" +
            "- `/infer status` — Inspect active Brain host, transport, GPU, ZDR, and trust tier"
        )
        return true
      }
      if (inferCmd.action === "list") {
        const hosts = (await rt.agentQSplitRouter?.refreshHosts({ force: true })) ?? []
        const routing = buildRoutingSnapshotForRuntime(rt, input.conversationId)
        if (hosts.length === 0) {
          emitReply(
            `No connected Tailscale inference hosts detected.\nActive Brain: **${routing.inferenceTarget}** · Active Tools: **${routing.executionTarget}** (\`${routing.executionCwd}\`) · **$0.00**`
          )
          return true
        }
        const rows = hosts.map(
          (h) =>
            `- **${h.hostLabel}** (\`${h.tailnetIpv4 ?? h.baseUrl}\`) — ${h.backend.toUpperCase()} · ${h.gpuName ?? "GPU"} · ${h.state}${h.measuredTokPerSec ? ` · ${h.measuredTokPerSec.toFixed(1)} tok/s` : ""}${h.rttMs !== undefined ? ` · ${h.rttMs.toFixed(1)} ms RTT` : ""} · $0.00`
        )
        emitReply(
          `Connected Tailscale inference hosts:\n${rows.join("\n")}\n\nActive Brain: **${routing.inferenceTarget}** · Switch with \`/infer <host>\` or \`/infer local\`.`
        )
        return true
      }
      if (inferCmd.action === "status") {
        const routing = buildRoutingSnapshotForRuntime(rt, input.conversationId)
        const cloud = rt.agentQSplitRouter?.getActiveCloudSummary(input.conversationId) ?? null
        const cloudPath =
          cloud?.transportPath === "direct_udp"
            ? `Direct UDP${cloud.directUdpRttMs !== undefined ? ` (${cloud.directUdpRttMs} ms)` : ""}`
            : cloud?.transportPath === "https_pinned"
              ? "HTTPS Pinned"
              : "Relay"
        const cloudKex =
          cloud?.kexMode === "hybrid_x25519_mlkem768_v2"
            ? " · `ML-KEM-768`"
            : cloud?.kexMode === "x25519_v1"
              ? " · `X25519`"
              : ""
        const cloudLine = cloud
          ? `\n- **Cloud GPU Tunnel:** \`${cloud.kind}\` · **${cloud.hostLabel}**${cloud.gpuName ? ` (${cloud.gpuName})` : ""} · \`${cloudPath}\`${cloudKex} · \`${cloud.backend}\` · ZDR \`${cloud.zdr ? "ON" : "OFF"}\` · Secret Scrubbing **ON**`
          : ""
        emitReply(
          `Agent Q Split Routing Status:\n- **Brain (Inference):** \`${routing.inferenceTarget}\` ($0.00)${cloudLine}\n- **Tools (Execution):** \`${routing.executionTarget}\` (\`${routing.executionCwd}\`)\n- **Secret Egress Policy:** \`${routing.secretEgressPolicy}\`\n- **Failover Policy:** \`${routing.failoverPolicy}\``
        )
        return true
      }
      if (inferCmd.action === "qualify") {
        const res = await qualifyInferenceHostForRuntime(rt, inferCmd.target)
        emitReply(
          res["ok"] === true
            ? `Qualification passed for **${String(res["hostLabel"] ?? "host")}**: \`${JSON.stringify(res["qualify"] ?? res)}\``
            : `Qualification failed: ${String(res["error"] ?? "unknown error")}`
        )
        return true
      }
      const next = await applyInferenceTargetForRuntime(rt, inferCmd.target, input.conversationId)
      emitReply(
        `Agent Q inference (**Brain**) switched to **${next.inferenceTarget}** ($0.00). Tools continue running on **${next.executionTarget}** (\`${next.executionCwd}\`).`
      )
      return true
    }

    if (execCmd) {
      if (execCmd.action === "status" || execCmd.action === "list") {
        const routing = buildRoutingSnapshotForRuntime(rt, input.conversationId)
        const hosts = (await rt.agentQSplitRouter?.refreshHosts()) ?? []
        const listText =
          hosts.length > 0
            ? `\nConnected hosts: ${hosts.map((h) => `\`${h.hostLabel}\``).join(", ")}`
            : ""
        emitReply(
          `Agent Q Execution World (**Tools**): **${routing.executionTarget}** (\`${routing.executionCwd}\`)${listText}\nSwitch with \`/exec local\` or \`/exec <host> [path]\`.`
        )
        return true
      }
      const next = await applyExecutionTargetForRuntime(
        rt,
        execCmd.target,
        execCmd.cwd,
        input.conversationId
      )
      emitReply(
        `Agent Q tool execution (**Tools**) switched to **${next.executionTarget}** (\`${next.executionCwd}\`). Inference continues streaming from **${next.inferenceTarget}** ($0.00).`
      )
      return true
    }
  } catch (err) {
    const safeMsg = redactCloudTunnelInvitesInText(err instanceof Error ? err.message : String(err))
    emitReply(`Split routing error: ${safeMsg}`)
    return true
  }
  return false
}
