/**
 * Unit & round-trip RPC tests for `@openagentsinc/effect-acp` Skills extension
 * protocol schemas and helpers (`#14876` CS-07).
 */
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  ACP_SKILLS_METHODS,
  AcpProtocolError,
  SkillsChangedNotificationSchema,
  SkillsConfigWriteRequestSchema,
  SkillsConfigWriteResponseSchema,
  SkillsExtraRootsSetRequestSchema,
  SkillsExtraRootsSetResponseSchema,
  SkillsListRequestSchema,
  SkillsListResponseSchema,
  makeAcpClient,
  makeAcpRpcConnection,
  makeMemoryAcpTransportPair,
  notifyAcpSkillsChanged,
  registerAcpSkillsHandlers,
  requestAcpSkillsConfigWrite,
  requestAcpSkillsExtraRootsSet,
  requestAcpSkillsList,
  skillsChangedStreamFromRpc,
  type AcpSkillsChangedNotification
} from "./index.ts"

describe("@openagentsinc/effect-acp Skills protocol schemas & RPC round-trip (#14876 CS-07)", () => {
  it("exports canonical ACP_SKILLS_METHODS and encodes/decodes all four schemas strictly", () => {
    expect(ACP_SKILLS_METHODS.list).toBe("skills/list")
    expect(ACP_SKILLS_METHODS.configWrite).toBe("skills/config/write")
    expect(ACP_SKILLS_METHODS.extraRootsSet).toBe("skills/extraRoots/set")
    expect(ACP_SKILLS_METHODS.changed).toBe("skills/changed")

    const listReq = Schema.decodeUnknownSync(SkillsListRequestSchema)({
      cwd: "/workspace/repo",
      forceReload: true,
      extraRoots: ["/opt/skills"],
      includeDisabled: true
    })
    expect(listReq).toEqual({
      cwd: "/workspace/repo",
      forceReload: true,
      extraRoots: ["/opt/skills"],
      includeDisabled: true
    })

    const listRes = Schema.decodeUnknownSync(SkillsListResponseSchema)({
      skills: [
        {
          name: "deploy-preview",
          description: "Deploy staging preview",
          shortDescription: "Deploy preview",
          displayName: "Deploy Preview",
          skillPath: "/workspace/repo/.agents/skills/deploy-preview/SKILL.md",
          scope: "workspace",
          source: "workspace",
          sourceDir: ".agents/skills",
          enabled: true,
          disableModelInvocation: false,
          userInvocable: true,
          context: "inline",
          argumentHint: "<branch>",
          whenToUse: "When deploying staging previews",
          paths: ["apps/web/**"],
          sidecar: {
            interface: {
              displayName: "Deploy Preview",
              shortDescription: "Deploy preview",
              brandColor: "#00ff88"
            },
            policy: {
              allowImplicitInvocation: true,
              products: ["psionic-code", "desktop"]
            },
            dependencies: {
              tools: [{ type: "mcp", value: "cloudflare", transport: "http" }]
            }
          }
        }
      ],
      warnings: [
        {
          code: "SIDECAR_WARNING",
          message: "Unknown optional field ignored",
          skillPath: "/workspace/repo/.agents/skills/deploy-preview/SKILL.md"
        }
      ],
      roots: ["/workspace/repo/.agents/skills"]
    })
    expect(listRes.skills).toHaveLength(1)
    expect(listRes.skills[0]?.sidecar?.interface?.displayName).toBe("Deploy Preview")
    expect(listRes.warnings).toHaveLength(1)

    const writeReq = Schema.decodeUnknownSync(SkillsConfigWriteRequestSchema)({
      cwd: "/workspace/repo",
      scope: "project",
      rule: { name: "deploy-preview", enabled: false }
    })
    expect(writeReq.scope).toBe("project")
    expect(writeReq.rule.enabled).toBe(false)

    const writeRes = Schema.decodeUnknownSync(SkillsConfigWriteResponseSchema)({
      effectiveEnabled: false,
      writtenPath: "/workspace/repo/.openagents/settings.json"
    })
    expect(writeRes.effectiveEnabled).toBe(false)

    const rootsReq = Schema.decodeUnknownSync(SkillsExtraRootsSetRequestSchema)({
      cwd: "/workspace/repo",
      roots: ["/extra/one", "/extra/two"]
    })
    expect(rootsReq.roots).toEqual(["/extra/one", "/extra/two"])

    const rootsRes = Schema.decodeUnknownSync(SkillsExtraRootsSetResponseSchema)({
      roots: ["/extra/one", "/extra/two"]
    })
    expect(rootsRes.roots).toHaveLength(2)

    const changed = Schema.decodeUnknownSync(SkillsChangedNotificationSchema)({
      cwd: "/workspace/repo",
      roots: ["/workspace/repo/.agents/skills"],
      changedPath: "/workspace/repo/.agents/skills/deploy-preview/SKILL.md",
      timestamp: 1_765_000_000_000,
      revision: 3
    })
    expect(changed.revision).toBe(3)

    // Reject invalid scope or non-integer revision
    expect(() =>
      Schema.decodeUnknownSync(SkillsConfigWriteRequestSchema)({
        scope: "invalid-scope",
        rule: { name: "x", enabled: true }
      })
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(SkillsChangedNotificationSchema)({
        cwd: "/repo",
        roots: [],
        timestamp: 100,
        revision: 1.5
      })
    ).toThrow()
  })

  it("round-trips skills/list, skills/config/write, skills/extraRoots/set, and skills/changed over AcpRpcConnection and AcpClient", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const serverRpc = yield* makeAcpRpcConnection(pair.server)
          let currentRoots: ReadonlyArray<string> = ["/repo/.agents/skills"]
          let currentEnabled = true

          yield* registerAcpSkillsHandlers(serverRpc, {
            list: (params) =>
              Effect.succeed({
                skills:
                  params.includeDisabled || currentEnabled
                    ? [
                        {
                          name: "alpha",
                          description: "Alpha skill",
                          skillPath: "/repo/.agents/skills/alpha/SKILL.md",
                          scope: "workspace",
                          source: "workspace",
                          sourceDir: ".agents/skills",
                          enabled: currentEnabled
                        }
                      ]
                    : [],
                warnings: [],
                roots: currentRoots
              }),
            writeConfig: (params) =>
              Effect.gen(function* () {
                currentEnabled = params.rule.enabled
                const writtenPath = `/repo/.openagents/${params.scope === "local" ? "settings.local.json" : "settings.json"}`
                yield* notifyAcpSkillsChanged(serverRpc, {
                  cwd: params.cwd ?? "/repo",
                  roots: currentRoots,
                  changedPath: writtenPath,
                  timestamp: 1_765_000_000_100,
                  revision: 1
                })
                return { effectiveEnabled: currentEnabled, writtenPath }
              }),
            setExtraRoots: (params) =>
              Effect.gen(function* () {
                currentRoots = ["/repo/.agents/skills", ...params.roots]
                yield* notifyAcpSkillsChanged(serverRpc, {
                  cwd: params.cwd ?? "/repo",
                  roots: currentRoots,
                  timestamp: 1_765_000_000_200,
                  revision: 2
                })
                return { roots: params.roots }
              })
          })

          const listenerEvents: Array<AcpSkillsChangedNotification> = []
          const client = yield* makeAcpClient(pair.client, {
            onSkillsChanged: (ev) => {
              listenerEvents.push(ev)
            }
          })

          const streamCollector = yield* Effect.forkChild(
            skillsChangedStreamFromRpc(client.rpc).pipe(Stream.take(2), Stream.runCollect)
          )
          // Yield once so subscription fiber attaches before notifications fire
          const ready = yield* Deferred.make<void>()
          yield* Deferred.succeed(ready, undefined)
          yield* Deferred.await(ready)

          const listed1 = yield* client.skills.list({ cwd: "/repo" })
          expect(listed1.skills).toHaveLength(1)
          expect(listed1.skills[0]?.enabled).toBe(true)

          const writeOut = yield* client.skills.writeConfig({
            cwd: "/repo",
            scope: "local",
            rule: { name: "alpha", enabled: false }
          })
          expect(writeOut).toEqual({
            effectiveEnabled: false,
            writtenPath: "/repo/.openagents/settings.local.json"
          })

          const listedAfterDisable = yield* requestAcpSkillsList(client.rpc, { cwd: "/repo" })
          expect(listedAfterDisable.skills).toHaveLength(0)

          const listedIncludeDisabled = yield* client.skills.list({
            cwd: "/repo",
            includeDisabled: true
          })
          expect(listedIncludeDisabled.skills).toHaveLength(1)
          expect(listedIncludeDisabled.skills[0]?.enabled).toBe(false)

          const rootsOut = yield* requestAcpSkillsExtraRootsSet(client.rpc, {
            cwd: "/repo",
            roots: ["/custom/skills"]
          })
          expect(rootsOut.roots).toEqual(["/custom/skills"])

          const collectedStream = yield* Fiber.join(streamCollector)
          expect(collectedStream).toHaveLength(2)
          expect(collectedStream[0]?.revision).toBe(1)
          expect(collectedStream[1]?.revision).toBe(2)
          expect(collectedStream[1]?.roots).toContain("/custom/skills")
          expect(listenerEvents).toHaveLength(2)

          // Reject empty rule selector (neither name nor path) with invalidParams (-32602)
          const badRuleExit = yield* Effect.exit(
            requestAcpSkillsConfigWrite(client.rpc, {
              cwd: "/repo",
              scope: "project",
              rule: { enabled: false }
            })
          )
          expect(Exit.isFailure(badRuleExit)).toBe(true)
          if (Exit.isFailure(badRuleExit)) {
            const err = Exit.findErrorOption(badRuleExit)
            expect(err._tag === "Some" && err.value instanceof AcpProtocolError).toBe(true)
          }
        })
      )
    )
  })
})
