import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { walletCapabilities } from "#capabilities/wallet"
import { TRACE_PURCHASE_TERMS_VERSION, type TraceVisibility } from "@openagentsinc/shared/trace-broker.ts"
import {
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  normalizeMnemonicPhrase,
  openMnemonicEnvelope,
  sealMnemonicEnvelope,
  SPARK_KEYCHAIN_ACCOUNT,
  SPARK_KEYCHAIN_SERVICE,
  validateBip39Mnemonic,
  type EncryptedSeedEnvelopeV1,
  type TraceSellerConfigV1
} from "@openagentsinc/trace-seller"
import {
  readExistingWalletSeedSync,
  readMacKeychainSecret,
  WALLET_KEYCHAIN_ACCOUNT,
  WALLET_KEYCHAIN_SERVICE
} from "@openagentsinc/wallet/custody.ts"
import type { TraceSellerSlashOutcome } from "../capabilities/traceSeller.types.ts"

export function ensureSharedAgentIdentitySync(
  dir: string,
  prev: TraceSellerConfigV1
): { readonly pubkeyHex: string; readonly npub: string } {
  const defaultGlobalDir = path.resolve(os.homedir(), ".openagents", "trace-seller")
  const isDefaultGlobalDir = path.resolve(dir) === defaultGlobalDir
  if (isDefaultGlobalDir) {
    try {
      const existingWallet = readExistingWalletSeedSync()
      if (existingWallet?.mnemonic && validateBip39Mnemonic(existingWallet.mnemonic)) {
        const id = deriveNip06AgentIdentity(existingWallet.mnemonic, 0)
        return { pubkeyHex: id.pubkeyHex, npub: id.npub }
      }
    } catch {
      // Fall through to legacy keychain / wallet-seed.enc lookup
    }
  }
  const canUseMacKeychain =
    process.platform === "darwin" &&
    process.env["OA_TRACE_SELLER_NO_KEYCHAIN"] !== "1" &&
    isDefaultGlobalDir

  if (canUseMacKeychain) {
    for (const [svc, acct] of [
      [WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT],
      [SPARK_KEYCHAIN_SERVICE, SPARK_KEYCHAIN_ACCOUNT]
    ] as const) {
      const kcRaw = readMacKeychainSecret(svc, acct)
      if (kcRaw) {
        const normalized = normalizeMnemonicPhrase(kcRaw)
        if (validateBip39Mnemonic(normalized)) {
          const id = deriveNip06AgentIdentity(normalized, 0)
          return { pubkeyHex: id.pubkeyHex, npub: id.npub }
        }
      }
    }
  }

  if (prev.agentPubkeyHex && prev.agentNpub) {
    return { pubkeyHex: prev.agentPubkeyHex, npub: prev.agentNpub }
  }

  const passphrase = process.env["OA_WALLET_PASSPHRASE"]
  const encPath = path.join(dir, "wallet-seed.enc")
  if (!fs.existsSync(encPath)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const mnemonic = generateBip39Mnemonic12()
    const envelope = sealMnemonicEnvelope(mnemonic, passphrase)
    try {
      fs.writeFileSync(encPath, `${JSON.stringify(envelope, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx"
      })
      const id = deriveNip06AgentIdentity(mnemonic, 0)
      return { pubkeyHex: id.pubkeyHex, npub: id.npub }
    } catch {
      // fall through if concurrently created
    }
  }
  const parsed = JSON.parse(fs.readFileSync(encPath, "utf8")) as EncryptedSeedEnvelopeV1
  const id = deriveNip06AgentIdentity(openMnemonicEnvelope(parsed, passphrase), 0)
  return { pubkeyHex: id.pubkeyHex, npub: id.npub }
}

export async function refreshMainPsionicWalletAfterSettlement(opts: {
  readonly dir: string
  readonly isSimulated: boolean
}): Promise<void> {
  try {
    if (opts.isSimulated || !walletCapabilities.walletEnabled) return
    const defaultGlobalDir = path.resolve(os.homedir(), ".openagents", "trace-seller")
    if (path.resolve(opts.dir) !== defaultGlobalDir) return
    const runtime = (await walletCapabilities.getRuntime()) as
      | {
          readonly getSnapshot?: () => { readonly initialized: boolean }
          readonly refresh?: () => Promise<unknown>
        }
      | undefined
    if (runtime?.getSnapshot?.().initialized && runtime.refresh) {
      await runtime.refresh()
    }
  } catch {
    // Non-fatal UI badge refresh
  }
}

export function buildDaveSlashOutcome(opts: {
  readonly rawArgs: string
  readonly isEnabled: boolean
  readonly defaultVisibility: TraceVisibility
}): TraceSellerSlashOutcome {
  if (!opts.isEnabled) {
    return {
      kind: "output",
      text: [
        "Sovereign Agent #4 · Dave (Autonomous Bitcoin Trace Data Broker)",
        "Trace Seller is currently disabled (opt-in).",
        `1. Review purchase terms: \`/trace-seller terms\``,
        `2. Enable with shared /wallet npub: \`/trace-seller enable [private|public]\` (accepts ${TRACE_PURCHASE_TERMS_VERSION})`,
        `3. Then run \`/dave\` (or \`/broker\`) to negotiate over multi-relay NIP-44 v2 and receive instant 0-fee Bitcoin sats over Spark L2!`
      ].join("\n")
    }
  }

  const trimmed = opts.rawArgs.trim()
  const visHint: TraceVisibility = /\bpublic\b/i.test(trimmed)
    ? "public"
    : /\bprivate\b/i.test(trimmed)
      ? "private"
      : opts.defaultVisibility

  if (/^(?:status|discover|whoami|info)$/i.test(trimmed)) {
    return {
      kind: "prompt",
      prompt:
        "Discover Sovereign Agent #4 (Dave — Autonomous Bitcoin Trace Data Broker) across independent Nostr relays using `dave_discover` and summarize his `npub`, verified 2-of-3 FROST Spark L2 treasury balance in sats, NIP-65 relays, and active trace demand tags."
    }
  }

  return {
    kind: "prompt",
    prompt: [
      `Connect me to Sovereign Agent #4 (**Dave** — Autonomous Bitcoin Trace Data Broker) over multi-relay Nostr:`,
      `1. Discover Dave via \`dave_discover\` and scan my local coding sessions (\`trace_seller_scan\`).`,
      `2.Deterministically scrub secrets/PII and stage eligible unsold \`ATIF-v2.0\` traces with \`visibility: "${visHint}"\` (\`trace_seller_prepare\`).`,
      `3. Negotiate directly with Dave over \`NIP-44 v2\` (\`dave_negotiate\`), presenting the Negotiated Offer Card (\`offerCard\`) with Dave's \`npub\`, verified treasury balance, trace count, redaction pass status, license (\`private\` vs \`public\`), and satoshi offer.`,
      `4. If the user asked to sell directly or once confirmed, sign \`openagents.trace-sale-agreement.v1\` (\`kind: 31920\`) with my shared BIP-39 \`npub\` and complete instant \`0\`-fee Spark L2 Bitcoin settlement via \`dave_sell\`.`,
      trimmed ? `User message / instructions for Dave: ${trimmed}` : ""
    ]
      .filter(Boolean)
      .join("\n")
  }
}
