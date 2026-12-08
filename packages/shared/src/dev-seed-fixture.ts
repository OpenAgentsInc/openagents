import { getPublicKeyHex, pubkeyHexToNpub, signNostrEvent } from "./nip-schnorr.ts"
import { bytesToHex, sha256Bytes, utf8Encode } from "./sha256.ts"

/**
 * Deterministic, local-dev-only test user identity and UUID constants for
 * `pnpm --dir apps/web shots` and local UI verification.
 *
 * Uses real BIP-340 Schnorr NIP-98 authentication against `/api/auth/nostr/nip98`
 * (zero auth bypass) and never touches real accounts or production data.
 */
export const DEV_SEED_PRIVATE_KEY_HEX: string = bytesToHex(
  sha256Bytes(utf8Encode("openagents-ui-shots-dev-seed-fixture-v1"))
)

export const DEV_SEED_PUBKEY_HEX: string = getPublicKeyHex(DEV_SEED_PRIVATE_KEY_HEX)

export const DEV_SEED_NPUB: string = pubkeyHexToNpub(DEV_SEED_PUBKEY_HEX)

export const DEV_SEED_ACCOUNT_ID: string = `npub_${DEV_SEED_PUBKEY_HEX.slice(0, 16)}`

export const DEV_SEED_TEAM_MEMBER_ACCOUNT_ID = "acct_ui_shots_teammate"

export const DEV_SEED_PROJECT_ID = "00000000-0000-4000-8000-000000000101"
export const DEV_SEED_EMPTY_CHAT_ID = "00000000-0000-4000-8000-000000000200"
export const DEV_SEED_WORKING_THREAD_ID = "00000000-0000-4000-8000-000000000201"
export const DEV_SEED_LONG_THREAD_ID = "00000000-0000-4000-8000-000000000202"
export const DEV_SEED_APPROVAL_THREAD_ID = "00000000-0000-4000-8000-000000000203"
export const DEV_SEED_DONE_THREAD_1_ID = "00000000-0000-4000-8000-000000000204"
export const DEV_SEED_DONE_THREAD_2_ID = "00000000-0000-4000-8000-000000000205"

/**
 * Returns `true` when `accountId` belongs to the local dev screenshot fixture
 * so visitor, analytics, and aggregate usage counters never include the test user.
 */
export const isSeededTestAccountId = (accountId: string | null | undefined): boolean => {
  if (typeof accountId !== "string") return false
  const trimmed = accountId.trim()
  if (trimmed.length === 0) return false
  return (
    trimmed === DEV_SEED_ACCOUNT_ID ||
    trimmed === DEV_SEED_TEAM_MEMBER_ACCOUNT_ID ||
    trimmed.startsWith("acct_ui_shots_")
  )
}

export const signDevSeedNip98Event = (opts: {
  readonly method: string
  readonly url: string
  readonly nowMs?: number | undefined
}) =>
  signNostrEvent(
    {
      kind: 27235,
      created_at: Math.floor((opts.nowMs ?? Date.now()) / 1000),
      tags: [
        ["u", opts.url],
        ["method", opts.method.trim().toUpperCase()]
      ],
      content: ""
    },
    DEV_SEED_PRIVATE_KEY_HEX
  )
