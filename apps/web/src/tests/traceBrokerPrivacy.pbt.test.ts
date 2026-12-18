import { describe, expect } from "vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import {
  decryptAtifBundle,
  encryptAtifBundle,
  redactAtifForEval
} from "../server/AtifPrivacyService.ts"
import {
  decryptProviderSecret,
  encryptProviderSecret,
  makeProviderVaultKeyRing
} from "../server/ProviderVaultCrypto.ts"
import {
  computePolicyFingerprint,
  validateManagedPolicyDocument
} from "../server/ManagedPolicy.ts"

const safeToken = gen.string({ minLength: 4, maxLength: 16, charset: "alphanumeric" })
const safeUser = gen.string({ minLength: 2, maxLength: 10, charset: "alphanumeric" })

describe("apps/web Trace Broker Privacy, Vault Crypto & Policy PBT (@anomaly/tear/pbt/vitest)", () => {
  propTest(
    "redactAtifForEval scrubs injected API keys, cookies, auth headers, emails, and /Users paths",
    property(safeUser, safeToken, safeToken, (user, secretSuffix, cookieVal, cx) => {
      const apiKey = `sk-ant-api03-${secretSuffix}ABCDEF1234567890`
      const email = `${user}@example.com`
      const localPath = `/Users/${user}/work/secret-repo/file.ts`
      const rawAtif = JSON.stringify({
        step: 1,
        prompt: `Read ${localPath} for ${email}`,
        headers: `Authorization: Bearer oa_sk_${secretSuffix}999999\nCookie: session=${cookieVal}`,
        output: `key=${apiKey}`
      })

      const beforeTripwire = scanAtifForSecrets(rawAtif)
      expect(beforeTripwire.ok).toBe(false)

      const res = redactAtifForEval(rawAtif)
      const leftoverSecrets = scanAtifForSecrets(res.redactedAtifJsonl)
      cx.collect(leftoverSecrets.ok ? "zero-leaks" : "leaked")

      expect(res.redactedAtifJsonl).not.toContain(apiKey)
      expect(res.redactedAtifJsonl).not.toContain(email)
      expect(res.redactedAtifJsonl).not.toContain(`/Users/${user}`)
      expect(res.redactedAtifJsonl).not.toContain(`session=${cookieVal}`)
      expect(res.canonicalDigestSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(leftoverSecrets.ok).toBe(true)
    })
  )

  propTest(
    "encryptAtifBundle / decryptAtifBundle round-trips with hkdf and rejects wrong passphrase or account AAD",
    property(safeUser, safeToken, safeToken, (accountId, passphrase, payloadText, cx) => {
      const rawAtif = JSON.stringify({ msg: payloadText })
      const bundle = encryptAtifBundle({
        accountId,
        rawAtif,
        passphrase,
        kdf: "hkdf-sha256",
        nowMs: 1_700_000_000_000
      })
      cx.collect("hkdf-roundtrip")
      const decrypted = decryptAtifBundle(bundle, {
        passphrase,
        expectedAccountId: accountId
      })
      expect(decrypted.rawAtif.trim()).toBe(rawAtif)

      expect(() =>
        decryptAtifBundle(bundle, {
          passphrase: `${passphrase}_wrong`,
          expectedAccountId: accountId
        })
      ).toThrow()

      expect(() =>
        decryptAtifBundle(bundle, {
          passphrase,
          expectedAccountId: `${accountId}_other`
        })
      ).toThrow()
    })
  )

  propTest(
    "ProviderVaultCrypto AES-256-GCM round-trips and fails closed on cross-account AAD or ciphertext tamper",
    property(safeUser, safeToken, safeToken, (accountId, providerAccountId, secret, cx) => {
      const ring = makeProviderVaultKeyRing({
        activeVersion: "v1",
        keys: { v1: "tear-test-master-secret-key-v1" }
      })
      const aad = { accountId, providerAccountId }
      const enc = encryptProviderSecret(ring, aad, { apiKey: secret })
      cx.collect("vault-gcm")

      const dec = decryptProviderSecret<{ readonly apiKey: string }>(ring, aad, enc.secretEnc)
      expect(dec.apiKey).toBe(secret)

      // Cross-account AAD replay must fail closed
      expect(() =>
        decryptProviderSecret(ring, { accountId: `${accountId}_x`, providerAccountId }, enc.secretEnc)
      ).toThrow()

      // Bit-flipped ciphertext must fail closed without leaking plaintext
      const tampered =
        enc.secretEnc.slice(0, -1) + (enc.secretEnc.endsWith("A") ? "B" : "A")
      try {
        decryptProviderSecret(ring, aad, tampered)
        expect.unreachable("tampered ciphertext must throw")
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        expect(msg).not.toContain(secret)
      }
    })
  )

  propTest(
    "computePolicyFingerprint is deterministic and validateManagedPolicyDocument is total",
    property(
      safeUser,
      gen.array(safeToken, { minLength: 0, maxLength: 4 }),
      gen.bool(),
      (org, runtimes, allowLocal, cx) => {
        const doc = {
          organization: org,
          allowedRuntimes: runtimes,
          allowCustomLocalAcp: allowLocal
        }
        const exit = Effect.runSyncExit(validateManagedPolicyDocument("tear-pbt", doc))
        cx.collect(Exit.isSuccess(exit) ? "valid" : "invalid")
        if (Exit.isSuccess(exit)) {
          const fp1 = computePolicyFingerprint(exit.value)
          const fp2 = computePolicyFingerprint(exit.value)
          expect(fp1).toBe(fp2)
          expect(fp1).toMatch(/^[0-9a-f]{12,}$/)
        }
      }
    )
  )
})
