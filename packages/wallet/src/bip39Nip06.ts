import crypto from "node:crypto"
import { getPublicKeyHex, pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { BIP39_ENGLISH_WORDS, BIP39_WORD_TO_INDEX } from "./bip39Words.ts"

const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

export interface Nip06AgentIdentity {
  readonly derivationPath: string
  readonly privateKeyHex: string
  readonly pubkeyHex: string
  readonly npub: string
}

export const normalizeMnemonicPhrase = (mnemonic: string): string =>
  mnemonic
    .normalize("NFKD")
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((w) => w.length > 0)
    .join(" ")

export const entropyToMnemonic = (entropy: Uint8Array): string => {
  const byteLength = entropy.byteLength
  if (
    byteLength !== 16 &&
    byteLength !== 20 &&
    byteLength !== 24 &&
    byteLength !== 28 &&
    byteLength !== 32
  ) {
    throw new Error(
      `Expected 16, 20, 24, 28, or 32 bytes of entropy for BIP-39 mnemonic, got ${byteLength}.`
    )
  }
  const hash = crypto.createHash("sha256").update(entropy).digest()
  let bits = ""
  for (const byte of entropy) {
    bits += byte.toString(2).padStart(8, "0")
  }
  const checksumBitsLen = byteLength / 4
  bits += hash[0]!.toString(2).padStart(8, "0").slice(0, checksumBitsLen)

  const wordCount = bits.length / 11
  const words: Array<string> = []
  for (let i = 0; i < wordCount; i++) {
    const idx = Number.parseInt(bits.slice(i * 11, (i + 1) * 11), 2)
    const word = BIP39_ENGLISH_WORDS[idx]
    if (!word) {
      throw new Error(`BIP-39 word index out of range: ${idx}`)
    }
    words.push(word)
  }
  return words.join(" ")
}

export const entropyToMnemonic12 = (entropy16: Uint8Array): string => {
  if (entropy16.byteLength !== 16) {
    throw new Error(`Expected 16 bytes of entropy for 12-word BIP-39 mnemonic, got ${entropy16.byteLength}.`)
  }
  return entropyToMnemonic(entropy16)
}

export const mnemonicToEntropy = (rawMnemonic: string): Buffer => {
  const normalized = normalizeMnemonicPhrase(rawMnemonic)
  if (!normalized) {
    throw new Error("Invalid BIP-39 mnemonic phrase (empty).")
  }
  const words = normalized.split(" ")
  if (
    words.length !== 12 &&
    words.length !== 15 &&
    words.length !== 18 &&
    words.length !== 21 &&
    words.length !== 24
  ) {
    throw new Error(`Invalid BIP-39 mnemonic word count: ${words.length}.`)
  }
  let bits = ""
  for (const w of words) {
    const idx = BIP39_WORD_TO_INDEX.get(w)
    if (idx === undefined) {
      throw new Error("Invalid BIP-39 mnemonic phrase (unknown word).")
    }
    bits += idx.toString(2).padStart(11, "0")
  }
  const checksumBitsLen = words.length / 3
  const entropyBitsLen = bits.length - checksumBitsLen
  const entropyBytes = Buffer.alloc(entropyBitsLen / 8)
  for (let i = 0; i < entropyBytes.length; i++) {
    entropyBytes[i] = Number.parseInt(bits.slice(i * 8, (i + 1) * 8), 2)
  }
  const expectedChecksumBits = crypto
    .createHash("sha256")
    .update(entropyBytes)
    .digest()[0]!
    .toString(2)
    .padStart(8, "0")
    .slice(0, checksumBitsLen)
  const actualChecksumBits = bits.slice(entropyBitsLen)
  if (actualChecksumBits !== expectedChecksumBits) {
    throw new Error("Invalid BIP-39 mnemonic phrase (checksum mismatch).")
  }
  return entropyBytes
}

export const generateBip39Mnemonic12 = (): string =>
  entropyToMnemonic(crypto.randomBytes(16))

export const generateBip39Mnemonic24 = (): string =>
  entropyToMnemonic(crypto.randomBytes(32))

export const validateBip39Mnemonic = (rawMnemonic: string): boolean => {
  try {
    mnemonicToEntropy(rawMnemonic)
    return true
  } catch {
    return false
  }
}

export const mnemonicToSeedBytes = (rawMnemonic: string, passphrase = ""): Buffer => {
  const normalized = normalizeMnemonicPhrase(rawMnemonic)
  if (!validateBip39Mnemonic(normalized)) {
    throw new Error("Invalid BIP-39 mnemonic phrase (word list or checksum check failed).")
  }
  const salt = `mnemonic${passphrase.normalize("NFKD")}`
  return crypto.pbkdf2Sync(normalized, salt, 2048, 64, "sha512")
}

const bytesToBigInt = (buf: Uint8Array): bigint => {
  let acc = 0n
  for (const b of buf) {
    acc = (acc << 8n) | BigInt(b)
  }
  return acc
}

const bigIntTo32Bytes = (num: bigint): Buffer => {
  const hex = num.toString(16).padStart(64, "0")
  return Buffer.from(hex, "hex")
}

const SECP256K1_P =
  0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn
const SECP256K1_GX =
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n
const SECP256K1_GY =
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n

interface JacobianPoint {
  readonly x: bigint
  readonly y: bigint
  readonly z: bigint
}

const JACOBIAN_INF: JacobianPoint = { x: 0n, y: 1n, z: 0n }
const JACOBIAN_G: JacobianPoint = { x: SECP256K1_GX, y: SECP256K1_GY, z: 1n }

const modP = (a: bigint): bigint => {
  const r = a % SECP256K1_P
  return r >= 0n ? r : r + SECP256K1_P
}

const modInvP = (a: bigint): bigint => {
  let lm = 1n
  let hm = 0n
  let low = modP(a)
  let high = SECP256K1_P
  while (low > 1n) {
    const r = high / low
    const nm = hm - lm * r
    const nw = high - low * r
    hm = lm
    lm = nm
    high = low
    low = nw
  }
  return modP(lm)
}

const pointDouble = (p: JacobianPoint): JacobianPoint => {
  if (p.z === 0n || p.y === 0n) return JACOBIAN_INF
  const y1Sq = modP(p.y * p.y)
  const s = modP(4n * p.x * y1Sq)
  const m = modP(3n * p.x * p.x)
  const x3 = modP(m * m - 2n * s)
  const y1Fourth = modP(y1Sq * y1Sq)
  const y3 = modP(m * (s - x3) - 8n * y1Fourth)
  const z3 = modP(2n * p.y * p.z)
  return { x: x3, y: y3, z: z3 }
}

const pointAdd = (p: JacobianPoint, q: JacobianPoint): JacobianPoint => {
  if (p.z === 0n) return q
  if (q.z === 0n) return p
  const z1Sq = modP(p.z * p.z)
  const z2Sq = modP(q.z * q.z)
  const u1 = modP(p.x * z2Sq)
  const u2 = modP(q.x * z1Sq)
  const s1 = modP(p.y * modP(z2Sq * q.z))
  const s2 = modP(q.y * modP(z1Sq * p.z))
  if (u1 === u2) {
    return s1 === s2 ? pointDouble(p) : JACOBIAN_INF
  }
  const h = modP(u2 - u1)
  const r = modP(s2 - s1)
  const hSq = modP(h * h)
  const hCube = modP(h * hSq)
  const u1hSq = modP(u1 * hSq)
  const x3 = modP(r * r - hCube - 2n * u1hSq)
  const y3 = modP(r * (u1hSq - x3) - s1 * hCube)
  const z3 = modP(h * p.z * q.z)
  return { x: x3, y: y3, z: z3 }
}

const compressedSecp256k1Pubkey = (privKey32: Buffer): Buffer => {
  let k = bytesToBigInt(privKey32)
  let result: JacobianPoint = JACOBIAN_INF
  let addend: JacobianPoint = JACOBIAN_G
  while (k > 0n) {
    if ((k & 1n) === 1n) {
      result = pointAdd(result, addend)
    }
    addend = pointDouble(addend)
    k >>= 1n
  }
  const zInv = modInvP(result.z)
  const zInvSq = modP(zInv * zInv)
  const ax = modP(result.x * zInvSq)
  const ay = modP(result.y * modP(zInvSq * zInv))
  const out = Buffer.alloc(33)
  out[0] = (ay & 1n) === 0n ? 0x02 : 0x03
  bigIntTo32Bytes(ax).copy(out, 1)
  return out
}

interface Bip32Node {
  readonly key: Buffer
  readonly chainCode: Buffer
}

const deriveBip32Child = (parent: Bip32Node, index: number, hardened: boolean): Bip32Node => {
  const data = Buffer.alloc(37)
  const serIndex = hardened ? (index | 0x80000000) >>> 0 : index >>> 0
  if (hardened) {
    data[0] = 0x00
    parent.key.copy(data, 1)
  } else {
    const pub = compressedSecp256k1Pubkey(parent.key)
    pub.copy(data, 0)
  }
  data.writeUInt32BE(serIndex, 33)

  const digest = crypto.createHmac("sha512", parent.chainCode).update(data).digest()
  const il = digest.subarray(0, 32)
  const ir = digest.subarray(32, 64)

  const ilNum = bytesToBigInt(il)
  if (ilNum === 0n || ilNum >= SECP256K1_N) {
    throw new Error("Invalid BIP-32 child scalar derived.")
  }
  const childNum = (ilNum + bytesToBigInt(parent.key)) % SECP256K1_N
  if (childNum === 0n) {
    throw new Error("Derived zero BIP-32 child private key.")
  }
  return {
    key: bigIntTo32Bytes(childNum),
    chainCode: Buffer.from(ir)
  }
}

/**
 * Derives the NIP-06 (`m/44'/1237'/<account>'/0/0`) agent signing identity
 * from the unified 12/24-word BIP-39 wallet mnemonic.
 */
export const deriveNip06AgentIdentity = (
  rawMnemonic: string,
  accountIndex = 0
): Nip06AgentIdentity => {
  if (!Number.isInteger(accountIndex) || accountIndex < 0) {
    throw new Error(`Invalid NIP-06 account index: ${accountIndex}`)
  }
  const seed = mnemonicToSeedBytes(rawMnemonic)
  const rootDigest = crypto.createHmac("sha512", "Bitcoin seed").update(seed).digest()
  let node: Bip32Node = {
    key: Buffer.from(rootDigest.subarray(0, 32)),
    chainCode: Buffer.from(rootDigest.subarray(32, 64))
  }
  const segments: ReadonlyArray<{ readonly index: number; readonly hardened: boolean }> = [
    { index: 44, hardened: true },
    { index: 1237, hardened: true },
    { index: accountIndex, hardened: true },
    { index: 0, hardened: false },
    { index: 0, hardened: false }
  ]
  for (const seg of segments) {
    node = deriveBip32Child(node, seg.index, seg.hardened)
  }

  const privateKeyHex = node.key.toString("hex")
  const pubkeyHex = getPublicKeyHex(privateKeyHex)
  const npub = pubkeyHexToNpub(pubkeyHex)
  return {
    derivationPath: `m/44'/1237'/${accountIndex}'/0/0`,
    privateKeyHex,
    pubkeyHex,
    npub
  }
}

export const deriveNip06KeypairFromMnemonic = deriveNip06AgentIdentity

/**
 * Scrubs any valid checksummed 12-word or 24-word BIP-39 mnemonic phrases appearing
 * inside arbitrary text (e.g. `.env` dumps or terminal outputs in coding traces)
 * without false-positiving on ordinary English prose.
 */
export const scrubBip39MnemonicsInText = (
  input: string
): { readonly text: string; readonly count: number } => {
  // Tokenize alphabetic words with their character spans so we replace ONLY the exact
  // 12-word or 24-word checksum-verified BIP-39 window and never eat adjacent tokens!
  const wordMatches: Array<{ readonly word: string; readonly start: number; readonly end: number }> = []
  const wordRe = /\b[a-zA-Z]{3,8}\b/g
  let m: RegExpExecArray | null
  while ((m = wordRe.exec(input)) !== null) {
    wordMatches.push({
      word: m[0].toLowerCase(),
      start: m.index,
      end: m.index + m[0].length
    })
  }
  if (wordMatches.length < 12) {
    return { text: input, count: 0 }
  }

  const replacements: Array<{ readonly start: number; readonly end: number }> = []
  let idx = 0
  while (idx + 12 <= wordMatches.length) {
    let matchedWindow = 0
    for (const windowLen of [24, 12] as const) {
      if (idx + windowLen > wordMatches.length) continue
      const slice = wordMatches.slice(idx, idx + windowLen)
      // Require adjacent words to be separated only by whitespace/quotes/commas (not `@`, `:`, `/`, `.`)
      let contiguous = true
      for (let j = 0; j + 1 < slice.length; j++) {
        const between = input.slice(slice[j]!.end, slice[j + 1]!.start)
        if (!/^[\s,;"'`]+$/.test(between)) {
          contiguous = false
          break
        }
      }
      if (!contiguous) continue
      if (slice.every((item) => BIP39_WORD_TO_INDEX.has(item.word))) {
        const candidate = slice.map((item) => item.word).join(" ")
        if (validateBip39Mnemonic(candidate)) {
          replacements.push({
            start: slice[0]!.start,
            end: slice[slice.length - 1]!.end
          })
          matchedWindow = windowLen
          break
        }
      }
    }
    idx += matchedWindow > 0 ? matchedWindow : 1
  }

  if (replacements.length === 0) {
    return { text: input, count: 0 }
  }

  let cursor = 0
  let out = ""
  for (const rep of replacements) {
    out += input.slice(cursor, rep.start) + "[REDACTED:bip39_mnemonic]"
    cursor = rep.end
  }
  out += input.slice(cursor)
  return { text: out, count: replacements.length }
}
