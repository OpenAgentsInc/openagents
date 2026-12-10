import { describe, expect, it } from "vitest"
import {
  isSarahPrivateOwner,
  parseAllowedOwnerEmails
} from "../server/routes/sarahPrivateRoutes.ts"
import { SARAH_PRIVATE_ROUTE_AUTH_SPECS } from "../server/routes/routeAuth.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"

describe("SarahPrivateRoutes owner-only lock", () => {
  it("allows only configured owner emails and rejects unauthenticated, dev_local, and other users", () => {
    const allowed = parseAllowedOwnerEmails("chris@openagents.com")
    expect(isSarahPrivateOwner(null, allowed)).toBe(false)
    expect(
      isSarahPrivateOwner(
        {
          accountId: "dev",
          kind: "dev",
          authMethod: "dev_local",
          label: "dev",
          email: "chris@openagents.com"
        },
        allowed
      )
    ).toBe(false)
    expect(
      isSarahPrivateOwner(
        {
          accountId: "acct_other",
          kind: "person",
          authMethod: "session_cookie",
          label: "other",
          email: "stranger@example.com"
        },
        allowed
      )
    ).toBe(false)
    expect(
      isSarahPrivateOwner(
        {
          accountId: "acct_owner",
          kind: "person",
          authMethod: "session_cookie",
          label: "Chris",
          email: "Chris@OpenAgents.com"
        },
        allowed
      )
    ).toBe(true)
  })

  it("registers /sarah-private route and authenticated API specs separately from /sarah", () => {
    expect(AppRoute.cases.SarahPrivate).toBeDefined()
    expect(SARAH_PRIVATE_ROUTE_AUTH_SPECS.health.authScope).toBe("authenticated")
    expect(SARAH_PRIVATE_ROUTE_AUTH_SPECS.turn.authScope).toBe("authenticated")
    expect(SARAH_PRIVATE_ROUTE_AUTH_SPECS.reset.authScope).toBe("authenticated")
  })
})
