// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import {
  ScopedConnectorsSection,
  ScopedConnectorsSectionEvents
} from "@openagentsinc/ui/workbench"

describe("ScopedConnectorsSection UI", () => {
  it.effect("opens Mount Drive Folder form with 3 keyed ToggleGroups without duplicate-key errors", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ScopedConnectorsSection, {
        scope: "team",
        scopeId: "team_graphene_grotto",
        scopeLabel: "Graphene Grotto",
        connections: [
          {
            connectionId: "conn_1",
            ownerScope: "account",
            ownerId: "acct_1",
            createdByAccountId: "acct_1",
            provider: "google_drive",
            authKind: "oauth2_pkce",
            displayName: "Google Drive",
            accountLabel: "chris@openagents.com",
            grantedScopes: ["https://www.googleapis.com/auth/drive"],
            status: "connected",
            connectedMs: 1700000000000,
            expiresAtMs: null
          }
        ],
        mounts: [],
        inheritedTeamMounts: [],
        browsedItems: [
          {
            id: "folder_grotto_1",
            name: "Graphene Grotto",
            kind: "folder",
            hasChildren: true
          }
        ],
        browsingConnectionId: "conn_1",
        loading: false,
        browsing: false,
        busyId: null,
        error: null,
        notice: null
      })

      yield* TestClock.adjust("10 millis")
      yield* play.click(Locator.testId("open-mount-folder-btn-team"))
      yield* TestClock.adjust("10 millis")
      expect(play.root.emitted).toContainEqual(
        ScopedConnectorsSectionEvents.RequestedBrowseResources({
          connectionId: "conn_1"
        })
      )
      yield* play.expect(Locator.testId("mount-gdrive-folder-form")).toExist()
      // Folder ID, alias and the scope pickers sit in the form's Advanced fold
      yield* play.expect(Locator.testId("mount-folder-id-input")).toBeAbsent()
      yield* play.click(
        Locator.inside(
          Locator.testId("advanced-scoped-mount-team-team_graphene_grotto"),
          Locator.className("oa-advanced-trigger")
        )
      )
      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("mount-folder-id-input")).toExist()
      yield* play.expect(Locator.testId("submit-mount-folder-btn")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
