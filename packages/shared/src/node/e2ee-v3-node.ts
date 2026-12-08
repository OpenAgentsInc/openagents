/**
 * Native Node.js 24+ Post-Quantum (`ML-KEM-768`, `ML-KEM-1024`, `ML-DSA-65`,
 * `ML-DSA-87`) + Classical (`X25519`, `Ed25519`) crypto provider for
 * `@openagentsinc/shared/e2ee-v3`, PQ-MLS, and E2EE CRDT.
 *
 * Isolated under `src/node/` to preserve strict browser/WKWebView bundle boundaries.
 */

import * as crypto from "node:crypto"
import {
  combineHybridKemSecrets,
  setDefaultOa3eCryptoProvider,
  type HybridKemEncapResult,
  type HybridKemKeyPair,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eCryptoProvider,
  type Oa3eKemAlgorithm,
  type Oa3eSigAlgorithm
} from "../e2ee-v3.ts"
import { readU32Be, writeU32Be } from "../e2ee-v3-primitives.ts"
import { concatBytes } from "../sha256.ts"

const SPKI_PREFIX = {
  x25519: Buffer.from("302a300506032b656e032100", "hex"),
  ed25519: Buffer.from("302a300506032b6570032100", "hex"),
  "ml-kem-768": Buffer.from("308204b2300b0609608648016503040402038204a100", "hex"),
  "ml-kem-1024": Buffer.from("30820632300b06096086480165030404030382062100", "hex"),
  "ml-dsa-65": Buffer.from("308207b2300b0609608648016503040312038207a100", "hex"),
  "ml-dsa-87": Buffer.from("30820a32300b060960864801650304031303820a2100", "hex")
} as const

type NodeKeyAlg = keyof typeof SPKI_PREFIX

const exportRawPublicKey = (alg: NodeKeyAlg, key: crypto.KeyObject): Uint8Array => {
  const der = key.export({ type: "spki", format: "der" })
  const prefix = SPKI_PREFIX[alg]
  if (der.length <= prefix.length || !der.subarray(0, prefix.length).equals(prefix)) {
    throw new Error(`Unexpected SPKI prefix for ${alg}`)
  }
  return new Uint8Array(der.subarray(prefix.length))
}

const importRawPublicKey = (alg: NodeKeyAlg, raw: Uint8Array): crypto.KeyObject => {
  const prefix = SPKI_PREFIX[alg]
  const der = Buffer.concat([prefix, Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)])
  return crypto.createPublicKey({ key: der, format: "der", type: "spki" })
}

const encodeTwoBlobs = (a: Uint8Array, b: Uint8Array): Uint8Array =>
  concatBytes(writeU32Be(a.length), a, writeU32Be(b.length), b)

const decodeTwoBlobs = (encoded: Uint8Array): readonly [Uint8Array, Uint8Array] => {
  if (encoded.length < 8) {
    throw new Error("Malformed hybrid private key encoding")
  }
  const lenA = readU32Be(encoded, 0)
  const startB = 4 + lenA
  if (startB + 4 > encoded.length) {
    throw new Error("Malformed hybrid private key encoding (part A truncated)")
  }
  const lenB = readU32Be(encoded, startB)
  if (startB + 4 + lenB !== encoded.length) {
    throw new Error("Malformed hybrid private key encoding (part B length mismatch)")
  }
  return [
    encoded.subarray(4, 4 + lenA),
    encoded.subarray(startB + 4, startB + 4 + lenB)
  ]
}

const importPkcs8 = (der: Uint8Array): crypto.KeyObject =>
  crypto.createPrivateKey({
    key: Buffer.from(der.buffer, der.byteOffset, der.byteLength),
    format: "der",
    type: "pkcs8"
  })

const mlkemNodeAlg = (algorithm: Oa3eKemAlgorithm): "ml-kem-768" | "ml-kem-1024" =>
  algorithm === "x25519-ml-kem-1024" ? "ml-kem-1024" : "ml-kem-768"

const mldsaNodeAlg = (algorithm: Oa3eSigAlgorithm): "ml-dsa-65" | "ml-dsa-87" =>
  algorithm === "ed25519-ml-dsa-87" ? "ml-dsa-87" : "ml-dsa-65"

const mlkemPublicKeySize = (algorithm: Oa3eKemAlgorithm): number =>
  algorithm === "x25519-ml-kem-1024" ? 1568 : 1184

const mlkemCiphertextSize = (algorithm: Oa3eKemAlgorithm): number =>
  algorithm === "x25519-ml-kem-1024" ? 1568 : 1088

const mldsaPublicKeySize = (algorithm: Oa3eSigAlgorithm): number =>
  algorithm === "ed25519-ml-dsa-87" ? 2592 : 1952

// Node 24 exposes crypto.encapsulate / crypto.decapsulate; narrow types cleanly
interface NodeKemApi {
  encapsulate(publicKey: crypto.KeyObject): { ciphertext: Buffer; sharedKey: Buffer }
  decapsulate(privateKey: crypto.KeyObject, ciphertext: Uint8Array): Buffer
}

const getNodeKemApi = (): NodeKemApi => {
  const c = crypto as unknown as Partial<NodeKemApi>
  if (typeof c.encapsulate !== "function" || typeof c.decapsulate !== "function") {
    throw new Error("Node.js >= 24 with native ML-KEM (crypto.encapsulate/decapsulate) is required")
  }
  return c as NodeKemApi
}

export const createNodeOa3eCryptoProvider = (): Oa3eCryptoProvider => ({
  name: "node-native-pqc-v24",

  generateKemKeyPair(algorithm: Oa3eKemAlgorithm): HybridKemKeyPair {
    const pqAlg = mlkemNodeAlg(algorithm)
    const xKp = crypto.generateKeyPairSync("x25519")
    const pqKp = crypto.generateKeyPairSync(pqAlg as unknown as "ed25519")
    const xPub = exportRawPublicKey("x25519", xKp.publicKey)
    const pqPub = exportRawPublicKey(pqAlg, pqKp.publicKey)
    const xPriv = new Uint8Array(xKp.privateKey.export({ type: "pkcs8", format: "der" }))
    const pqPriv = new Uint8Array(pqKp.privateKey.export({ type: "pkcs8", format: "der" }))
    return {
      algorithm,
      publicKey: concatBytes(xPub, pqPub),
      secretKey: encodeTwoBlobs(xPriv, pqPriv)
    }
  },

  encapsulate(algorithm: Oa3eKemAlgorithm, recipientPublicKey: Uint8Array): HybridKemEncapResult {
    const pqAlg = mlkemNodeAlg(algorithm)
    const expectedLen = 32 + mlkemPublicKeySize(algorithm)
    if (recipientPublicKey.length !== expectedLen) {
      throw new RangeError(
        `Invalid ${algorithm} public key length: expected ${expectedLen}, got ${recipientPublicKey.length}`
      )
    }
    const xRecipPub = importRawPublicKey("x25519", recipientPublicKey.subarray(0, 32))
    const pqRecipPub = importRawPublicKey(pqAlg, recipientPublicKey.subarray(32))

    const xEph = crypto.generateKeyPairSync("x25519")
    const xEphPubRaw = exportRawPublicKey("x25519", xEph.publicKey)
    const xSs = new Uint8Array(
      crypto.diffieHellman({ privateKey: xEph.privateKey, publicKey: xRecipPub })
    )

    const kem = getNodeKemApi()
    const pqEnc = kem.encapsulate(pqRecipPub)
    const pqCt = new Uint8Array(pqEnc.ciphertext)
    const pqSs = new Uint8Array(pqEnc.sharedKey)

    const sharedSecret = combineHybridKemSecrets({
      algorithm,
      x25519SharedSecret: xSs,
      mlkemSharedSecret: pqSs,
      x25519EphemeralPub: xEphPubRaw,
      recipientPublicKey,
      mlkemCiphertext: pqCt
    })

    xSs.fill(0)
    pqSs.fill(0)

    return {
      capsule: concatBytes(xEphPubRaw, pqCt),
      sharedSecret
    }
  },

  decapsulate(
    algorithm: Oa3eKemAlgorithm,
    recipientSecretKey: Uint8Array,
    recipientPublicKey: Uint8Array,
    capsule: Uint8Array
  ): Uint8Array {
    const expectedCapsule = 32 + mlkemCiphertextSize(algorithm)
    if (capsule.length !== expectedCapsule) {
      throw new RangeError(
        `Invalid ${algorithm} capsule length: expected ${expectedCapsule}, got ${capsule.length}`
      )
    }
    const [xPrivDer, pqPrivDer] = decodeTwoBlobs(recipientSecretKey)
    const xPriv = importPkcs8(xPrivDer)
    const pqPriv = importPkcs8(pqPrivDer)

    const xEphPubRaw = capsule.subarray(0, 32)
    const pqCt = capsule.subarray(32)
    const xEphPub = importRawPublicKey("x25519", xEphPubRaw)
    const xSs = new Uint8Array(
      crypto.diffieHellman({ privateKey: xPriv, publicKey: xEphPub })
    )

    const kem = getNodeKemApi()
    const pqSs = new Uint8Array(kem.decapsulate(pqPriv, pqCt))

    const sharedSecret = combineHybridKemSecrets({
      algorithm,
      x25519SharedSecret: xSs,
      mlkemSharedSecret: pqSs,
      x25519EphemeralPub: xEphPubRaw,
      recipientPublicKey,
      mlkemCiphertext: pqCt
    })

    xSs.fill(0)
    pqSs.fill(0)
    return sharedSecret
  },

  generateSigKeyPair(algorithm: Oa3eSigAlgorithm): HybridSigKeyPair {
    const pqAlg = mldsaNodeAlg(algorithm)
    const edKp = crypto.generateKeyPairSync("ed25519")
    const pqKp = crypto.generateKeyPairSync(pqAlg as unknown as "ed25519")
    const edPub = exportRawPublicKey("ed25519", edKp.publicKey)
    const pqPub = exportRawPublicKey(pqAlg, pqKp.publicKey)
    const edPriv = new Uint8Array(edKp.privateKey.export({ type: "pkcs8", format: "der" }))
    const pqPriv = new Uint8Array(pqKp.privateKey.export({ type: "pkcs8", format: "der" }))
    return {
      algorithm,
      publicKey: concatBytes(edPub, pqPub),
      secretKey: encodeTwoBlobs(edPriv, pqPriv)
    }
  },

  signHybrid(
    algorithm: Oa3eSigAlgorithm,
    secretKey: Uint8Array,
    message: Uint8Array
  ): HybridSignature {
    void algorithm
    const [edPrivDer, pqPrivDer] = decodeTwoBlobs(secretKey)
    const edPriv = importPkcs8(edPrivDer)
    const pqPriv = importPkcs8(pqPrivDer)
    const msgBuf = Buffer.from(message.buffer, message.byteOffset, message.byteLength)
    const ed25519Sig = new Uint8Array(crypto.sign(null, msgBuf, edPriv))
    const mldsaSig = new Uint8Array(crypto.sign(null, msgBuf, pqPriv))
    return { ed25519Sig, mldsaSig }
  },

  verifyHybrid(
    algorithm: Oa3eSigAlgorithm,
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: HybridSignature
  ): boolean {
    const pqAlg = mldsaNodeAlg(algorithm)
    const expectedPubLen = 32 + mldsaPublicKeySize(algorithm)
    if (publicKey.length !== expectedPubLen) return false
    try {
      const edPub = importRawPublicKey("ed25519", publicKey.subarray(0, 32))
      const pqPub = importRawPublicKey(pqAlg, publicKey.subarray(32))
      const msgBuf = Buffer.from(message.buffer, message.byteOffset, message.byteLength)
      const edOk = crypto.verify(
        null,
        msgBuf,
        edPub,
        Buffer.from(
          signature.ed25519Sig.buffer,
          signature.ed25519Sig.byteOffset,
          signature.ed25519Sig.byteLength
        )
      )
      if (!edOk) return false
      return crypto.verify(
        null,
        msgBuf,
        pqPub,
        Buffer.from(
          signature.mldsaSig.buffer,
          signature.mldsaSig.byteOffset,
          signature.mldsaSig.byteLength
        )
      )
    } catch {
      return false
    }
  }
})

export const nodeOa3eCryptoProvider: Oa3eCryptoProvider = createNodeOa3eCryptoProvider()

export const installNodeOa3eCryptoProvider = (): Oa3eCryptoProvider => {
  setDefaultOa3eCryptoProvider(nodeOa3eCryptoProvider)
  return nodeOa3eCryptoProvider
}
