import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OASparkWallet";

@iOS({ language: "swift", implementation: { className: "HybridOASparkWallet" } })
@Android({ language: "kotlin", implementation: { className: "HybridOASparkWallet" } })
export declare class OASparkWallet extends HybridObject {
  /**
   * Read-only multi-slot probe of historical iOS Keychain / Android KeyStore slots.
   * Returns JSON `{ hasSeed, sourceSlot?, recoveredFromSlot?, slotCountChecked, slotsChecked, locked?, unreadable? }`.
   * NEVER includes the mnemonic or entropy bytes.
   */
  static probeSeedStatus(): string;

  /**
   * Connects an existing recovered seed to Breez Spark (`mainnet` | `regtest` | `signet`).
   * Never creates or overwrites a seed.
   * Returns JSON `{ ok, balanceSats, sparkAddress, btcAddress, identityPubkey, sourceSlot, error? }`.
   */
  static connectWallet(apiKey: string, network: string): Promise<string>;

  /**
   * Generates a valid 12-word BIP-39 seed (16 bytes entropy) ONLY if zero existing seeds
   * exist across all historical Keychain/KeyStore slots, stores it in the canonical
   * read/add-only slot (`com.openagents.app.spark` / `seed-v1` on iOS), and connects.
   * Refuses if any slot already holds a seed, is locked, or contains unreadable data.
   */
  static createNewWallet(apiKey: string, network: string): Promise<string>;

  /**
   * Validates a 12-word or 24-word BIP-39 mnemonic, stores it non-destructively (refusing
   * to overwrite a different existing seed), and connects to Breez Spark.
   */
  static importMnemonicAndConnect(
    mnemonic: string,
    apiKey: string,
    network: string
  ): Promise<string>;

  /**
   * Explicitly syncs the connected Breez Spark wallet and returns JSON
   * `{ ok, balanceSats, pendingReceiveSats, pendingSendSats, sparkAddress, btcAddress, syncedAtMs, error? }`.
   */
  static syncAndGetBalance(): Promise<string>;

  /**
   * Creates a Lightning BOLT11 invoice (`amountSats <= 0` creates an amountless invoice).
   * Returns JSON `{ ok, invoice, feeSats, error? }`.
   */
  static createLightningInvoice(amountSats: number, description: string): Promise<string>;

  /**
   * Parses and prepares a send payment quote for BOLT11, Spark address/invoice,
   * Lightning Address / LNURL-Pay, or on-chain Bitcoin address.
   * Returns JSON `{ ok, kind, amountSats, feeSats, displayDestination, error? }`.
   */
  static prepareSendPayment(destination: string, amountSats: number): Promise<string>;

  /**
   * Broadcasts a prepared (or freshly prepared) Bitcoin / Lightning / Spark payment with
   * a normalized RFC-4122 UUID idempotency key.
   * Returns JSON `{ ok, paymentId, status, amountSats, feeSats, error? }`.
   */
  static sendPayment(destination: string, amountSats: number): Promise<string>;

  /**
   * Lists recent wallet payments as a JSON array of
   * `{ id, direction, status, amountSats, feesSats, timestampSec, description, paymentType }`.
   */
  static listPayments(limit: number): Promise<string>;

  /**
   * Returns the 12-word or 24-word BIP-39 recovery phrase ONLY when explicitly invoked
   * by the user's Reveal Backup action. NEVER logged or cached in analytics.
   */
  static revealMnemonicForBackup(): string;
}
