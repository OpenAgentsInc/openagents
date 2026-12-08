import { describe, expect, it } from "vitest"
import {
  canListConversationInScope,
  conversationPermission,
  effectiveConversationAccess,
  isConversationAccess,
  normalizeConversationMembers,
  type ConversationAccessSubject
} from "./conversation-access.ts"

describe("conversation-access policy (#14513)", () => {
  it("resolves effective access with backwards compatibility for legacy team rows", () => {
    expect(effectiveConversationAccess({})).toBe("private")
    expect(effectiveConversationAccess({ teamId: "" })).toBe("private")
    expect(effectiveConversationAccess({ teamId: "team_1" })).toBe("team")
    expect(effectiveConversationAccess({ teamId: "team_1", access: "private" })).toBe("private")
    expect(effectiveConversationAccess({ teamId: "team_1", access: "people" })).toBe("people")
    expect(effectiveConversationAccess({ teamId: "team_1", access: "team" })).toBe("team")
    expect(isConversationAccess("private")).toBe(true)
    expect(isConversationAccess("people")).toBe(true)
    expect(isConversationAccess("team")).toBe(true)
    expect(isConversationAccess("world")).toBe(false)
  })

  it("normalizes memberAccountIds cleanly across modes", () => {
    expect(normalizeConversationMembers("team", ["acct_b"], "acct_a")).toEqual([])
    expect(normalizeConversationMembers("private", ["acct_b"], "acct_a")).toEqual([])
    expect(
      normalizeConversationMembers("people", [" acct_b ", "acct_a", "acct_c", "acct_b", ""], "acct_a")
    ).toEqual(["acct_a", "acct_b", "acct_c"])
  })

  it("isolates private team-imported conversations strictly to the uploader & their agent", () => {
    const privateTeamConv: ConversationAccessSubject = {
      accountId: "alice",
      teamId: "team_alpha",
      access: "private",
      memberAccountIds: []
    }
    // Uploader has full read/write
    expect(conversationPermission(privateTeamConv, "alice", "member")).toEqual({
      canRead: true,
      canWrite: true
    })
    expect(canListConversationInScope(privateTeamConv, "alice", "member")).toBe(true)

    // Teammates (even team owners/admins!) have ZERO access to a private team import
    expect(conversationPermission(privateTeamConv, "bob", "owner")).toEqual({
      canRead: false,
      canWrite: false
    })
    expect(canListConversationInScope(privateTeamConv, "bob", "owner")).toBe(false)
  })

  it("enforces people-scoped visibility and denies removed former team members", () => {
    const peopleConv: ConversationAccessSubject = {
      accountId: "alice",
      teamId: "team_alpha",
      access: "people",
      memberAccountIds: ["alice", "carol", "ex_member"]
    }

    expect(conversationPermission(peopleConv, "alice", "member")).toEqual({
      canRead: true,
      canWrite: true
    })
    expect(conversationPermission(peopleConv, "carol", "viewer")).toEqual({
      canRead: true,
      canWrite: false
    })
    expect(canListConversationInScope(peopleConv, "carol", "viewer")).toBe(true)

    // Active team owner not in memberAccountIds is denied
    expect(conversationPermission(peopleConv, "bob", "owner")).toEqual({
      canRead: false,
      canWrite: false
    })
    expect(canListConversationInScope(peopleConv, "bob", "owner")).toBe(false)

    // Removed former team member still in memberAccountIds (callerTeamRole === null) is strictly denied
    expect(conversationPermission(peopleConv, "ex_member", null)).toEqual({
      canRead: false,
      canWrite: false
    })
    expect(canListConversationInScope(peopleConv, "ex_member", null)).toBe(false)
  })

  it("separates public-link isShared direct read from sidebar/RAG listing", () => {
    const sharedPrivateConv: ConversationAccessSubject = {
      accountId: "alice",
      teamId: "team_alpha",
      access: "private",
      isShared: true
    }

    // Direct ID link read works, write denied
    expect(conversationPermission(sharedPrivateConv, "bob", "member")).toEqual({
      canRead: true,
      canWrite: false
    })
    // Never leaks into Bob's team sidebar or RAG context selection
    expect(canListConversationInScope(sharedPrivateConv, "bob", "member")).toBe(false)
  })
})
