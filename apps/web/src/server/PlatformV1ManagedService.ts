// Firm reason: 1 (Effect v4 control-plane service for Wave 5 Managed Agents, Managed Sessions, Events/SSE, Threads, Session Resources, Environments, and Deployments/Runs).
import { Context, Effect, Layer } from "effect"
import type { V1UpsertAgentRequest } from "@openagentsinc/shared/platform-v1.ts"
import type { ProResourceOwnerScope } from "@openagentsinc/shared/pro-context.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { InteractionService, type InteractionServiceApi } from "./InteractionService.ts"
import { PlatformV1Error } from "./PlatformV1CoreService.ts"
import {
  makePrefixedId,
  parsePoolSettings,
  resolveEffectivePoolKey,
  toAgentVersionWire,
  toAgentWire,
  toDeploymentRunWire,
  toDeploymentWire,
  toEnvironmentWire,
  toEventWire,
  toIso,
  toResourceWire,
  toSessionWire,
  toThreadWire,
  type DeploymentRunPoolPosition,
  type DeploymentRunStatus,
  type ListDeploymentRunsFilter,
  type PlatformV1ManagedServiceApi,
  type StoredAgentDoc,
  type StoredAgentVersionDoc,
  type StoredDeploymentDoc,
  type StoredDeploymentRunDoc,
  type StoredEnvironmentDoc,
  type StoredManagedEventDoc,
  type StoredManagedSessionDoc,
  type StoredManagedThreadDoc,
  type StoredSessionResourceDoc,
  type TriggerDeploymentRunOptions,
  type UpsertDeploymentWithPoolInput
} from "./platformV1ManagedTypes.ts"
import { hydrateAgentsFromConvex } from "./proConvexReadThrough.ts"

export type {
  DeploymentRunPoolPosition,
  DeploymentRunStatus,
  ListDeploymentRunsFilter,
  PlatformV1ManagedServiceApi,
  TriggerDeploymentRunOptions,
  UpsertDeploymentWithPoolInput
}

const makePlatformV1ManagedServiceImpl = (deps: {
  readonly interactionService: InteractionServiceApi
  readonly convexClient?: ConvexAdminClientApi | null | undefined
}): PlatformV1ManagedServiceApi => {
  const { interactionService, convexClient } = deps

  const agents = new Map<string, StoredAgentDoc>()
  const agentVersions = new Map<string, Array<StoredAgentVersionDoc>>()
  const sessions = new Map<string, StoredManagedSessionDoc>()
  const sessionThreads = new Map<string, Map<string, StoredManagedThreadDoc>>()
  const sessionEvents = new Map<string, Array<StoredManagedEventDoc>>()
  const sessionResources = new Map<string, Map<string, StoredSessionResourceDoc>>()
  const environments = new Map<string, StoredEnvironmentDoc>()
  const deployments = new Map<string, StoredDeploymentDoc>()
  const deploymentRuns = new Map<string, StoredDeploymentRunDoc>()
  let deploymentRunSeq = 0

  const promotePoolQueue = (
    ownerScope: ProResourceOwnerScope,
    ownerId: string,
    poolKey: string | undefined,
    nowMs: number
  ): void => {
    if (!poolKey) return
    const queuedInPool = Array.from(deploymentRuns.values())
      .filter(
        (r) =>
          r.ownerScope === ownerScope &&
          r.ownerId === ownerId &&
          r.concurrencyPoolKey === poolKey &&
          r.status === "queued"
      )
      .sort((a, b) => a.createdMs - b.createdMs || a.seq - b.seq)

    for (const candidate of queuedInPool) {
      const candDepl = deployments.get(candidate.deploymentId)
      const cap = candDepl?.maxConcurrentRuns
      const runningCount = Array.from(deploymentRuns.values()).filter(
        (r) =>
          r.ownerScope === ownerScope &&
          r.ownerId === ownerId &&
          r.concurrencyPoolKey === poolKey &&
          r.status === "running"
      ).length
      if (cap !== undefined && runningCount >= cap) {
        break
      }
      candidate.status = "running"
      candidate.poolPosition = "running"
      const sess = sessions.get(candidate.sessionId)
      if (sess && sess.status !== "archived" && sess.status !== "terminated") {
        sessions.set(sess.sessionId, { ...sess, status: "running", updatedMs: nowMs })
      }
    }
  }

  const settleDeploymentRunsBySession = (
    sessionId: string,
    terminalStatus: "completed" | "stopped" | "failed"
  ): void => {
    const nowMs = Date.now()
    for (const r of deploymentRuns.values()) {
      if (r.sessionId === sessionId && (r.status === "running" || r.status === "queued")) {
        r.status = terminalStatus
        r.poolPosition = undefined
        r.endedMs = nowMs
        promotePoolQueue(r.ownerScope, r.ownerId, r.concurrencyPoolKey, nowMs)
      }
    }
  }

  const requireAgent = (accountId: string, agentId: string): Effect.Effect<StoredAgentDoc, PlatformV1Error> =>
    Effect.gen(function*() {
      const a = agents.get(agentId.trim())
      if (!a || (a.ownerScope === "account" && a.ownerId !== accountId)) {
        return yield* Effect.fail(new PlatformV1Error(`Agent "${agentId}" not found.`, 404, "not_found_error"))
      }
      return a
    })

  const requireSession = (
    accountId: string,
    sessionId: string
  ): Effect.Effect<StoredManagedSessionDoc, PlatformV1Error> =>
    Effect.gen(function*() {
      const s = sessions.get(sessionId.trim())
      if (!s || (s.ownerScope === "account" && s.ownerId !== accountId)) {
        return yield* Effect.fail(
          new PlatformV1Error(`Session "${sessionId}" not found.`, 404, "session_not_found")
        )
      }
      return s
    })

  const upsertAgentInternal = (
    accountId: string,
    agentId: string | null,
    req: V1UpsertAgentRequest
  ): Effect.Effect<Record<string, unknown>, PlatformV1Error> =>
    Effect.gen(function*() {
      const id = agentId?.trim() || makePrefixedId("agent")
      const existing = agents.get(id)
      if (agentId && !existing) {
        return yield* Effect.fail(new PlatformV1Error(`Agent "${agentId}" not found.`, 404, "not_found_error"))
      }
      if (existing?.status === "archived") {
        return yield* Effect.fail(new PlatformV1Error("Agent is archived.", 409, "agent_archived"))
      }
      if (
        req.expected_version !== undefined &&
        existing &&
        existing.version !== req.expected_version
      ) {
        return yield* Effect.fail(
          new PlatformV1Error(
            `Agent version conflict: expected v${req.expected_version}, current is v${existing.version}.`,
            409,
            "version_conflict"
          )
        )
      }
      const nowMs = Date.now()
      const nextVer = (existing?.version ?? 0) + 1
      const agentVersionId = makePrefixedId("agentv")
      const ownerScope =
        existing?.ownerScope ??
        req.owner_scope ??
        (req.project_id ? "project" : req.team_id ? "team" : "account")
      const ownerId =
        existing?.ownerId ?? req.owner_id ?? req.project_id ?? req.team_id ?? accountId

      const doc: StoredAgentDoc = {
        agentId: id,
        ownerScope,
        ownerId,
        ...(req.project_id ?? existing?.projectId ? { projectId: req.project_id ?? existing?.projectId } : {}),
        ...(req.team_id ?? existing?.teamId ? { teamId: req.team_id ?? existing?.teamId } : {}),
        version: nextVer,
        name: req.name.trim(),
        ...(req.description !== undefined ? { description: req.description.trim() } : existing?.description ? { description: existing.description } : {}),
        model: req.model.trim(),
        ...(req.effort ? { effort: req.effort } : {}),
        ...(req.inference_geo ? { inferenceGeo: req.inference_geo } : {}),
        ...(req.system !== undefined ? { system: req.system } : existing?.system ? { system: existing.system } : {}),
        tools: req.tools ? [...req.tools] : existing?.tools ?? [],
        skills: req.skills ? [...req.skills] : existing?.skills ?? [],
        mcpServers: req.mcp_servers ? [...req.mcp_servers] : existing?.mcpServers ?? [],
        ...(req.multiagent ? { multiagent: { ...req.multiagent } } : {}),
        ...(req.autonomy ? { autonomy: { ...req.autonomy } } : {}),
        status: "active",
        metadata: req.metadata ? { ...existing?.metadata, ...req.metadata } : existing?.metadata ?? {},
        createdMs: existing?.createdMs ?? nowMs,
        updatedMs: nowMs
      }
      const verDoc: StoredAgentVersionDoc = {
        agentVersionId,
        agentId: id,
        version: nextVer,
        name: doc.name,
        ...(doc.description ? { description: doc.description } : {}),
        model: doc.model,
        ...(doc.effort ? { effort: doc.effort } : {}),
        ...(doc.inferenceGeo ? { inferenceGeo: doc.inferenceGeo } : {}),
        ...(doc.system ? { system: doc.system } : {}),
        tools: [...doc.tools],
        skills: [...doc.skills],
        mcpServers: [...doc.mcpServers],
        ...(doc.multiagent ? { multiagent: doc.multiagent } : {}),
        ...(doc.autonomy ? { autonomy: doc.autonomy } : {}),
        createdMs: nowMs
      }
      agents.set(id, doc)
      const list = agentVersions.get(id) ?? []
      list.unshift(verDoc)
      agentVersions.set(id, list)

      if (convexClient) {
        yield* convexClient
          .mutation("managedAgents:upsertAgentInternal", {
            agentId: doc.agentId,
            agentVersionId,
            ownerScope,
            ownerId,
            ...(doc.projectId ? { projectId: doc.projectId } : {}),
            ...(doc.teamId ? { teamId: doc.teamId } : {}),
            ...(req.expected_version !== undefined ? { expectedVersion: req.expected_version } : {}),
            name: doc.name,
            ...(doc.description ? { description: doc.description } : {}),
            model: doc.model,
            toolsJson: JSON.stringify(doc.tools),
            skillsJson: JSON.stringify(doc.skills),
            mcpServersJson: JSON.stringify(doc.mcpServers),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      return toAgentWire(doc)
    })

  const createSessionImpl: PlatformV1ManagedServiceApi["createSession"] = (accountId, req) =>
    Effect.gen(function*() {
      const nowMs = Date.now()
      const sessionId = makePrefixedId("sesn")
      const primaryThreadId = makePrefixedId("sthr")
      const linkedAgent = req.agent_id ? agents.get(req.agent_id.trim()) : undefined
      const ownerScope =
        req.owner_scope ?? (req.project_id ? "project" : req.team_id ? "team" : "account")
      const ownerId = req.owner_id ?? req.project_id ?? req.team_id ?? accountId
      const snapshot = linkedAgent
        ? {
            agentId: linkedAgent.agentId,
            version: req.agent_version ?? linkedAgent.version,
            model: linkedAgent.model,
            ...(req.agent_overrides ?? {})
          }
        : { model: "gemini-4-neon", ...(req.agent_overrides ?? {}) }

      const doc: StoredManagedSessionDoc = {
        sessionId,
        primaryThreadId,
        ownerScope,
        ownerId,
        ...(req.project_id ? { projectId: req.project_id } : {}),
        ...(req.team_id ? { teamId: req.team_id } : {}),
        title: (req.title ?? linkedAgent?.name ?? "Managed Session").trim(),
        ...(linkedAgent ? { agentId: linkedAgent.agentId, agentVersion: req.agent_version ?? linkedAgent.version } : {}),
        agentSnapshot: snapshot,
        ...(req.environment_id ? { environmentId: req.environment_id } : {}),
        ...(req.desktop_host_id ? { desktopHostId: req.desktop_host_id } : {}),
        vaultIds: req.vault_ids ? [...req.vault_ids] : [],
        memoryStoreIds: req.memory_store_ids ? [...req.memory_store_ids] : [],
        status: "idle",
        ...(req.budget_usd_micros !== undefined ? { budgetUsdMicros: req.budget_usd_micros } : {}),
        costUsdMicros: 0,
        metadata: req.metadata ? { ...req.metadata } : {},
        createdMs: nowMs,
        updatedMs: nowMs
      }
      const primaryThread: StoredManagedThreadDoc = {
        threadId: primaryThreadId,
        sessionId,
        role: "coordinator",
        status: "idle",
        createdMs: nowMs,
        updatedMs: nowMs
      }
      sessions.set(sessionId, doc)
      sessionThreads.set(sessionId, new Map([[primaryThreadId, primaryThread]]))
      sessionEvents.set(sessionId, [])
      sessionResources.set(sessionId, new Map())

      if (req.environment_id) {
        const env = environments.get(req.environment_id.trim())
        if (env) {
          env.workItems.unshift({
            workId: makePrefixedId("envk"),
            sessionId,
            status: "running",
            startedMs: nowMs
          })
        }
      }

      if (convexClient) {
        yield* convexClient
          .mutation("managedAgents:createManagedSessionInternal", {
            sessionId,
            primaryThreadId,
            ownerScope,
            ownerId,
            ...(doc.projectId ? { projectId: doc.projectId } : {}),
            ...(doc.teamId ? { teamId: doc.teamId } : {}),
            title: doc.title,
            ...(doc.agentId ? { agentId: doc.agentId } : {}),
            ...(doc.agentVersion !== undefined ? { agentVersion: doc.agentVersion } : {}),
            agentSnapshotJson: JSON.stringify(snapshot),
            ...(doc.environmentId ? { environmentId: doc.environmentId } : {}),
            ...(doc.desktopHostId ? { desktopHostId: doc.desktopHostId } : {}),
            vaultIds: [...doc.vaultIds],
            memoryStoreIds: [...doc.memoryStoreIds],
            initialStatus: "idle",
            ...(doc.budgetUsdMicros !== undefined ? { budgetUsdMicros: doc.budgetUsdMicros } : {}),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      return toSessionWire(doc)
    })

  return {
    createAgent: (accountId, req) => upsertAgentInternal(accountId, null, req),
    listAgents: (accountId, includeArchived) =>
      Effect.gen(function*() {
        if (convexClient) {
          const remote = yield* hydrateAgentsFromConvex(convexClient, "account", accountId)
          for (const r of remote) {
            const aid = String(r["agentId"] ?? "")
            if (aid && !agents.has(aid)) {
              agents.set(aid, {
                agentId: aid,
                ownerScope: (r["ownerScope"] as ProResourceOwnerScope) ?? "account",
                ownerId: String(r["ownerId"] ?? accountId),
                version: Number(r["version"] ?? 1),
                name: String(r["name"] ?? ""),
                model: String(r["model"] ?? "gemini-4-neon"),
                tools: [],
                skills: [],
                mcpServers: [],
                status: r["status"] === "archived" ? "archived" : "active",
                metadata: {},
                createdMs: Number(r["createdMs"] ?? 0),
                updatedMs: Number(r["updatedMs"] ?? 0)
              })
            }
          }
        }
        return Array.from(agents.values())
          .filter(
            (a) =>
              (includeArchived || a.status === "active") &&
              (a.ownerId === accountId || a.ownerScope !== "account")
          )
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(toAgentWire)
      }),
    getAgent: (accountId, agentId) => requireAgent(accountId, agentId).pipe(Effect.map(toAgentWire)),
    updateAgent: (accountId, agentId, req) => upsertAgentInternal(accountId, agentId, req),
    archiveAgent: (accountId, agentId) =>
      Effect.gen(function*() {
        const existing = yield* requireAgent(accountId, agentId)
        const nowMs = Date.now()
        const updated: StoredAgentDoc = {
          ...existing,
          status: "archived",
          updatedMs: nowMs,
          archivedMs: existing.archivedMs ?? nowMs
        }
        agents.set(existing.agentId, updated)
        if (convexClient) {
          yield* convexClient
            .mutation("managedAgents:archiveAgentInternal", { agentId: existing.agentId, nowMs })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toAgentWire(updated)
      }),
    listAgentVersions: (accountId, agentId) =>
      Effect.gen(function*() {
        const existing = yield* requireAgent(accountId, agentId)
        return (agentVersions.get(existing.agentId) ?? []).map(toAgentVersionWire)
      }),

    createSession: createSessionImpl,
    listSessions: (accountId, includeArchived) =>
      Effect.sync(() =>
        Array.from(sessions.values())
          .filter(
            (s) =>
              (includeArchived || s.status !== "archived") &&
              (s.ownerId === accountId || s.ownerScope !== "account")
          )
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(toSessionWire)
      ),
    getSession: (accountId, sessionId) =>
      requireSession(accountId, sessionId).pipe(Effect.map(toSessionWire)),
    updateSession: (accountId, sessionId, req) =>
      Effect.gen(function*() {
        const existing = yield* requireSession(accountId, sessionId)
        const updated: StoredManagedSessionDoc = {
          ...existing,
          ...(req.title ? { title: req.title.trim() } : {}),
          ...(req.budget_usd_micros !== undefined ? { budgetUsdMicros: req.budget_usd_micros } : {}),
          metadata: req.metadata ? { ...existing.metadata, ...req.metadata } : existing.metadata,
          updatedMs: Date.now()
        }
        sessions.set(existing.sessionId, updated)
        return toSessionWire(updated)
      }),
    archiveSession: (accountId, sessionId) =>
      Effect.gen(function*() {
        const existing = yield* requireSession(accountId, sessionId)
        const nowMs = Date.now()
        const updated: StoredManagedSessionDoc = {
          ...existing,
          status: "archived",
          updatedMs: nowMs,
          archivedMs: existing.archivedMs ?? nowMs
        }
        sessions.set(existing.sessionId, updated)
        settleDeploymentRunsBySession(existing.sessionId, "completed")
        return toSessionWire(updated)
      }),
    deleteSession: (accountId, sessionId) =>
      Effect.gen(function*() {
        const existing = yield* requireSession(accountId, sessionId)
        sessions.delete(existing.sessionId)
        settleDeploymentRunsBySession(existing.sessionId, "stopped")
        return { id: existing.sessionId, type: "session_deleted", deleted: true }
      }),

    appendSessionEvents: (accountId, sessionId, req) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const list = sessionEvents.get(sess.sessionId) ?? []
        const nowMs = Date.now()
        const inserted: Array<StoredManagedEventDoc> = []

        for (const item of req.events) {
          const seq = list.length + 1
          const eventId = makePrefixedId("sevt")
          const threadId = (item.thread_id ?? "").trim() || sess.primaryThreadId
          const dataObj: Record<string, unknown> = {
            ...(item.data ?? {}),
            ...(item.content !== undefined ? { content: item.content } : {})
          }

          // Bridge human-in-the-loop Managed Session events to Project Interactions!
          let interactionId: string | undefined
          if (
            sess.projectId &&
            (item.type === "agent.tool_approval_required" || item.type === "agent.question")
          ) {
            const prompt =
              typeof dataObj["prompt"] === "string"
                ? dataObj["prompt"]
                : typeof item.content === "string"
                  ? item.content
                  : `Session ${sess.title} requested ${item.type}`
            const createdIxn = yield* interactionService
              .createInteraction(accountId, sess.projectId, {
                kind: item.type === "agent.tool_approval_required" ? "approval" : "question",
                title: sess.title,
                prompt,
                targetKind: "managed_session",
                targetId: sess.sessionId,
                targetSubId: threadId,
                channel: "in_app"
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (createdIxn) {
              interactionId = createdIxn.interaction.interactionId
            }
          }

          const evDoc: StoredManagedEventDoc = {
            eventId,
            sessionId: sess.sessionId,
            threadId,
            seq,
            type: item.type,
            data: dataObj,
            ...(interactionId ? { interactionId } : {}),
            createdMs: nowMs + inserted.length
          }
          list.push(evDoc)
          inserted.push(evDoc)
        }

        sessionEvents.set(sess.sessionId, list)
        const hasTerminalEvent = req.events.some(
          (ev) =>
            ev.type === "session.completed" ||
            ev.type === "session.stopped" ||
            ev.type === "session.terminated"
        )
        const nextStatus: StoredManagedSessionDoc["status"] = hasTerminalEvent
          ? "terminated"
          : "running"
        const updatedSess: StoredManagedSessionDoc = {
          ...sess,
          status: nextStatus,
          updatedMs: Date.now()
        }
        sessions.set(sess.sessionId, updatedSess)
        if (hasTerminalEvent) {
          settleDeploymentRunsBySession(sess.sessionId, "completed")
        }

        if (convexClient) {
          yield* convexClient
            .mutation("managedAgents:appendManagedSessionEventsInternal", {
              sessionId: sess.sessionId,
              events: inserted.map((e) => ({
                eventId: e.eventId,
                threadId: e.threadId,
                eventType: e.type,
                payloadJson: JSON.stringify(e.data),
                ...(e.interactionId ? { interactionId: e.interactionId } : {}),
                isSettleEvent: false,
                processedAtMs: e.createdMs
              })),
              nextStatus: "running",
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }

        return {
          data: inserted.map(toEventWire),
          session: toSessionWire(updatedSess)
        }
      }),

    listSessionEvents: (accountId, sessionId, threadId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const list = sessionEvents.get(sess.sessionId) ?? []
        const cleanTid = (threadId ?? "").trim()
        return list
          .filter((e) => (cleanTid ? e.threadId === cleanTid : true))
          .map(toEventWire)
      }),

    formatSessionEventsSse: (accountId, sessionId, threadId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const list = sessionEvents.get(sess.sessionId) ?? []
        const cleanTid = (threadId ?? "").trim()
        const filtered = list.filter((e) => (cleanTid ? e.threadId === cleanTid : true))
        const frames = filtered.map(
          (e) => `id: ${e.eventId}\nevent: ${e.type}\ndata: ${JSON.stringify(toEventWire(e))}\n\n`
        )
        frames.push(
          `event: session.status\ndata: ${JSON.stringify({ session_id: sess.sessionId, status: sess.status })}\n\n`
        )
        return frames.join("")
      }),

    listSessionThreads: (accountId, sessionId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const map = sessionThreads.get(sess.sessionId) ?? new Map()
        return Array.from(map.values()).map(toThreadWire)
      }),

    getSessionThread: (accountId, sessionId, threadId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const t = sessionThreads.get(sess.sessionId)?.get(threadId.trim())
        if (!t) {
          return yield* Effect.fail(
            new PlatformV1Error(`Thread "${threadId}" not found.`, 404, "not_found_error")
          )
        }
        return toThreadWire(t)
      }),

    archiveSessionThread: (accountId, sessionId, threadId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const map = sessionThreads.get(sess.sessionId)
        const t = map?.get(threadId.trim())
        if (!t || !map) {
          return yield* Effect.fail(
            new PlatformV1Error(`Thread "${threadId}" not found.`, 404, "not_found_error")
          )
        }
        const updated: StoredManagedThreadDoc = {
          ...t,
          status: "archived",
          updatedMs: Date.now()
        }
        map.set(t.threadId, updated)
        return toThreadWire(updated)
      }),

    upsertSessionResource: (accountId, sessionId, req, explicitResourceId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const resourceId = explicitResourceId?.trim() || makePrefixedId("sres")
        let resMap = sessionResources.get(sess.sessionId)
        if (!resMap) {
          resMap = new Map()
          sessionResources.set(sess.sessionId, resMap)
        }
        const existing = resMap.get(resourceId)
        const nowMs = Date.now()
        const doc: StoredSessionResourceDoc = {
          resourceId,
          sessionId: sess.sessionId,
          kind: req.kind,
          sourceRefId: req.source_ref_id.trim(),
          mountPath: req.mount_path.trim(),
          accessMode: req.access_mode ?? "read_only",
          ...(req.repo_ref ? { repoRef: req.repo_ref.trim() } : {}),
          createdMs: existing?.createdMs ?? nowMs,
          updatedMs: nowMs
        }
        resMap.set(resourceId, doc)
        if (convexClient) {
          yield* convexClient
            .mutation("managedAgents:upsertManagedSessionResourceInternal", {
              resourceId,
              sessionId: sess.sessionId,
              kind: doc.kind,
              sourceRefId: doc.sourceRefId,
              mountPath: doc.mountPath,
              accessMode: doc.accessMode,
              ...(doc.repoRef ? { repoRef: doc.repoRef } : {}),
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toResourceWire(doc)
      }),

    listSessionResources: (accountId, sessionId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        return Array.from(sessionResources.get(sess.sessionId)?.values() ?? []).map(toResourceWire)
      }),

    getSessionResource: (accountId, sessionId, resourceId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const r = sessionResources.get(sess.sessionId)?.get(resourceId.trim())
        if (!r) {
          return yield* Effect.fail(
            new PlatformV1Error(`Resource "${resourceId}" not found.`, 404, "not_found_error")
          )
        }
        return toResourceWire(r)
      }),

    deleteSessionResource: (accountId, sessionId, resourceId) =>
      Effect.gen(function*() {
        const sess = yield* requireSession(accountId, sessionId)
        const map = sessionResources.get(sess.sessionId)
        if (!map?.has(resourceId.trim())) {
          return yield* Effect.fail(
            new PlatformV1Error(`Resource "${resourceId}" not found.`, 404, "not_found_error")
          )
        }
        map.delete(resourceId.trim())
        return { id: resourceId.trim(), type: "session_resource_deleted", deleted: true }
      }),

    createEnvironment: (accountId, req) =>
      Effect.sync(() => {
        const nowMs = Date.now()
        const environmentId = makePrefixedId("env")
        const doc: StoredEnvironmentDoc = {
          environmentId,
          accountId,
          ...(req.project_id ? { projectId: req.project_id } : {}),
          ...(req.team_id ? { teamId: req.team_id } : {}),
          name: req.name.trim(),
          description: (req.description ?? "").trim(),
          kind: req.kind ?? (req.desktop_host_id ? "self_hosted" : "cloud"),
          networkingType: req.networking_type ?? "limited",
          allowedHosts: req.allowed_hosts ? [...req.allowed_hosts] : [],
          packages: req.packages ? [...req.packages] : [],
          ...(req.desktop_host_id ? { desktopHostId: req.desktop_host_id } : {}),
          status: "active",
          metadata: req.metadata ? { ...req.metadata } : {},
          workItems: [],
          createdMs: nowMs,
          updatedMs: nowMs
        }
        environments.set(environmentId, doc)
        return toEnvironmentWire(doc)
      }),

    listEnvironments: (accountId, includeArchived) =>
      Effect.sync(() =>
        Array.from(environments.values())
          .filter((e) => e.accountId === accountId && (includeArchived || e.status === "active"))
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(toEnvironmentWire)
      ),

    getEnvironment: (accountId, envId) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        return toEnvironmentWire(e)
      }),

    updateEnvironment: (accountId, envId, req) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        const updated: StoredEnvironmentDoc = {
          ...e,
          name: req.name.trim() || e.name,
          description: req.description !== undefined ? req.description.trim() : e.description,
          networkingType: req.networking_type ?? e.networkingType,
          allowedHosts: req.allowed_hosts ? [...req.allowed_hosts] : e.allowedHosts,
          packages: req.packages ? [...req.packages] : e.packages,
          metadata: req.metadata ? { ...e.metadata, ...req.metadata } : e.metadata,
          updatedMs: Date.now()
        }
        environments.set(e.environmentId, updated)
        return toEnvironmentWire(updated)
      }),

    archiveEnvironment: (accountId, envId) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        const nowMs = Date.now()
        const updated: StoredEnvironmentDoc = {
          ...e,
          status: "archived",
          updatedMs: nowMs,
          archivedMs: e.archivedMs ?? nowMs
        }
        environments.set(e.environmentId, updated)
        return toEnvironmentWire(updated)
      }),

    deleteEnvironment: (accountId, envId) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        environments.delete(e.environmentId)
        return { id: e.environmentId, type: "environment_deleted", deleted: true }
      }),

    listEnvironmentWork: (accountId, envId) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        return e.workItems.map((w) => ({
          id: w.workId,
          type: "environment_work",
          environment_id: e.environmentId,
          session_id: w.sessionId ?? null,
          status: w.status,
          started_at: toIso(w.startedMs),
          stopped_at: w.stoppedMs !== undefined ? toIso(w.stoppedMs) : null
        }))
      }),

    getEnvironmentWorkStats: (accountId, envId) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        const running = e.workItems.filter((w) => w.status === "running").length
        const stopped = e.workItems.filter((w) => w.status === "stopped").length
        return {
          environment_id: e.environmentId,
          running_count: running,
          stopped_count: stopped,
          total_count: e.workItems.length
        }
      }),

    stopEnvironmentWork: (accountId, envId, workId) =>
      Effect.gen(function*() {
        const e = environments.get(envId.trim())
        if (!e || e.accountId !== accountId) {
          return yield* Effect.fail(
            new PlatformV1Error(`Environment "${envId}" not found.`, 404, "not_found_error")
          )
        }
        const w = e.workItems.find((item) => item.workId === workId.trim())
        if (!w) {
          return yield* Effect.fail(
            new PlatformV1Error(`Work item "${workId}" not found.`, 404, "not_found_error")
          )
        }
        w.status = "stopped"
        w.stoppedMs = Date.now()
        if (w.sessionId) {
          settleDeploymentRunsBySession(w.sessionId, "stopped")
        }
        return {
          id: w.workId,
          type: "environment_work",
          environment_id: e.environmentId,
          status: w.status,
          stopped_at: toIso(w.stoppedMs)
        }
      }),

    createDeployment: (accountId, req) =>
      Effect.gen(function*() {
        const nowMs = Date.now()
        const deploymentId = makePrefixedId("depl")
        const ownerScope =
          req.owner_scope ?? (req.project_id ? "project" : req.team_id ? "team" : "account")
        const ownerId = req.owner_id ?? req.project_id ?? req.team_id ?? accountId
        const poolSettings = parsePoolSettings(req)
        const doc: StoredDeploymentDoc = {
          deploymentId,
          ownerScope,
          ownerId,
          ...(req.project_id ? { projectId: req.project_id } : {}),
          ...(req.team_id ? { teamId: req.team_id } : {}),
          name: req.name.trim(),
          agentId: req.agent_id.trim(),
          ...(req.agent_version !== undefined ? { agentVersion: req.agent_version } : {}),
          environmentId: req.environment_id.trim(),
          vaultIds: req.vault_ids ? [...req.vault_ids] : [],
          memoryStoreIds: req.memory_store_ids ? [...req.memory_store_ids] : [],
          triggerKind: req.trigger_kind ?? "manual",
          ...(req.cron_expression ? { cronExpression: req.cron_expression } : {}),
          ...(req.timezone ? { timezone: req.timezone } : {}),
          ...poolSettings,
          ...(req.budget_usd_micros !== undefined ? { budgetUsdMicros: req.budget_usd_micros } : {}),
          status: "active",
          metadata: req.metadata ? { ...req.metadata } : {},
          createdMs: nowMs,
          updatedMs: nowMs
        }
        deployments.set(deploymentId, doc)
        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:upsertDeploymentInternal", {
              deploymentId,
              ownerScope,
              ownerId,
              ...(doc.projectId ? { projectId: doc.projectId } : {}),
              ...(doc.teamId ? { teamId: doc.teamId } : {}),
              name: doc.name,
              agentId: doc.agentId,
              ...(doc.agentVersion !== undefined ? { agentVersion: doc.agentVersion } : {}),
              environmentId: doc.environmentId,
              vaultIds: [...doc.vaultIds],
              memoryStoreIds: [...doc.memoryStoreIds],
              resourcesJson: "[]",
              initialEventsJson: "[]",
              triggerKind: doc.triggerKind,
              ...(doc.cronExpression ? { cronExpression: doc.cronExpression } : {}),
              ...(doc.timezone ? { timezone: doc.timezone } : {}),
              ...(doc.budgetUsdMicros !== undefined ? { budgetUsdMicros: doc.budgetUsdMicros } : {}),
              status: "active",
              actorAccountId: accountId,
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toDeploymentWire(doc)
      }),

    listDeployments: (accountId, includeArchived) =>
      Effect.sync(() =>
        Array.from(deployments.values())
          .filter(
            (d) =>
              (includeArchived || d.status !== "archived") &&
              (d.ownerId === accountId || d.ownerScope !== "account")
          )
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(toDeploymentWire)
      ),

    getDeployment: (accountId, deploymentId) =>
      Effect.gen(function*() {
        const d = deployments.get(deploymentId.trim())
        if (!d || (d.ownerScope === "account" && d.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment "${deploymentId}" not found.`, 404, "not_found_error")
          )
        }
        return toDeploymentWire(d)
      }),

    updateDeployment: (accountId, deploymentId, req) =>
      Effect.gen(function*() {
        const d = deployments.get(deploymentId.trim())
        if (!d || (d.ownerScope === "account" && d.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment "${deploymentId}" not found.`, 404, "not_found_error")
          )
        }
        const poolSettings = parsePoolSettings(req, {
          concurrencyPoolKey: d.concurrencyPoolKey,
          maxConcurrentRuns: d.maxConcurrentRuns
        })
        const updated: StoredDeploymentDoc = {
          ...d,
          name: req.name.trim() || d.name,
          agentId: req.agent_id.trim() || d.agentId,
          environmentId: req.environment_id.trim() || d.environmentId,
          vaultIds: req.vault_ids ? [...req.vault_ids] : d.vaultIds,
          memoryStoreIds: req.memory_store_ids ? [...req.memory_store_ids] : d.memoryStoreIds,
          ...poolSettings,
          updatedMs: Date.now()
        }
        deployments.set(d.deploymentId, updated)
        return toDeploymentWire(updated)
      }),

    setDeploymentStatus: (accountId, deploymentId, status) =>
      Effect.gen(function*() {
        const d = deployments.get(deploymentId.trim())
        if (!d || (d.ownerScope === "account" && d.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment "${deploymentId}" not found.`, 404, "not_found_error")
          )
        }
        const nowMs = Date.now()
        const updated: StoredDeploymentDoc = {
          ...d,
          status,
          updatedMs: nowMs,
          ...(status === "archived" ? { archivedMs: d.archivedMs ?? nowMs } : {})
        }
        deployments.set(d.deploymentId, updated)
        return toDeploymentWire(updated)
      }),

    triggerDeploymentRun: (accountId, deploymentId, opts) =>
      Effect.gen(function*() {
        const d = deployments.get(deploymentId.trim())
        if (!d || (d.ownerScope === "account" && d.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment "${deploymentId}" not found.`, 404, "not_found_error")
          )
        }
        if (d.status !== "active") {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment "${deploymentId}" is ${d.status}.`, 409, "deployment_not_active")
          )
        }

        const subjectKey = (opts?.subjectKey ?? opts?.subject_key ?? "").trim() || undefined
        const shouldDedupe = opts?.dedupeActiveSubject ?? true
        if (subjectKey && shouldDedupe) {
          const existingActive = Array.from(deploymentRuns.values()).find(
            (r) =>
              r.ownerScope === d.ownerScope &&
              r.ownerId === d.ownerId &&
              r.subjectKey === subjectKey &&
              (r.status === "running" || r.status === "queued")
          )
          if (existingActive) {
            return { ...toDeploymentRunWire(existingActive), deduped: true }
          }
        }

        const poolKey = resolveEffectivePoolKey(d)
        const maxConcurrent = d.maxConcurrentRuns
        const runningInPool =
          poolKey !== undefined
            ? Array.from(deploymentRuns.values()).filter(
                (r) =>
                  r.ownerScope === d.ownerScope &&
                  r.ownerId === d.ownerId &&
                  r.concurrencyPoolKey === poolKey &&
                  r.status === "running"
              ).length
            : 0
        const isQueued =
          poolKey !== undefined && maxConcurrent !== undefined && runningInPool >= maxConcurrent
        const initialStatus: DeploymentRunStatus = isQueued ? "queued" : "running"
        const poolPosition: DeploymentRunPoolPosition = isQueued ? "queued" : "running"

        const createdSession = yield* createSessionImpl(accountId, {
          title: `${d.name} Run`,
          agent_id: d.agentId,
          ...(d.agentVersion !== undefined ? { agent_version: d.agentVersion } : {}),
          environment_id: d.environmentId,
          vault_ids: [...d.vaultIds],
          memory_store_ids: [...d.memoryStoreIds],
          ...(d.budgetUsdMicros !== undefined ? { budget_usd_micros: d.budgetUsdMicros } : {}),
          ...(d.projectId ? { project_id: d.projectId } : {}),
          ...(d.teamId ? { team_id: d.teamId } : {})
        })
        const sessionId = String(createdSession["id"])
        const nowMs = Date.now()
        const savedSession = sessions.get(sessionId)
        if (savedSession) {
          sessions.set(sessionId, {
            ...savedSession,
            status: isQueued ? "rescheduling" : "running",
            updatedMs: nowMs
          })
        }

        const deploymentRunId = makePrefixedId("drun")
        deploymentRunSeq += 1
        const triggerType = opts?.triggerType ?? "manual"
        const runDoc: StoredDeploymentRunDoc = {
          deploymentRunId,
          deploymentId: d.deploymentId,
          ownerScope: d.ownerScope,
          ownerId: d.ownerId,
          ...(d.projectId ? { projectId: d.projectId } : {}),
          triggerType,
          ...(subjectKey ? { subjectKey } : {}),
          ...(poolKey ? { concurrencyPoolKey: poolKey } : {}),
          status: initialStatus,
          poolPosition,
          sessionId,
          seq: deploymentRunSeq,
          createdMs: nowMs
        }
        deploymentRuns.set(deploymentRunId, runDoc)

        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:recordDeploymentRunInternal", {
              deploymentRunId,
              deploymentId: d.deploymentId,
              ownerScope: d.ownerScope,
              ownerId: d.ownerId,
              ...(d.projectId ? { projectId: d.projectId } : {}),
              triggerType,
              sessionId,
              agentSnapshotJson: JSON.stringify({ agentId: d.agentId }),
              createdMs: nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return { ...toDeploymentRunWire(runDoc), deduped: false }
      }),

    completeDeploymentRun: (accountId, runId, opts) =>
      Effect.gen(function*() {
        const r = deploymentRuns.get(runId.trim())
        if (!r || (r.ownerScope === "account" && r.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment run "${runId}" not found.`, 404, "not_found_error")
          )
        }
        const nowMs = Date.now()
        const terminalStatus = opts?.status ?? "completed"
        r.status = terminalStatus
        r.poolPosition = undefined
        r.endedMs = nowMs
        const sess = sessions.get(r.sessionId)
        if (sess && sess.status !== "archived" && sess.status !== "terminated") {
          sessions.set(sess.sessionId, { ...sess, status: "terminated", updatedMs: nowMs })
        }
        promotePoolQueue(r.ownerScope, r.ownerId, r.concurrencyPoolKey, nowMs)
        return toDeploymentRunWire(r)
      }),

    listDeploymentRuns: (accountId, deploymentIdOrFilter, opts) =>
      Effect.sync(() => {
        const filterObj: ListDeploymentRunsFilter =
          typeof deploymentIdOrFilter === "string"
            ? { deploymentId: deploymentIdOrFilter, ...(opts ?? {}) }
            : { ...(deploymentIdOrFilter ?? {}), ...(opts ?? {}) }
        const cleanDeplId = (filterObj.deploymentId ?? "").trim() || undefined
        const cleanSubject = (filterObj.subjectKey ?? "").trim() || undefined
        const cleanPool = (filterObj.concurrencyPoolKey ?? "").trim() || undefined

        return Array.from(deploymentRuns.values())
          .filter(
            (r) =>
              (r.ownerId === accountId || r.ownerScope !== "account") &&
              (!cleanDeplId || r.deploymentId === cleanDeplId) &&
              (!cleanSubject || r.subjectKey === cleanSubject) &&
              (!filterObj.status || r.status === filterObj.status) &&
              (!cleanPool || r.concurrencyPoolKey === cleanPool)
          )
          .sort((a, b) => b.createdMs - a.createdMs || b.seq - a.seq)
          .map(toDeploymentRunWire)
      }),

    getDeploymentRun: (accountId, runId) =>
      Effect.gen(function*() {
        const r = deploymentRuns.get(runId.trim())
        if (!r || (r.ownerScope === "account" && r.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Deployment run "${runId}" not found.`, 404, "not_found_error")
          )
        }
        return toDeploymentRunWire(r)
      })
  }
}

export class PlatformV1ManagedService extends Context.Service<
  PlatformV1ManagedService,
  PlatformV1ManagedServiceApi
>()("openagents/PlatformV1ManagedService") {
  static readonly layerMemory = (opts?: {
    readonly convexClient?: ConvexAdminClientApi | null | undefined
  }): Layer.Layer<PlatformV1ManagedService, never, InteractionService> =>
    Layer.effect(
      PlatformV1ManagedService,
      Effect.gen(function*() {
        const interactionService = yield* InteractionService
        return PlatformV1ManagedService.of(
          makePlatformV1ManagedServiceImpl({ interactionService, convexClient: opts?.convexClient ?? null })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) return PlatformV1ManagedService.layerMemory()
      return Layer.effect(
        PlatformV1ManagedService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const interactionService = yield* InteractionService
          return PlatformV1ManagedService.of(makePlatformV1ManagedServiceImpl({ interactionService, convexClient }))
        })
      ).pipe(Layer.provide(ConvexAdminClient.layer({ convexUrl: env.convexUrl, deployKey: env.deployKey })))
    })
  )
}
