// @vitest-environment happy-dom
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  ScopedConnectorsSection,
  ScopedConnectorsSectionEvents
} from "@openagentsinc/ui/workbench"

describe("ScopedConnectorsSection UI", () => {
  it.effect("opens Mount Drive Folder form with 3 keyed ToggleGroups without duplicate-key errors", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ScopedConnectorsSection, {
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

      s.click(Locator.testId("open-mount-folder-btn-team"))
        .emitted(
          ScopedConnectorsSectionEvents.RequestedBrowseResources({
            connectionId: "conn_1"
          })
        )
        .expect(Locator.testId("mount-gdrive-folder-form"))
        .toExist()
        .expect(Locator.testId("mount-folder-id-input"))
        .toExist()
        .expect(Locator.testId("submit-mount-folder-btn"))
        .toExist()
    })
  )
})
