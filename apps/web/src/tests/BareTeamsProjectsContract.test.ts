// @vitest-environment happy-dom
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  CoordinatorMessageRequest,
  CreateTeamRequest,
  InviteTeamMemberRequest,
  PatchProjectRequest,
  type ProjectRecord,
  SpawnProjectThreadRequest,
  UpdateTeamMemberRoleRequest,
  UpdateTeamRequest,
  UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { parseBareProjectItem } from "../client/components/BareTeamsProjects.ts"
import { executeVoiceToolCall, type VoiceToolHostDeps } from "../client/services/BareVoiceTools.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("BareTeamsProjects & BareVoiceTools wire contract against server schemas", () => {
  it("parses canonical EnvironmentRepo({ slug }) arrays without dropping secondary repos", () => {
    const parsed = parseBareProjectItem({
      id: "proj_pqc",
      teamId: "team_pqc",
      name: "PQC 101",
      githubRepo: "OpenAgentsInc/pqc",
      repos: [
        { slug: "OpenAgentsInc/pqc" },
        { slug: "OpenAgentsInc/openagents" },
        { slug: "OpenAgentsInc/psionic" },
        { slug: "OpenAgentsInc/coax" }
      ],
      visibility: "team",
      pinned: false,
      archived: false
    })
    assert.ok(parsed)
    assert.deepStrictEqual(parsed.repos, [
      "OpenAgentsInc/pqc",
      "OpenAgentsInc/openagents",
      "OpenAgentsInc/psionic",
      "OpenAgentsInc/coax"
    ])
  })

  it.effect(
    "BareVoiceTools create_project and list_projects round-trip cleanly against real ApiRoutes",
    () =>
      Effect.promise(async () => {
        const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
        const serverLayer = Layer.mergeAll(
          SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                Auth.layerDev(),
                SessionEventStore.layerMemory,
                EnvironmentStore.layerMemory,
                TeamProjectStore.layerMemory,
                GitHubConnectionStore.layerMemory,
                WorkOSService.layerDisabled,
                WorkerBackend.layerUnattached()
              )
            )
          ),
          DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
          WorkspaceService.layerFromEnv,
          HttpServer.layerServices
        )
        const { handler, dispose } = HttpRouter.toWebHandler(
          ApiRoutes.pipe(Layer.provide(serverLayer))
        )
        try {
          const teamRes = await handler(
            new Request("http://localhost/api/teams", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(
                Schema.decodeUnknownSync(CreateTeamRequest)({
                  name: "Open PQC",
                  plan: "pro"
                })
              )
            })
          )
          expect(teamRes.status).toBe(201)
          const { team } = (await teamRes.json()) as { team: { id: string; name: string; slug: string } }

          const deps: VoiceToolHostDeps = {
            getContext: () => ({
              userLabel: "Christopher David",
              userEmail: "chris@openagents.com",
              hasCloudAuth: true,
              hasElectronDesktop: true,
              activeTeamId: team.id,
              teams: [
                {
                  id: team.id,
                  name: team.name,
                  slug: team.slug,
                  description: "",
                  plan: "pro",
                  status: "active",
                  role: "owner",
                  memberCount: 1,
                  projectCount: 0,
                  updatedAtMs: 1
                }
              ],
              projects: [],
              activeProjectWorkspace: null,
              cwd: "",
              recentCwds: [],
              conversations: [],
              runningWork: [],
              creditsLabel: "$10.00",
              voiceName: "Sulafat"
            }),
            callCloudApi: async (method, path, body) => {
              const res = await handler(
                new Request(`http://localhost${path}`, {
                  method,
                  headers: body ? { "content-type": "application/json" } : {},
                  ...(body ? { body: JSON.stringify(body) } : {})
                })
              )
              const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
              return {
                ok: res.ok,
                data,
                error: res.ok ? null : String(data?.["error"] ?? `HTTP ${res.status}`)
              }
            },
            loadConversationPreview: async () => ({ ok: false, messages: [] }),
            invokeElectronIde: async () => null,
            dispatchCodingChat: async () => ({ ok: false, conversationId: "" }),
            navigate: () => {},
            refreshProjects: () => {}
          }

          const createRes = await executeVoiceToolCall(
            {
              id: "tc_create_pqc",
              name: "create_project",
              args: {
                name: "PQC 101",
                goal: "Ship post-quantum crypto",
                repos: [
                  "OpenAgentsInc/pqc",
                  "OpenAgentsInc/openagents",
                  "OpenAgentsInc/psionic",
                  "OpenAgentsInc/coax"
                ]
              }
            },
            deps
          )
          expect(createRes.status).toBe("done")
          expect(createRes.result["ok"]).toBe(true)

          const listRes = await executeVoiceToolCall(
            { id: "tc_list_pqc", name: "list_projects", args: {} },
            deps
          )
          expect(listRes.status).toBe("done")
          const listed = (listRes.result["projects"] ?? []) as ReadonlyArray<{
            readonly id: string
            readonly name: string
            readonly repos: ReadonlyArray<string>
          }>
          expect(listed).toHaveLength(1)
          expect(listed[0]?.name).toBe("PQC 101")
          expect(listed[0]?.repos).toEqual([
            "OpenAgentsInc/pqc",
            "OpenAgentsInc/openagents",
            "OpenAgentsInc/psionic",
            "OpenAgentsInc/coax"
          ])

          // Verify PATCH /api/projects/:id with PatchProjectRequest updates repos cleanly
          const projectId = listed[0]!.id
          const patchPayload: PatchProjectRequest = {
            repos: [{ slug: "OpenAgentsInc/pqc" }, { slug: "OpenAgentsInc/coax" }],
            githubRepo: "OpenAgentsInc/pqc"
          }
          const patchRes = await handler(
            new Request(`http://localhost/api/projects/${encodeURIComponent(projectId)}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(Schema.decodeUnknownSync(PatchProjectRequest)(patchPayload))
            })
          )
          expect(patchRes.status).toBe(200)
          const patched = (await patchRes.json()) as { project: ProjectRecord }
          expect(parseBareProjectItem(patched.project)?.repos).toEqual([
            "OpenAgentsInc/pqc",
            "OpenAgentsInc/coax"
          ])

          // Confirm invalid legacy `{ repo }` shape is explicitly rejected by UpsertProjectRequest
          expect(() =>
            Schema.decodeUnknownSync(UpsertProjectRequest)({
              name: "Bad",
              repos: [{ repo: "OpenAgentsInc/pqc" }]
            })
          ).toThrow()

          // Confirm other mutation schemas remain aligned with BareApp request shapes
          expect(
            Schema.decodeUnknownSync(UpdateTeamRequest)({ name: "Open PQC", plan: "pro" }).name
          ).toBe("Open PQC")
          expect(
            Schema.decodeUnknownSync(InviteTeamMemberRequest)({
              email: "alice@openagents.com",
              role: "member"
            }).role
          ).toBe("member")
          expect(Schema.decodeUnknownSync(UpdateTeamMemberRoleRequest)({ role: "admin" }).role).toBe(
            "admin"
          )
          expect(Schema.decodeUnknownSync(CoordinatorMessageRequest)({ text: "Ship it" }).text).toBe(
            "Ship it"
          )
          expect(
            Schema.decodeUnknownSync(SpawnProjectThreadRequest)({
              title: "Verify PQC",
              prompt: "Run tests"
            }).title
          ).toBe("Verify PQC")
        } finally {
          await dispose()
        }
      })
  )
})
