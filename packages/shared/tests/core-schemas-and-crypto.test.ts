// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14321)
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  canonicalizeAtifJson,
  computeAtifStepsDigest,
  computeSha256Hex,
  parseAndValidateAtif,
  scanAtifForSecrets
} from "../src/atif-traces.ts"
import { parseComposerDelegateCommand } from "../src/composer-delegates.ts"
import {
  computeNostrEventId,
  generateNostrKeypair,
  getPublicKeyHex,
  npubToPubkeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  signSchnorr,
  verifyNostrEvent,
  verifySchnorr
} from "../src/nip-schnorr.ts"
import {
  isValidWorktreeBranchName,
  isValidWorktreeThreadId,
  parseWorktreeRepoSlug
} from "../src/node/desktop-worktree.ts"
import { decodeInferenceRequestBodyStream } from "../src/node/inference-compression.ts"
import { sha256Hex as repoConfigSha256Hex } from "../src/repo-config.ts"
import { AppRoute } from "../src/routes.ts"
import {
  bytesToHex,
  hexToBytes,
  Sha256,
  sha256Bytes,
  sha256Hex,
  utf8ByteLength,
  utf8Compare
} from "../src/sha256.ts"
import {
  hasGitMetadataPathSegment,
  isValidWorkspaceSessionId,
  validateWorkspaceRelativePath
} from "../src/workspace-core.ts"

describe("@openagentsinc/shared isomorphic SHA-256, UTF-8 & Schnorr primitives", () => {
  it("matches Node crypto SHA-256 bit-for-bit across boundary lengths, subarrays, and incremental updates", () => {
    const vectors = [
      "",
      "abc",
      "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(63),
      "a".repeat(64),
      "a".repeat(65),
      "OpenAgents 🚀 日本語 café — multi-block UTF-8 payload ".repeat(37)
    ]

    for (const input of vectors) {
      const expected = createHash("sha256").update(input, "utf8").digest("hex")
      expect(sha256Hex(input)).toBe(expected)
      expect(computeSha256Hex(input)).toBe(expected)
      expect(repoConfigSha256Hex(input)).toBe(expected)
      expect(utf8ByteLength(input)).toBe(Buffer.byteLength(input, "utf8"))
    }

    // Subarray with non-zero byteOffset + odd incremental chunking across 64-byte blocks
    const backing = new Uint8Array(300)
    for (let i = 0; i < backing.length; i++) backing[i] = (i * 73 + 19) & 0xff
    const slice = backing.subarray(17, 263)
    const expectedSliceHex = createHash("sha256").update(slice).digest("hex")
    expect(sha256Hex(slice)).toBe(expectedSliceHex)

    const streaming = new Sha256()
    for (let pos = 0; pos < slice.length; ) {
      const step = ((pos * 7) % 19) + 1
      streaming.update(slice.subarray(pos, Math.min(slice.length, pos + step)))
      pos += step
    }
    expect(streaming.digestHex()).toBe(expectedSliceHex)
    expect(bytesToHex(sha256Bytes(slice.subarray(0, 61), slice.subarray(61)))).toBe(
      expectedSliceHex
    )
    expect(bytesToHex(hexToBytes(expectedSliceHex))).toBe(expectedSliceHex)
  })

  it("matches Buffer.compare and Buffer.byteLength on astral codepoints and lone surrogates", () => {
    const loneHigh = "prefix-\ud800-suffix"
    const loneLow = "prefix-\udc00-suffix"
    const validPair = "prefix-\ud83d\ude80-suffix"
    for (const sample of [loneHigh, loneLow, validPair]) {
      expect(utf8ByteLength(sample)).toBe(Buffer.byteLength(sample, "utf8"))
    }

    const keys = ["z", "a", "ä", "🚀", "\ufffd", "a_1", "a-1", ""]
    for (const left of keys) {
      for (const right of keys) {
        const expected = Math.sign(Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")))
        expect(Math.sign(utf8Compare(left, right))).toBe(expected)
      }
    }
  })

  it("computes canonical ATIF JSON, step digests, and fail-closed secret tripwire hits", () => {
    const canonical = canonicalizeAtifJson({
      b: 1,
      a: -0,
      nested: { z: true, m: undefined, c: [Number.NaN, "ok"] }
    })
    expect(canonical).toBe('{"a":0,"b":1,"nested":{"c":[null,"ok"],"z":true}}')

    const steps = [
      { step_id: 1, source: "user", message: "Inspect shared exports" },
      { step_id: 2, source: "agent", message: "Isolated node:* modules cleanly." }
    ]
    const expectedStepsDigest = createHash("sha256")
      .update(`[${steps.map((s) => canonicalizeAtifJson(s)).join(",")}]`)
      .digest("hex")
    expect(computeAtifStepsDigest(steps)).toBe(expectedStepsDigest)

    const cleanScan = scanAtifForSecrets(canonical)
    expect(cleanScan.ok).toBe(true)

    const leakedToken = `{"message":"Bearer oa_pat_${"a1B2c3D4e5F6g7H8"}"}`
    const secretScan = scanAtifForSecrets(leakedToken)
    expect(secretScan.ok).toBe(false)

    const parsedEmpty = parseAndValidateAtif("   ")
    expect(parsedEmpty.ok).toBe(false)
    if (!parsedEmpty.ok) {
      expect(parsedEmpty.code).toBe("empty_trace")
    }
  })

  it("generates valid secp256k1 Nostr keypairs, Bech32 npubs, and BIP-340 Schnorr signatures", () => {
    const kp = generateNostrKeypair()
    expect(getPublicKeyHex(kp.privateKeyHex)).toBe(kp.pubkeyHex)
    expect(pubkeyHexToNpub(kp.pubkeyHex)).toBe(kp.npub)
    expect(npubToPubkeyHex(kp.npub)).toBe(kp.pubkeyHex)

    const detAux = new Uint8Array(32).fill(0x42)
    const msgHex = sha256Hex("deterministic-bip340-check")
    const sig1 = signSchnorr(msgHex, kp.privateKeyHex, detAux)
    const sig2 = signSchnorr(msgHex, kp.privateKeyHex, detAux)
    expect(sig1).toBe(sig2)
    expect(verifySchnorr(sig1, msgHex, kp.pubkeyHex)).toBe(true)
    expect(verifySchnorr(sig1, sha256Hex("tampered"), kp.pubkeyHex)).toBe(false)

    const signedEvent = signNostrEvent(
      {
        created_at: 1_760_000_000,
        kind: 27235,
        tags: [["u", "https://openagents.com/api/v1/inference"], ["method", "POST"]],
        content: ""
      },
      kp.privateKeyHex,
      detAux
    )
    expect(computeNostrEventId(signedEvent)).toBe(signedEvent.id)
    expect(verifyNostrEvent(signedEvent)).toEqual({ ok: true })
    expect(verifyNostrEvent({ ...signedEvent, content: "mutated" }).ok).toBe(false)
  })
})

describe("@openagentsinc/shared routes, composer delegates, workspace & node subpaths", () => {
  it("formats typed @effect/ui AppRoute paths deterministically", () => {
    expect(AppRoute.print(AppRoute.Home())).toBe("/")
    expect(AppRoute.print(AppRoute.Conversation({ params: { id: "sess_123" } }))).toBe(
      "/chat/sess_123"
    )
    expect(
      AppRoute.print(
        AppRoute.PublicProject({ params: { teamSlug: "openagents", projectSlug: "desktop" } })
      )
    ).toBe("/p/openagents/desktop")
    expect(AppRoute.print(AppRoute.SettingsKeybindings())).toBe("/settings/keybindings")
  })

  it("parses /claude, /delegate claude, leading @claude, and inline @claude commands", () => {
    expect(
      parseComposerDelegateCommand(
        "/claude --worktree=oa-fix --model claude-sonnet-4-6 --plan Audit shared imports"
      )
    ).toEqual({
      kind: "direct",
      delegateId: "claude",
      task: "Audit shared imports",
      description: "Audit shared imports",
      worktree: "oa-fix",
      model: "claude-sonnet-4-6",
      permissionMode: "plan"
    })

    expect(parseComposerDelegateCommand("/delegate claude --accept-edits Ship tests")).toEqual({
      kind: "direct",
      delegateId: "claude",
      task: "Ship tests",
      description: "Ship tests",
      permissionMode: "acceptEdits"
    })

    expect(parseComposerDelegateCommand("/claude   ")).toEqual({
      kind: "direct_missing_task",
      delegateId: "claude"
    })

    expect(parseComposerDelegateCommand("Please ask @claude to double-check the diff")).toEqual({
      kind: "inline_mention",
      delegateId: "claude",
      prompt: "Please ask @claude to double-check the diff"
    })

    expect(parseComposerDelegateCommand("email user@claude.ai about status")).toBeNull()
  })

  it("enforces lexical workspace path confinement and blocks .git / traversal / URI-encoded escapes", () => {
    expect(isValidWorkspaceSessionId("sess_abc-123.v1")).toBe(true)
    expect(isValidWorkspaceSessionId("../escape")).toBe(false)
    expect(hasGitMetadataPathSegment("packages/shared/.git/config")).toBe(true)
    expect(hasGitMetadataPathSegment("src/GIT~1/hooks/pre-push")).toBe(true)
    expect(hasGitMetadataPathSegment("packages/shared/src/git-handoff.ts")).toBe(false)

    expect(validateWorkspaceRelativePath("packages/shared/src/routes.ts")).toEqual({
      ok: true,
      path: "packages/shared/src/routes.ts"
    })

    for (const forbidden of [
      "/etc/passwd",
      "../secrets.env",
      "src/%2e%2e/secrets.env",
      ".git/hooks/pre-push",
      "~/Desktop/notes.md",
      "C:/Windows/System32"
    ]) {
      const res = validateWorkspaceRelativePath(forbidden)
      expect(res.ok, `${forbidden} must be rejected`).toBe(false)
      if (!res.ok) expect(res.code).toBe("path_forbidden")
    }

    const backslashRes = validateWorkspaceRelativePath("packages\\shared\\index.ts")
    expect(backslashRes.ok).toBe(false)
    if (!backslashRes.ok) expect(backslashRes.code).toBe("invalid_path")
  })

  it("validates Node subpath worktree identifiers and decodes identity inference streams", async () => {
    expect(isValidWorktreeThreadId("thread_14321-shared")).toBe(true)
    expect(isValidWorktreeThreadId("../bad")).toBe(false)
    expect(isValidWorktreeBranchName("feat/shared-node-subpath")).toBe(true)
    expect(isValidWorktreeBranchName("-bad-flag")).toBe(false)
    expect(parseWorktreeRepoSlug("OpenAgentsInc/openagents")).toEqual({
      ok: true,
      owner: "openagentsinc",
      repo: "openagents",
      slug: "openagentsinc/openagents",
      repoDir: "openagents"
    })

    const payload = JSON.stringify({ model: "gemini-4", stream: true })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload))
        controller.close()
      }
    })
    const decoded = await decodeInferenceRequestBodyStream(stream, {})
    expect(decoded).toEqual({
      ok: true,
      text: payload,
      wireBytes: payload.length,
      decodedBytes: payload.length,
      encoding: "identity"
    })
  })
})
