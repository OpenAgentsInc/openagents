import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Layer } from "effect"
import {
  bytesToHex,
  computeNostrEventId,
  encodeGroupCredential,
  encodeNpub,
  encodeShareCredential,
  hexToBytes,
  type FrostrGroupCredential,
  type FrostrMemberDescriptor,
  type FrostrShareCredential,
  type SignedNostrEvent,
  type UnsignedNostrEvent
} from "./credentials.ts"
import { SovereignCoreError } from "./errors.ts"

interface RawSovereignWasmExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory
  readonly oa_sov_scratch_ptr: () => number
  readonly oa_sov_scratch_cap: () => number
  readonly oa_sov_ids_ptr: () => number
  readonly oa_sov_out_s64_ptr: () => number
  readonly oa_sov_set_id: (idx: number, idVal: number) => void
  readonly oa_sov_version: () => number
  readonly oa_sov_deal: (
    secretOff: number,
    n: number,
    t: number,
    net: number,
    tpk33Off: number,
    tap32Off: number,
    addrOff: number,
    addrCap: number,
    secsharesOff: number,
    pubsharesOff: number
  ) => number
  readonly oa_sov_nonce_gen: (
    randOff: number,
    secshareOff: number,
    signerId: number,
    pubshareOff: number,
    tpk33Off: number,
    taprootTweaked: number,
    msg32Off: number,
    secnonce64Off: number,
    pubnonce66Off: number
  ) => number
  readonly oa_sov_nonce_agg: (
    pubnoncesOff: number,
    u: number,
    aggnonce66Off: number
  ) => number
  readonly oa_sov_partial_sign: (
    secnonce64Off: number,
    secshare32Off: number,
    signerId: number,
    n: number,
    t: number,
    u: number,
    pubsharesOff: number,
    tpk33Off: number,
    aggnonce66Off: number,
    taprootTweaked: number,
    msg32Off: number,
    psig32Off: number
  ) => number
  readonly oa_sov_partial_verify_and_agg: (
    psigsOff: number,
    pubnoncesOff: number,
    n: number,
    t: number,
    u: number,
    pubsharesOff: number,
    tpk33Off: number,
    taprootTweaked: number,
    msg32Off: number,
    sig64Off: number
  ) => number
  readonly oa_sov_ecdh_partial: (
    secshare32Off: number,
    signerId: number,
    u: number,
    peerX32Off: number,
    partial33Off: number
  ) => number
  readonly oa_sov_ecdh_combine_conv_key: (
    partialsOff: number,
    u: number,
    convKey32Off: number
  ) => number
  readonly oa_sov_single_conv_key: (
    secret32Off: number,
    peerX32Off: number,
    convKey32Off: number
  ) => number
  readonly oa_sov_nip44_encrypt: (
    convKey32Off: number,
    nonce32Off: number,
    ptOff: number,
    ptLen: number,
    workOff: number,
    workLen: number,
    outOff: number,
    outLen: number
  ) => number
  readonly oa_sov_nip44_decrypt: (
    convKey32Off: number,
    payloadOff: number,
    payloadLen: number,
    workOff: number,
    workLen: number,
    outOff: number,
    outLen: number
  ) => number
  readonly oa_sov_schnorr_sign_oneshot: (
    secret32Off: number,
    aux32Off: number,
    msg32Off: number,
    pub32Off: number,
    sig64Off: number
  ) => number
  readonly oa_sov_schnorr_verify: (
    msg32Off: number,
    pub32Off: number,
    sig64Off: number
  ) => number
  readonly oa_sov_treasury_reserve_admit: (
    unit: number,
    perOpMicrounits: bigint,
    feeCeilingMicrounits: bigint,
    allowanceMicrounits: bigint,
    reserveFloorMicrounits: bigint,
    warnAtBps: number,
    conserveAtBps: number,
    spenderCapMicrounits: bigint,
    spenderSpentMicrounits: bigint,
    replenishedMicrounits: bigint,
    settledMicrounits: bigint,
    heldMicrounits: bigint,
    unknownMicrounits: bigint,
    consecutiveFailures: number,
    amountMicrounits: bigint,
    feeMicrounits: bigint,
    balanceMicrounits: bigint,
    now: bigint,
    startsAt: bigint,
    expiresAt: bigint
  ) => number
}

export type SovereignBitcoinNetwork = "mainnet" | "testnet" | "regtest"

export interface DealtSovereignKeyset {
  readonly group: FrostrGroupCredential
  readonly groupCredential: string
  readonly shares: ReadonlyArray<FrostrShareCredential>
  readonly shareCredentials: ReadonlyArray<string>
  readonly agentPubkeyHex: string
  readonly npub: string
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly network: SovereignBitcoinNetwork
}

export interface TreasuryReserveCheckInput {
  readonly unit: "usd_micros" | "msat"
  readonly perOpMicrounits: number
  readonly feeCeilingMicrounits: number
  readonly allowanceMicrounits: number
  readonly reserveFloorMicrounits: number
  readonly warnAtBps: number
  readonly conserveAtBps: number
  readonly spenderCapMicrounits: number
  readonly spenderSpentMicrounits: number
  readonly replenishedMicrounits: number
  readonly settledMicrounits: number
  readonly heldMicrounits: number
  readonly unknownMicrounits: number
  readonly consecutiveFailures: number
  readonly amountMicrounits: number
  readonly feeMicrounits: number
  readonly balanceMicrounits: number
  readonly nowSec: number
  readonly startsAtSec: number
  readonly expiresAtSec: number
}

export interface TreasuryReserveCheckResult {
  readonly code: number
  readonly allowed: boolean
  readonly newHeldMicrounits: number
  readonly cutoffTier: number
}

const NET_TO_SW: Record<SovereignBitcoinNetwork, number> = {
  mainnet: 1,
  testnet: 2,
  regtest: 3
}

function defaultWasmPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, "..", "..", "generated", "sovereign-core.wasm")
}

let cachedEngine: SovereignCoreEngine | null = null

export class SovereignCoreEngine {
  private readonly exports: RawSovereignWasmExports
  private readonly scratchPtr: number
  private readonly scratchCap: number
  private readonly outS64Ptr: number

  constructor(exports: RawSovereignWasmExports) {
    this.exports = exports
    this.scratchPtr = exports.oa_sov_scratch_ptr() >>> 0
    this.scratchCap = exports.oa_sov_scratch_cap()
    this.outS64Ptr = exports.oa_sov_out_s64_ptr() >>> 0
  }

  static loadSync(wasmPath = defaultWasmPath()): SovereignCoreEngine {
    if (cachedEngine && wasmPath === defaultWasmPath()) {
      return cachedEngine
    }
    const bytes = fs.readFileSync(wasmPath)
    const mod = new WebAssembly.Module(bytes)
    const inst = new WebAssembly.Instance(mod, {
      wasi_snapshot_preview1: {
        fd_close: () => 0,
        fd_fdstat_get: () => 0,
        fd_seek: () => 0,
        fd_write: () => 0,
        proc_exit: (code: number) => {
          throw new Error(`sovereign-core.wasm trapped proc_exit(${code})`)
        }
      }
    })
    const engine = new SovereignCoreEngine(inst.exports as RawSovereignWasmExports)
    if (engine.version() !== 1) {
      throw new Error(`Unexpected sovereign-core.wasm version ${engine.version()}`)
    }
    if (wasmPath === defaultWasmPath()) {
      cachedEngine = engine
    }
    return engine
  }

  private memU8(): Uint8Array {
    return new Uint8Array(this.exports.memory.buffer)
  }

  private writeScratch(off: number, data: Uint8Array): void {
    if (off < 0 || off + data.length > this.scratchCap) {
      throw new Error(`WASM scratch overflow at ${off}+${data.length}`)
    }
    this.memU8().set(data, this.scratchPtr + off)
  }

  private readScratch(off: number, len: number): Uint8Array {
    return this.memU8().slice(this.scratchPtr + off, this.scratchPtr + off + len)
  }

  private zeroScratch(off: number, len: number): void {
    this.memU8().fill(0, this.scratchPtr + off, this.scratchPtr + off + len)
  }

  private setIds(ids: ReadonlyArray<number>): void {
    for (let i = 0; i < ids.length; i++) {
      this.exports.oa_sov_set_id(i, ids[i]!)
    }
  }

  version(): number {
    return this.exports.oa_sov_version()
  }

  deriveKeypairFromSecret(secretHex?: string): {
    readonly secretHex: string
    readonly pubkeyHex: string
  } {
    const sec = secretHex ? hexToBytes(secretHex) : new Uint8Array(crypto.randomBytes(32))
    const aux = new Uint8Array(32)
    const msg = new Uint8Array(32)
    this.writeScratch(0, sec)
    this.writeScratch(32, aux)
    this.writeScratch(64, msg)
    const rc = this.exports.oa_sov_schnorr_sign_oneshot(0, 32, 64, 96, 128)
    const pub = this.readScratch(96, 32)
    this.zeroScratch(0, 256)
    if (rc !== 0) {
      throw new Error(`oa_sov_schnorr_sign_oneshot failed (${rc})`)
    }
    return { secretHex: bytesToHex(sec), pubkeyHex: bytesToHex(pub) }
  }

  dealThresholdKeyset(opts: {
    readonly threshold: number
    readonly totalSigners: number
    readonly network: SovereignBitcoinNetwork
    readonly secretHex?: string
    readonly transportSecretsHex?: ReadonlyArray<string>
  }): DealtSovereignKeyset {
    const { threshold, totalSigners, network } = opts
    const sec = opts.secretHex
      ? hexToBytes(opts.secretHex)
      : new Uint8Array(crypto.randomBytes(32))
    const secretOff = 0
    const tpkOff = 32
    const tapOff = 65
    const addrOff = 97
    const addrCap = 96
    const secsharesOff = 256
    const pubsharesOff = secsharesOff + 32 * totalSigners
    this.writeScratch(secretOff, sec)
    const addrLen = this.exports.oa_sov_deal(
      secretOff,
      totalSigners,
      threshold,
      NET_TO_SW[network],
      tpkOff,
      tapOff,
      addrOff,
      addrCap,
      secsharesOff,
      pubsharesOff
    )
    if (addrLen <= 0) {
      this.zeroScratch(0, pubsharesOff + 33 * totalSigners)
      throw new Error(`oa_sov_deal failed (${addrLen})`)
    }
    const tpk33 = this.readScratch(tpkOff, 33)
    const tap32 = this.readScratch(tapOff, 32)
    const taprootAddress = Buffer.from(this.readScratch(addrOff, addrLen)).toString("utf8")
    const secshares = this.readScratch(secsharesOff, 32 * totalSigners)
    const pubshares = this.readScratch(pubsharesOff, 33 * totalSigners)
    this.zeroScratch(0, pubsharesOff + 33 * totalSigners)

    const threshPk33Hex = bytesToHex(tpk33)
    const agentPubkeyHex = bytesToHex(tpk33.subarray(1, 33))
    const taprootPubkeyHex = bytesToHex(tap32)
    const npub = encodeNpub(agentPubkeyHex)

    const members: Array<FrostrMemberDescriptor> = []
    const shares: Array<FrostrShareCredential> = []
    for (let i = 0; i < totalSigners; i++) {
      const kp = this.deriveKeypairFromSecret(opts.transportSecretsHex?.[i])
      const secshare32Hex = bytesToHex(secshares.subarray(32 * i, 32 * i + 32))
      const pubshare33Hex = bytesToHex(pubshares.subarray(33 * i, 33 * i + 33))
      members.push({
        index: i,
        pubshare33Hex,
        transportPubkeyHex: kp.pubkeyHex
      })
      shares.push({
        version: 1,
        index: i,
        threshold,
        totalSigners,
        secshare32Hex,
        pubshare33Hex,
        threshPk33Hex,
        agentPubkeyHex,
        transportSecretHex: kp.secretHex
      })
    }
    secshares.fill(0)

    const group: FrostrGroupCredential = {
      version: 1,
      threshold,
      totalSigners,
      threshPk33Hex,
      agentPubkeyHex,
      members
    }

    return {
      group,
      groupCredential: encodeGroupCredential(group),
      shares,
      shareCredentials: shares.map((s) => encodeShareCredential(s)),
      agentPubkeyHex,
      npub,
      taprootPubkeyHex,
      taprootAddress,
      network
    }
  }

  nonceGen(opts: {
    readonly secshare32Hex: string
    readonly signerId: number
    readonly pubshare33Hex: string
    readonly threshPk33Hex: string
    readonly taprootTweaked: boolean
    readonly msg32Hex: string
    readonly rand32Hex?: string
  }): { readonly secnonce64Hex: string; readonly pubnonce66Hex: string } {
    const rnd = opts.rand32Hex
      ? hexToBytes(opts.rand32Hex)
      : new Uint8Array(crypto.randomBytes(32))
    this.writeScratch(0, rnd)
    this.writeScratch(32, hexToBytes(opts.secshare32Hex))
    this.writeScratch(64, hexToBytes(opts.pubshare33Hex))
    this.writeScratch(97, hexToBytes(opts.threshPk33Hex))
    this.writeScratch(130, hexToBytes(opts.msg32Hex))
    const rc = this.exports.oa_sov_nonce_gen(
      0,
      32,
      opts.signerId,
      64,
      97,
      opts.taprootTweaked ? 1 : 0,
      130,
      162,
      226
    )
    const secnonce = this.readScratch(162, 64)
    const pubnonce = this.readScratch(226, 66)
    this.zeroScratch(0, 320)
    if (rc !== 0) {
      throw new Error(`oa_sov_nonce_gen failed (${rc})`)
    }
    return {
      secnonce64Hex: bytesToHex(secnonce),
      pubnonce66Hex: bytesToHex(pubnonce)
    }
  }

  nonceAgg(pubnonces66Hex: ReadonlyArray<string>): string {
    const u = pubnonces66Hex.length
    for (let i = 0; i < u; i++) {
      this.writeScratch(66 * i, hexToBytes(pubnonces66Hex[i]!))
    }
    const aggOff = 66 * u
    const rc = this.exports.oa_sov_nonce_agg(0, u, aggOff)
    const agg = this.readScratch(aggOff, 66)
    this.zeroScratch(0, aggOff + 66)
    if (rc !== 0) {
      throw new Error(`oa_sov_nonce_agg failed (${rc})`)
    }
    return bytesToHex(agg)
  }

  partialSign(opts: {
    readonly secnonce64Hex: string
    readonly secshare32Hex: string
    readonly signerId: number
    readonly totalSigners: number
    readonly threshold: number
    readonly signerIds: ReadonlyArray<number>
    readonly signerPubshares33Hex: ReadonlyArray<string>
    readonly threshPk33Hex: string
    readonly aggnonce66Hex: string
    readonly taprootTweaked: boolean
    readonly msg32Hex: string
  }): string {
    const u = opts.signerIds.length
    this.setIds(opts.signerIds)
    this.writeScratch(0, hexToBytes(opts.secnonce64Hex))
    this.writeScratch(64, hexToBytes(opts.secshare32Hex))
    const pubsOff = 96
    for (let i = 0; i < u; i++) {
      this.writeScratch(pubsOff + 33 * i, hexToBytes(opts.signerPubshares33Hex[i]!))
    }
    const tpkOff = pubsOff + 33 * u
    const aggOff = tpkOff + 33
    const msgOff = aggOff + 66
    const psigOff = msgOff + 32
    this.writeScratch(tpkOff, hexToBytes(opts.threshPk33Hex))
    this.writeScratch(aggOff, hexToBytes(opts.aggnonce66Hex))
    this.writeScratch(msgOff, hexToBytes(opts.msg32Hex))
    const rc = this.exports.oa_sov_partial_sign(
      0,
      64,
      opts.signerId,
      opts.totalSigners,
      opts.threshold,
      u,
      pubsOff,
      tpkOff,
      aggOff,
      opts.taprootTweaked ? 1 : 0,
      msgOff,
      psigOff
    )
    const psig = this.readScratch(psigOff, 32)
    this.zeroScratch(0, psigOff + 32)
    if (rc !== 0) {
      throw new Error(`oa_sov_partial_sign failed (${rc})`)
    }
    return bytesToHex(psig)
  }

  partialVerifyAndAgg(opts: {
    readonly psigs32Hex: ReadonlyArray<string>
    readonly pubnonces66Hex: ReadonlyArray<string>
    readonly totalSigners: number
    readonly threshold: number
    readonly signerIds: ReadonlyArray<number>
    readonly signerPubshares33Hex: ReadonlyArray<string>
    readonly threshPk33Hex: string
    readonly taprootTweaked: boolean
    readonly msg32Hex: string
  }): string {
    const u = opts.signerIds.length
    this.setIds(opts.signerIds)
    let off = 0
    const psigsOff = off
    for (let i = 0; i < u; i++) {
      this.writeScratch(off, hexToBytes(opts.psigs32Hex[i]!))
      off += 32
    }
    const pnsOff = off
    for (let i = 0; i < u; i++) {
      this.writeScratch(off, hexToBytes(opts.pubnonces66Hex[i]!))
      off += 66
    }
    const pubsOff = off
    for (let i = 0; i < u; i++) {
      this.writeScratch(off, hexToBytes(opts.signerPubshares33Hex[i]!))
      off += 33
    }
    const tpkOff = off
    this.writeScratch(tpkOff, hexToBytes(opts.threshPk33Hex))
    off += 33
    const msgOff = off
    this.writeScratch(msgOff, hexToBytes(opts.msg32Hex))
    off += 32
    const sigOff = off
    const rc = this.exports.oa_sov_partial_verify_and_agg(
      psigsOff,
      pnsOff,
      opts.totalSigners,
      opts.threshold,
      u,
      pubsOff,
      tpkOff,
      opts.taprootTweaked ? 1 : 0,
      msgOff,
      sigOff
    )
    const sig = this.readScratch(sigOff, 64)
    this.zeroScratch(0, sigOff + 64)
    if (rc !== 0) {
      throw new Error(`oa_sov_partial_verify_and_agg failed (${rc})`)
    }
    return bytesToHex(sig)
  }

  ecdhPartial(opts: {
    readonly secshare32Hex: string
    readonly signerId: number
    readonly signerIds: ReadonlyArray<number>
    readonly peerPubkeyX32Hex: string
  }): string {
    const u = opts.signerIds.length
    this.setIds(opts.signerIds)
    this.writeScratch(0, hexToBytes(opts.secshare32Hex))
    this.writeScratch(32, hexToBytes(opts.peerPubkeyX32Hex))
    const rc = this.exports.oa_sov_ecdh_partial(0, opts.signerId, u, 32, 64)
    const partial = this.readScratch(64, 33)
    this.zeroScratch(0, 128)
    if (rc !== 0) {
      throw new Error(`oa_sov_ecdh_partial failed (${rc})`)
    }
    return bytesToHex(partial)
  }

  ecdhCombineConversationKey(partials33Hex: ReadonlyArray<string>): string {
    const u = partials33Hex.length
    for (let i = 0; i < u; i++) {
      this.writeScratch(33 * i, hexToBytes(partials33Hex[i]!))
    }
    const ckOff = 33 * u
    const rc = this.exports.oa_sov_ecdh_combine_conv_key(0, u, ckOff)
    const ck = this.readScratch(ckOff, 32)
    this.zeroScratch(0, ckOff + 32)
    if (rc !== 0) {
      throw new Error(`oa_sov_ecdh_combine_conv_key failed (${rc})`)
    }
    return bytesToHex(ck)
  }

  singleConversationKey(secret32Hex: string, peerPubkeyX32Hex: string): string {
    this.writeScratch(0, hexToBytes(secret32Hex))
    this.writeScratch(32, hexToBytes(peerPubkeyX32Hex))
    const rc = this.exports.oa_sov_single_conv_key(0, 32, 64)
    const ck = this.readScratch(64, 32)
    this.zeroScratch(0, 128)
    if (rc !== 0) {
      throw new Error(`oa_sov_single_conv_key failed (${rc})`)
    }
    return bytesToHex(ck)
  }

  nip44EncryptWithConvKey(convKey32Hex: string, plaintext: string, nonce32Hex?: string): string {
    const ck = hexToBytes(convKey32Hex)
    const nonce = nonce32Hex
      ? hexToBytes(nonce32Hex)
      : new Uint8Array(crypto.randomBytes(32))
    const pt = new Uint8Array(Buffer.from(plaintext, "utf8"))
    if (pt.length === 0 || pt.length > 48_000) {
      throw new Error(`NIP-44 plaintext length ${pt.length} outside [1, 48000]`)
    }
    const ckOff = 0
    const nonceOff = 32
    const ptOff = 64
    const workOff = ptOff + pt.length + 16
    const workLen = 131_072
    const outOff = workOff + workLen
    const outLen = this.scratchCap - outOff
    this.writeScratch(ckOff, ck)
    this.writeScratch(nonceOff, nonce)
    this.writeScratch(ptOff, pt)
    const written = this.exports.oa_sov_nip44_encrypt(
      ckOff,
      nonceOff,
      ptOff,
      pt.length,
      workOff,
      workLen,
      outOff,
      outLen
    )
    if (written <= 0) {
      this.zeroScratch(0, outOff + 256)
      throw new Error(`oa_sov_nip44_encrypt failed (${written})`)
    }
    const payload = Buffer.from(this.readScratch(outOff, written)).toString("utf8")
    this.zeroScratch(0, outOff + written)
    return payload
  }

  nip44DecryptWithConvKey(convKey32Hex: string, payload: string): string {
    const ck = hexToBytes(convKey32Hex)
    const payBytes = new Uint8Array(Buffer.from(payload, "utf8"))
    const ckOff = 0
    const payOff = 32
    const workOff = payOff + payBytes.length + 16
    const workLen = 131_072
    const outOff = workOff + workLen
    const outLen = this.scratchCap - outOff
    this.writeScratch(ckOff, ck)
    this.writeScratch(payOff, payBytes)
    const written = this.exports.oa_sov_nip44_decrypt(
      ckOff,
      payOff,
      payBytes.length,
      workOff,
      workLen,
      outOff,
      outLen
    )
    if (written < 0) {
      this.zeroScratch(0, outOff + 256)
      throw new Error(`oa_sov_nip44_decrypt failed (${written})`)
    }
    const text = Buffer.from(this.readScratch(outOff, written)).toString("utf8")
    this.zeroScratch(0, outOff + written)
    return text
  }

  signSchnorr(secret32Hex: string, msg32Hex: string, aux32Hex?: string): {
    readonly pubkeyHex: string
    readonly sig64Hex: string
  } {
    const aux = aux32Hex ? hexToBytes(aux32Hex) : new Uint8Array(crypto.randomBytes(32))
    this.writeScratch(0, hexToBytes(secret32Hex))
    this.writeScratch(32, aux)
    this.writeScratch(64, hexToBytes(msg32Hex))
    const rc = this.exports.oa_sov_schnorr_sign_oneshot(0, 32, 64, 96, 128)
    const pub = this.readScratch(96, 32)
    const sig = this.readScratch(128, 64)
    this.zeroScratch(0, 256)
    if (rc !== 0) {
      throw new Error(`oa_sov_schnorr_sign_oneshot failed (${rc})`)
    }
    return { pubkeyHex: bytesToHex(pub), sig64Hex: bytesToHex(sig) }
  }

  verifySchnorr(msg32Hex: string, pubkey32Hex: string, sig64Hex: string): boolean {
    this.writeScratch(0, hexToBytes(msg32Hex))
    this.writeScratch(32, hexToBytes(pubkey32Hex))
    this.writeScratch(64, hexToBytes(sig64Hex))
    const ok = this.exports.oa_sov_schnorr_verify(0, 32, 64) === 1
    this.zeroScratch(0, 128)
    return ok
  }

  signNostrEventSingleKey(
    secret32Hex: string,
    template: Omit<UnsignedNostrEvent, "pubkey">
  ): SignedNostrEvent {
    const { pubkeyHex } = this.deriveKeypairFromSecret(secret32Hex)
    const unsigned: UnsignedNostrEvent = {
      pubkey: pubkeyHex,
      created_at: template.created_at,
      kind: template.kind,
      tags: template.tags,
      content: template.content
    }
    const { idHex } = computeNostrEventId(unsigned)
    const { sig64Hex } = this.signSchnorr(secret32Hex, idHex)
    return { ...unsigned, id: idHex, sig: sig64Hex }
  }

  verifyNostrEvent(ev: SignedNostrEvent): boolean {
    const { idHex } = computeNostrEventId(ev)
    if (idHex !== ev.id) return false
    return this.verifySchnorr(ev.id, ev.pubkey, ev.sig)
  }

  treasuryReserveAdmit(input: TreasuryReserveCheckInput): TreasuryReserveCheckResult {
    const unitCode = input.unit === "msat" ? 2 : 1
    const code = this.exports.oa_sov_treasury_reserve_admit(
      unitCode,
      BigInt(input.perOpMicrounits),
      BigInt(input.feeCeilingMicrounits),
      BigInt(input.allowanceMicrounits),
      BigInt(input.reserveFloorMicrounits),
      input.warnAtBps,
      input.conserveAtBps,
      BigInt(input.spenderCapMicrounits),
      BigInt(input.spenderSpentMicrounits),
      BigInt(input.replenishedMicrounits),
      BigInt(input.settledMicrounits),
      BigInt(input.heldMicrounits),
      BigInt(input.unknownMicrounits),
      input.consecutiveFailures,
      BigInt(input.amountMicrounits),
      BigInt(input.feeMicrounits),
      BigInt(input.balanceMicrounits),
      BigInt(input.nowSec),
      BigInt(input.startsAtSec),
      BigInt(input.expiresAtSec)
    )
    const s64 = new BigInt64Array(this.exports.memory.buffer, this.outS64Ptr, 2)
    return {
      code,
      allowed: code === 0,
      newHeldMicrounits: Number(s64[0]!),
      cutoffTier: Number(s64[1]!)
    }
  }
}

export class SovereignCore extends Context.Service<SovereignCore, SovereignCoreEngine>()(
  "@openagentsinc/agent/SovereignCore"
) {}

export const SovereignCoreLive: Layer.Layer<SovereignCore, SovereignCoreError> = Layer.effect(
  SovereignCore,
  Effect.try({
    try: () => SovereignCoreEngine.loadSync(),
    catch: (err) =>
      new SovereignCoreError({
        operation: "loadSync",
        code: -1,
        message: err instanceof Error ? err.message : String(err)
      })
  })
)
