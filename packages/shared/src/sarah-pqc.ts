import { Schema } from "effect"

/**
 * Curated, provenance-tagged Post-Quantum Cryptography (PQC) knowledge base for
 * Sarah (`openagents.sarah.pqc_kb.v1`), synchronized with `OpenAgentsInc/pqc`
 * and Episode 303 anti-FUD calibration rules.
 */

export const PqcKnowledgeTopicId = Schema.Literals([
  "dec2-2026-advisory-calibration",
  "nist-fips-203-ml-kem",
  "nist-fips-204-ml-dsa",
  "nist-fips-205-slh-dsa",
  "symmetric-and-hashes-safe",
  "six-production-breakage-traps",
  "vetted-production-libraries",
  "bitcoin-nostr-protocol-nuance",
  "bip360-p2mr-and-shrincs"
])
export type PqcKnowledgeTopicId = typeof PqcKnowledgeTopicId.Type

export const PqcKnowledgeFact = Schema.Struct({
  id: PqcKnowledgeTopicId,
  title: Schema.String,
  summary: Schema.String,
  keyPoints: Schema.Array(Schema.String),
  citations: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      url: Schema.String
    })
  ),
  keywords: Schema.Array(Schema.String)
})
export type PqcKnowledgeFact = typeof PqcKnowledgeFact.Type

export const PqcAlgorithmSizeRow = Schema.Struct({
  algorithm: Schema.String,
  standard: Schema.String,
  role: Schema.Literals(["kem", "signature", "hybrid_kem"]),
  publicKeyBytes: Schema.Number,
  secretKeyBytes: Schema.Number,
  secretSeedBytes: Schema.NullOr(Schema.Number),
  ciphertextOrSignatureBytes: Schema.Number,
  notes: Schema.String
})
export type PqcAlgorithmSizeRow = typeof PqcAlgorithmSizeRow.Type

export const PqcBreakageTrapId = Schema.Literals([
  "cookie_and_header_overflow",
  "db_column_truncation",
  "tls_clienthello_middleboxes",
  "tls_cert_chain_bloat",
  "udp_quic_dnssec_mtu",
  "fixed_length_wire_structs"
])
export type PqcBreakageTrapId = typeof PqcBreakageTrapId.Type

export const PqcBreakageTrap = Schema.Struct({
  id: PqcBreakageTrapId,
  number: Schema.Number,
  title: Schema.String,
  symptom: Schema.String,
  remediation: Schema.String
})
export type PqcBreakageTrap = typeof PqcBreakageTrap.Type

export const PQC_ALGORITHM_SIZES: ReadonlyArray<PqcAlgorithmSizeRow> = [
  {
    algorithm: "X25519 (classical)",
    standard: "RFC 7748",
    role: "kem",
    publicKeyBytes: 32,
    secretKeyBytes: 32,
    secretSeedBytes: 32,
    ciphertextOrSignatureBytes: 32,
    notes: "Classical ECDH baseline (~128-bit classical); vulnerable to Shor's / algebraic discrete-log breakthroughs."
  },
  {
    algorithm: "ML-KEM-768",
    standard: "NIST FIPS 203",
    role: "kem",
    publicKeyBytes: 1184,
    secretKeyBytes: 2400,
    secretSeedBytes: 64,
    ciphertextOrSignatureBytes: 1088,
    notes: "Recommended NIST Level 3 KEM default for general encryption and key establishment."
  },
  {
    algorithm: "ML-KEM-1024",
    standard: "NIST FIPS 203",
    role: "kem",
    publicKeyBytes: 1568,
    secretKeyBytes: 3168,
    secretSeedBytes: 64,
    ciphertextOrSignatureBytes: 1568,
    notes: "NIST Level 5 high-security lattice KEM for highest-assurance confidentiality."
  },
  {
    algorithm: "X25519MLKEM768",
    standard: "TLS 1.3 Group 0x11ec",
    role: "hybrid_kem",
    publicKeyBytes: 1216,
    secretKeyBytes: 2432,
    secretSeedBytes: 96,
    ciphertextOrSignatureBytes: 1120,
    notes: "Industry-standard TLS 1.3 hybrid key share; attacker must break BOTH X25519 and ML-KEM-768."
  },
  {
    algorithm: "Ed25519 (classical)",
    standard: "RFC 8032",
    role: "signature",
    publicKeyBytes: 32,
    secretKeyBytes: 64,
    secretSeedBytes: 32,
    ciphertextOrSignatureBytes: 64,
    notes: "Compact classical signature; assumptions break if discrete-log / ECC falls."
  },
  {
    algorithm: "ML-DSA-44",
    standard: "NIST FIPS 204",
    role: "signature",
    publicKeyBytes: 1312,
    secretKeyBytes: 2560,
    secretSeedBytes: 32,
    ciphertextOrSignatureBytes: 2420,
    notes: "NIST Level 2 compact lattice signature; fits 0xc2 PQ tapscript hash+lattice hybrid leaves."
  },
  {
    algorithm: "ML-DSA-65",
    standard: "NIST FIPS 204",
    role: "signature",
    publicKeyBytes: 1952,
    secretKeyBytes: 4032,
    secretSeedBytes: 32,
    ciphertextOrSignatureBytes: 3309,
    notes: "Recommended NIST Level 3 primary signature default (~4,412 B Base64URL — overflows 4 KB cookies)."
  },
  {
    algorithm: "ML-DSA-87",
    standard: "NIST FIPS 204",
    role: "signature",
    publicKeyBytes: 2592,
    secretKeyBytes: 4896,
    secretSeedBytes: 32,
    ciphertextOrSignatureBytes: 4627,
    notes: "NIST Level 5 lattice signature for CNSA 2.0 and high-assurance signing."
  },
  {
    algorithm: "SHRINCS (stateful 0x01)",
    standard: "SHA-256 XMSS + SLH-DSA Dual-Root",
    role: "signature",
    publicKeyBytes: 32,
    secretKeyBytes: 80,
    secretSeedBytes: 48,
    ciphertextOrSignatureBytes: 659,
    notes: "Compact 16-leaf stateful WOTS+ path (spend + 15 RBF bumps) under a dual-mode 32-byte public key."
  },
  {
    algorithm: "SHRINCS (stateless 0x02)",
    standard: "SHA-256 XMSS + SLH-DSA Dual-Root",
    role: "signature",
    publicKeyBytes: 32,
    secretKeyBytes: 80,
    secretSeedBytes: 48,
    ciphertextOrSignatureBytes: 4321,
    notes: "Stateless SLH-DSA fallback under the same 32-byte public key; enforced automatically after seed restore."
  },
  {
    algorithm: "SLH-DSA-128s",
    standard: "NIST FIPS 205",
    role: "signature",
    publicKeyBytes: 32,
    secretKeyBytes: 64,
    secretSeedBytes: null,
    ciphertextOrSignatureBytes: 7856,
    notes: "Stateless hash-only backup signature (SHA-2/SHAKE); zero lattice assumptions."
  },
  {
    algorithm: "SLH-DSA-256s",
    standard: "NIST FIPS 205",
    role: "signature",
    publicKeyBytes: 64,
    secretKeyBytes: 128,
    secretSeedBytes: null,
    ciphertextOrSignatureBytes: 29792,
    notes: "NIST Level 5 hash-only trust anchor for root CAs, firmware, and long-lived release roots."
  }
]

export const PQC_BREAKAGE_TRAPS: ReadonlyArray<PqcBreakageTrap> = [
  {
    id: "cookie_and_header_overflow",
    number: 1,
    title: "4 KB Browser Cookies & 8 KB Proxy Headers",
    symptom:
      "An ML-DSA-65 signature is 3,309 bytes raw (~4,412 bytes Base64URL). Putting a PQ-signed JWT inside a browser cookie immediately exceeds the 4,096-byte cookie limit and trips default 8 KB nginx/ALB header buffers.",
    remediation:
      "Move browser cookies to compact opaque session IDs backed by server/session state (or HMAC-SHA256 internal tokens), and reserve ML-DSA signatures for body payloads or widened >=16 KB proxy header budgets."
  },
  {
    id: "db_column_truncation",
    number: 2,
    title: "Database Column & Index Size Limits",
    symptom:
      "VARCHAR(255) or fixed BYTEA check constraints built for 64-byte ECDSA/Ed25519 or 256-byte RSA keys/signatures reject 1,952-byte ML-DSA-65 public keys and 3,309–29,792-byte signatures.",
    remediation:
      "Widen public-key and signature columns (>=8 KB headroom for ML-DSA, >=64 KB for SLH-DSA) and index over SHA-256/SHA3-256 key fingerprints instead of raw key bytes."
  },
  {
    id: "tls_clienthello_middleboxes",
    number: 3,
    title: "TLS 1.3 ClientHello Fragmentation & Middleboxes",
    symptom:
      "X25519MLKEM768 adds ~1.2 KB to the TLS 1.3 ClientHello, pushing it across a single 1,500-byte Ethernet MTU packet. Legacy DPI firewalls or outdated middleboxes that expect a 1-packet ClientHello stall or drop connections.",
    remediation:
      "Probe every public and internal ingress endpoint with OpenSSL 3.5+ / tls-check.sh --strict and upgrade legacy TLS terminators or middlebox inspection firmware."
  },
  {
    id: "tls_cert_chain_bloat",
    number: 4,
    title: "TLS Certificate Chain Handshake Bloat",
    symptom:
      "A 3-certificate chain (leaf + intermediate + root) signed with ML-DSA-65 adds ~15–20 KB to TLS handshakes, hurting mobile/high-latency initial connections.",
    remediation:
      "Enable hybrid X25519MLKEM768 key exchange immediately to stop Harvest-Now-Decrypt-Later (confidentiality) before rotating public leaf/intermediate X.509 certificate chains."
  },
  {
    id: "udp_quic_dnssec_mtu",
    number: 5,
    title: "UDP / QUIC / DNSSEC Packet Budgets",
    symptom:
      "Protocols bounded by 1,232–1,400 byte unfragmented UDP payloads overflow when carrying ML-DSA or SLH-DSA signatures.",
    remediation:
      "Verify multi-packet QUIC Initial handling, EDNS0 buffer behavior, and clean TCP fallback before enabling PQ signatures over UDP protocols."
  },
  {
    id: "fixed_length_wire_structs",
    number: 6,
    title: "Hardcoded [32]u8 / [64]u8 Binary Structs",
    symptom:
      "Unversioned wire codecs, C/Rust/Go/Coax fixed arrays, and unversioned API payloads cannot rotate algorithms without breaking live clients.",
    remediation:
      "Adopt versioned, algorithm-tagged, length-delimited envelopes with a 3-stage zero-downtime rollout: Read Both -> Write Hybrid -> Enforce Policy."
  }
]

export const PQC_KNOWLEDGE_FACTS: ReadonlyArray<PqcKnowledgeFact> = [
  {
    id: "dec2-2026-advisory-calibration",
    title: "Dec 2, 2026 CISA/NSA Advisory vs. Vendor FUD Calibration",
    summary:
      "Classical RSA and ECC are NOT broken in production tonight, despite viral social-media panic — but U.S. EO 14412, Harvest-Now-Decrypt-Later (HNDL), and the Dec 2, 2026 ONCD/NSA/CISA + 8-company advisories mean the old 2030–2035 migration buffer is gone.",
    keyPoints: [
      "On Dec 2, 2026, ONCD, NSA, and CISA — alongside Amazon, Anthropic, Apple, Cloudflare, Google, Microsoft, OpenAI, and Oracle — urged organizations to accelerate NIST PQC migration as soon as possible while explicitly noting 'no immediate and widespread threat.'",
      "Cryptographer consensus (Filippo Valsorda, Thomas Ptacek): treat apocalyptic claims that all RSA/ECC is immediately pwned as vendor marketing hype, while taking the compressed migration timeline seriously.",
      "Anthropic's late-Nov 2026 asymptotic 'galactic' lattice paper does not practically weaken deployed NIST ML-KEM or ML-DSA parameters.",
      "NSA references to P-384 / P-521 reflect longstanding CNSA 1.0 / 2.0 National Security Systems policy baselines, not proof that P-256 or X25519 fell overnight.",
      "Moving deliberately now avoids both HNDL confidentiality exposure and rushed emergency outages — without paying legacy vendors millions for multi-year 'end of 2027' consulting roadmaps."
    ],
    citations: [
      {
        label: "CISA / NSA / ONCD Joint Statement (Dec 2, 2026)",
        url: "https://www.cisa.gov/news-events/news/joint-statement-recent-advances-cryptographic-and-cybersecurity-capabilities"
      },
      {
        label: "Filippo Valsorda — Cryptographer Analysis",
        url: "https://words.filippo.io/nsa-advisory/"
      },
      {
        label: "OpenAgents PQC 101 & Hardening Log",
        url: "https://github.com/OpenAgentsInc/pqc"
      }
    ],
    keywords: ["cloudflare", "matthew prince", "fud", "cisa", "nsa", "oncd", "post-ai", "eo 14412", "broken", "urgent", "news", "lattice"]
  },
  {
    id: "nist-fips-203-ml-kem",
    title: "NIST FIPS 203 — ML-KEM & Hybrid X25519MLKEM768 (Priority #1)",
    summary:
      "ML-KEM (derived from CRYSTALS-Kyber) is NIST's primary post-quantum key encapsulation standard. Pairing X25519 + ML-KEM-768 in hybrid TLS 1.3 (X25519MLKEM768) is the #1 immediate defense against Harvest-Now-Decrypt-Later.",
    keyPoints: [
      "Encrypted network traffic captured today can be stored and decrypted years later once classical ECDH/RSA falls (Harvest-Now-Decrypt-Later).",
      "ML-KEM-768 (NIST Level 3) uses a 1,184-byte public key, 1,088-byte ciphertext, and 64-byte compact private seed to agree on a 32-byte shared secret.",
      "In hybrid mode (X25519MLKEM768, TLS 1.3 group 0x11ec), session keys derive from both X25519 and ML-KEM-768 via HKDF/SHA-3, so an attacker must break both algorithms.",
      "OpenAgents verified 15/15 of its own production web, auth, API, voice, and Convex domains negotiating X25519MLKEM768 in Day 1 of OpenAgentsInc/pqc#2."
    ],
    citations: [
      { label: "NIST FIPS 203 (ML-KEM)", url: "https://csrc.nist.gov/pubs/fips/203/final" },
      { label: "OpenAgents tls-check.sh & Go Hybrid KEM", url: "https://github.com/OpenAgentsInc/pqc" }
    ],
    keywords: ["fips 203", "ml-kem", "kyber", "x25519mlkem768", "tls", "hndl", "harvest", "kem", "encryption", "vpn"]
  },
  {
    id: "nist-fips-204-ml-dsa",
    title: "NIST FIPS 204 — ML-DSA Primary Digital Signatures & 3-Stage Rollout",
    summary:
      "ML-DSA (derived from CRYSTALS-Dilithium) is NIST's primary general-purpose post-quantum signature standard for authentication, APIs, certificates, and software release signing.",
    keyPoints: [
      "ML-DSA-65 (NIST Level 3 default) has a 1,952-byte public key, 32-byte compact private seed (4,032-byte expanded sk), and 3,309-byte signature.",
      "Because signatures cannot be harvested passively to forge transactions before a quantum/algebraic break exists, Confidentiality (ML-KEM) comes first and Signatures (ML-DSA) roll out second after schema/header sizing checks.",
      "Use dual/hybrid signatures (Ed25519 + ML-DSA-65 or P-256 + ML-DSA-65) in a 3-stage rollout: (1) Verifiers Read Both -> (2) Signers Write Hybrid -> (3) Verifiers Enforce Hybrid."
    ],
    citations: [
      { label: "NIST FIPS 204 (ML-DSA)", url: "https://csrc.nist.gov/pubs/fips/204/final" },
      { label: "OpenAgents Crypto-Agility Envelope Spec", url: "https://github.com/OpenAgentsInc/pqc/blob/main/agility/envelope-format.md" }
    ],
    keywords: ["fips 204", "ml-dsa", "dilithium", "signature", "jwt", "auth", "ed25519", "ecdsa", "code signing", "release"]
  },
  {
    id: "nist-fips-205-slh-dsa",
    title: "NIST FIPS 205 — SLH-DSA Stateless Hash-Based Root & Firmware Signatures",
    summary:
      "SLH-DSA (derived from SPHINCS+) relies solely on SHA-2 or SHAKE cryptographic hash functions with zero lattice math, making it the ideal backup signature standard for root CAs, firmware, and long-lived trust anchors.",
    keyPoints: [
      "Public keys are tiny (32–64 bytes), while signatures are larger (7,856 bytes for SLH-DSA-128s up to 29,792 bytes for SLH-DSA-256s).",
      "If any future mathematical advance ever weakens structured lattices (ML-KEM / ML-DSA), SLH-DSA remains secure as long as SHA-256 / SHAKE256 holds.",
      "Best paired with ML-DSA: use SLH-DSA for infrequent, long-lived root key / release-anchor signing and ML-DSA-65 for high-throughput daily operations."
    ],
    citations: [
      { label: "NIST FIPS 205 (SLH-DSA)", url: "https://csrc.nist.gov/pubs/fips/205/final" }
    ],
    keywords: ["fips 205", "slh-dsa", "sphincs", "root", "ca", "firmware", "hash-based", "backup", "falcon", "fn-dsa", "fips 206"]
  },
  {
    id: "symmetric-and-hashes-safe",
    title: "What Is Already Quantum-Safe (AES-256, ChaCha20, SHA-256, SHA-3)",
    summary:
      "256-bit symmetric encryption, AEADs, cryptographic hashes, and memory-hard password KDFs are NOT broken by Shor's algorithm and do not need emergency replacement.",
    keyPoints: [
      "AES-256-GCM, ChaCha20-Poly1305, XChaCha20-Poly1305, SHA-256, SHA-512, SHA3-256/512, HMAC, HKDF, Argon2id, and scrypt remain quantum-safe.",
      "Shor's algorithm targets algebraic group structure (integer factoring in RSA and discrete logarithms in DH/ECC) — it does not break symmetric ciphers or hashes.",
      "Grover's algorithm offers at most a quadratic speedup in theory, which 256-bit keys and 256-bit+ digests already absorb with wide margin."
    ],
    citations: [
      { label: "OpenAgents PQC 101 Guide", url: "https://github.com/OpenAgentsInc/pqc/blob/main/101/README.md" }
    ],
    keywords: ["aes", "aes-256", "chacha20", "xchacha20", "sha-256", "sha3", "bcrypt", "argon2", "scrypt", "at-rest", "symmetric", "grover", "shor"]
  },
  {
    id: "six-production-breakage-traps",
    title: "The 6 Real-World Production Breakage Traps in PQC Upgrades",
    summary:
      "Most PQC outages come not from the math, but from hidden application assumptions that keys and signatures are 32–256 bytes.",
    keyPoints: PQC_BREAKAGE_TRAPS.map((t) => `${t.number}. ${t.title}: ${t.symptom} Fix: ${t.remediation}`),
    citations: [
      { label: "PQC Byte-Size & Breakage Cheatsheet", url: "https://github.com/OpenAgentsInc/pqc/blob/main/101/CHEATSHEET.md" }
    ],
    keywords: ["cookie", "4kb", "jwt", "varchar", "database", "mtu", "middlebox", "clienthello", "quic", "udp", "dnssec", "break", "size", "bytes"]
  },
  {
    id: "vetted-production-libraries",
    title: "Compliance Rule: Vetted FIPS/Mainstream Libraries in Customer Production",
    summary:
      "For customer production stacks, OpenAgents always deploys battle-tested mainstream and FIPS 140-3-track libraries — never unvalidated custom cryptography.",
    keyPoints: [
      "Under EO 14412, FedRAMP, FIPS 140-3, PCI-DSS, SOC 2, HIPAA, and CNSA 2.0, production workloads should use OpenSSL 3.5+/4.x, AWS-LC / aws-lc-rs, BoringSSL, Go 1.24+ crypto/mlkem, Cloudflare CIRCL, JDK 24+, or Apple Network.framework.",
      "OpenAgents' open-source OpenAgentsInc/pqc repo and ACVP-verified, zero-surviving-mutant Coax reference oracle prove deep byte-level cryptographic verification and differential testing — while customer PRs target their own native Go, Rust, TypeScript, Java, Python, and cloud ingress stacks."
    ],
    citations: [
      { label: "OpenAgents PQC Security & Library Policy", url: "https://github.com/OpenAgentsInc/pqc/blob/main/SECURITY.md" },
      { label: "OpenAgents Live NIST PQC Migration (Issue #2)", url: "https://github.com/OpenAgentsInc/pqc/issues/2" }
    ],
    keywords: ["openssl", "boringssl", "aws-lc", "fips 140", "fedramp", "soc 2", "pci", "hipaa", "cnsa", "compliance", "library", "coax"]
  },
  {
    id: "bitcoin-nostr-protocol-nuance",
    title: "Bitcoin, Nostr & secp256k1 Protocol Exposure Nuance",
    summary:
      "In Bitcoin, SHA-256 mining and HASH160 are quantum-safe, while secp256k1 spending keys split into Tier 1 (pubkey already on-chain) and Tier 2 (hash-wrapped until spend).",
    keyPoints: [
      "Proof-of-Work (SHA-256d), Merkle trees, and unspent HASH160 commitments remain safe against algebraic ECC attacks.",
      "Tier 1 (exposed at rest if secp256k1 breaks): early P2PK coinbases (~1.7–2M BTC), Taproot P2TR (bc1p... puts a 32-byte tweaked pubkey directly on-chain), and any reused address spent from at least once.",
      "Tier 2 (protected at rest, exposed only in mempool during spend): fresh single-use P2WPKH (bc1q...) / P2WSH / P2PKH outputs (HASH_PROTECTED_LEGACY).",
      "Tier 3 (PQ_NATIVE): BIP-360 Pay-to-Merkle-Root (P2MR, SegWit v2, bc1z...) removes Taproot's secp256k1 internal key and key-path spend completely.",
      "Actionable hardening today for crypto/custody stacks: eliminate address reuse, refuse classical secp256k1 NIP-44 seed-backup slots (WB_PQ_FORBIDDEN_NOSTR), wrap off-chain custody/MPC/API/Nostr NIP-17/NIP-59/BIP-324 transport channels in outer hybrid X25519 + ML-KEM-768 + XChaCha20-Poly1305 envelopes, and explicitly document protocol-pinned L1 secp256k1 boundaries in your CycloneDX CBOM."
    ],
    citations: [
      { label: "OpenAgents NIST PQC Migration Tracking", url: "https://github.com/OpenAgentsInc/pqc/issues/2" }
    ],
    keywords: ["bitcoin", "btc", "taproot", "bc1p", "bc1q", "secp256k1", "utxo", "nostr", "nip-44", "lightning", "wallet", "custody", "crypto"]
  },
  {
    id: "bip360-p2mr-and-shrincs",
    title: "BIP-360 Pay-to-Merkle-Root (bc1z), Dual-Mode SHRINCS & Dec 2026 Bitcoin PQ Roadmap",
    summary:
      "BIP-360 P2MR (SegWit v2, bc1z) eliminates Taproot's exposed secp256k1 key path, while dual-mode SHRINCS unifies compact 659-byte stateful XMSS spends and 4,321-byte stateless SLH-DSA recovery under one 32-byte SHA-256 public key.",
    keyPoints: [
      "BIP-360 Pay-to-Merkle-Root (OP_2 <32-byte merkle_root>, Bech32m bc1z...) drops Taproot's 32-byte internal secp256k1 key so no elliptic-curve point ever appears on-chain and control blocks shrink to 1 + 32*m bytes.",
      "Post-quantum tapscript leaf version 0xc2 adds OP_CHECKSIGPQ (0xbb), OP_CHECKSIGPQVERIFY (0xbc), and OP_CHECKSIGPQADD (0xbd) over streaming BIP-342 TapSighash with domain-tagged SHRINCS (0x01, 33 B), SLH-DSA-SHA2-128s (0x02, 33 B), and ML-DSA-44 (0x03, 1,313 B) keys.",
      "Dual-mode SHRINCS binds a 16-leaf stateful XMSS tree (659 B witness, 1,241 WU, ~5.37 TPS at scale=4, 45.7 us CPU / 11.8 us GPU batch verify) and a stateless SLH-DSA hypertree (4,321 B witness) into one 32-byte public key — tainting stateful leaves automatically on stateless BIP-39 seed restore so one-time WOTS+ chains never repeat.",
      "Post-quantum HD derivation (m/360'/coin'/account'/branch'/index') is 100% hardened (unhardened xpub homomorphisms do not exist for hash/lattice keys), watch-only wallets export indexed bc1z keycards, and two-phase commit-reveal ('BIP360.migration.v1') prevents mempool key-recovery fee-sniping when sweeping legacy UTXOs."
    ],
    citations: [
      { label: "BIP-360: Pay to Merkle Root (P2MR)", url: "https://bips.dev/360/" },
      { label: "NIST FIPS 205 (SLH-DSA)", url: "https://csrc.nist.gov/pubs/fips/205/final" },
      { label: "OpenAgents Post-Quantum Bitcoin Specification (Dec 2026)", url: "https://github.com/OpenAgentsInc/openagents" }
    ],
    keywords: ["bip-360", "bip360", "p2mr", "bc1z", "shrincs", "xmss", "wots", "op_checksigpq", "tapscript", "m/360", "xpub", "commit-reveal", "bitcoin core"]
  }
]

export function lookupPqcKnowledge(query: string): ReadonlyArray<PqcKnowledgeFact> {
  const q = query.trim().toLowerCase()
  if (!q) return PQC_KNOWLEDGE_FACTS.slice(0, 4)
  const tokens = q.split(/[^a-z0-9_.-]+/).filter((t) => t.length >= 2)
  const scored = PQC_KNOWLEDGE_FACTS.map((fact) => {
    let score = 0
    if (fact.id.includes(q)) score += 12
    if (fact.title.toLowerCase().includes(q)) score += 8
    if (fact.summary.toLowerCase().includes(q)) score += 5
    for (const kw of fact.keywords) {
      if (q.includes(kw)) score += 6
      for (const tok of tokens) {
        if (kw.includes(tok)) score += 3
      }
    }
    for (const tok of tokens) {
      if (fact.title.toLowerCase().includes(tok)) score += 2
      if (fact.summary.toLowerCase().includes(tok)) score += 1
      if (fact.keyPoints.some((pt) => pt.toLowerCase().includes(tok))) score += 1
    }
    return { fact, score }
  })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)

  return scored.length > 0 ? scored.slice(0, 4).map((s) => s.fact) : PQC_KNOWLEDGE_FACTS.slice(0, 3)
}
