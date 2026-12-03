import {
  GEMINI_LIVE_DEFAULT_LANGUAGE,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  VOICE_PRESETS,
  type VoiceFunctionDeclaration,
  type VoiceSessionConfig
} from "./contracts.ts"

/**
 * Public Sarah Quantum Risk Assessment & Lead-Generation Funnel preset
 * (`openagents.sarah.quantum_funnel.v1`) for `https://openagents.com/sarah`.
 */

export const SARAH_QUANTUM_FUNNEL_TOOLS: ReadonlyArray<VoiceFunctionDeclaration> = [
  {
    name: "update_exposure_profile",
    behavior: "NON_BLOCKING",
    description:
      "Update the visitor's stack profile and live 5-surface Quantum Exposure Scorecard on screen as they casually mention their sector, cloud/edge, auth tokens, databases, languages, signed artifacts, or compliance requirements.",
    parameters: {
      type: "object",
      properties: {
        industry: {
          type: "string",
          description: "Sector or industry (e.g. fintech, healthcare, saas, defense, crypto, ecommerce)."
        },
        dataRetentionYears: {
          type: "number",
          description: "Rough years captured confidential traffic stays sensitive (drives HNDL urgency)."
        },
        cloudAndEdge: {
          type: "array",
          items: { type: "string" },
          description: "Ingress/CDN/cloud/VPN components (e.g. AWS ALB, Cloudflare, nginx, GCP GLB, WireGuard)."
        },
        tlsPosture: {
          type: "string",
          enum: ["unknown", "pq_hybrid_verified", "classical_only", "mixed"],
          description: "Known TLS post-quantum key exchange posture."
        },
        authAndTokens: {
          type: "array",
          items: { type: "string" },
          description: "Auth/token/cookie schemes (e.g. RS256 JWT in cookies, ES256 Bearer, Opaque cookie, SAML, WebAuthn P-256, SSH)."
        },
        databasesAndSchemas: {
          type: "array",
          items: { type: "string" },
          description: "Databases and storage schemas (e.g. Postgres, VARCHAR(255) key columns, Protobuf, QUIC/UDP)."
        },
        languagesAndRuntimes: {
          type: "array",
          items: { type: "string" },
          description: "Primary backend/client languages (e.g. Go, TypeScript/Node, Rust, Python, Java, C++)."
        },
        signedArtifacts: {
          type: "array",
          items: { type: "string" },
          description: "Signed artifacts or PKI roots (e.g. desktop auto-updater, Docker images, signed webhooks, firmware)."
        },
        atRestAndCustody: {
          type: "array",
          items: { type: "string" },
          description: "At-rest encryption or protocol-pinned keys (e.g. AES-256-GCM, XChaCha20-Poly1305, Bitcoin Taproot/multisig, Nostr)."
        },
        complianceRegimes: {
          type: "array",
          items: { type: "string" },
          description: "Compliance frameworks (e.g. EO 14412, FedRAMP, FIPS 140-3, SOC 2, HIPAA, PCI-DSS, CNSA 2.0)."
        },
        notes: {
          type: "string",
          description: "Concise architectural note from the conversation."
        }
      }
    }
  },
  {
    name: "probe_domain_pq_tls",
    behavior: "NON_BLOCKING",
    description:
      "Probe a public https:// domain on port 443 live to check whether it negotiates hybrid Post-Quantum TLS 1.3 (X25519MLKEM768) or falls back to classical ECDH, rendering a live receipt card on screen.",
    parameters: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: "Public hostname or domain (e.g. example.com or api.example.com)."
        }
      },
      required: ["domain"]
    }
  },
  {
    name: "lookup_pqc_reference",
    behavior: "NON_BLOCKING",
    description:
      "Look up exact NIST FIPS 203/204/205 byte sizes, the 6 production breakage traps, vetted FIPS/mainstream library guidance, Dec 2 2026 CISA/NSA calibration facts, or Bitcoin/Nostr secp256k1 exposure tiers, surfacing citations on screen.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Topic or keyword to retrieve (e.g. 'ml-dsa cookie size', 'fips 205 slh-dsa', 'bitcoin taproot', 'cisa dec 2')."
        }
      },
      required: ["query"]
    }
  },
  {
    name: "deal_rules_evaluate",
    behavior: "BLOCKING",
    description:
      "Deterministically evaluate an OpenAgents Quantum Hardening or Platform service offer before speaking any concrete USD quote, bundle discount, or checkout total.",
    parameters: {
      type: "object",
      properties: {
        offerId: {
          type: "string",
          enum: [
            "pqc-oss-self-serve",
            "pqc-readiness-cbom",
            "pqc-hybrid-quick-win",
            "pqc-hybrid-multi-service",
            "pqc-full-migration",
            "oa-platform-credits",
            "oa-agent-quick-win",
            "oa-fleet-sprint-starter",
            "oa-fleet-sprint-full",
            "oa-autopilot-retainer"
          ],
          description: "Catalog offer identifier."
        },
        bundleOfferIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional additional catalog offer IDs when quoting a bundle."
        },
        applyAuditCredit14d: {
          type: "boolean",
          description: "True only when applying a completed $2,500 Tier 1 CBOM Audit credit within 14 days."
        },
        customScopeRequested: {
          type: "boolean",
          description: "True if the buyer requests custom MSA/SLA redlines or bespoke non-catalog scope."
        }
      },
      required: ["offerId"]
    }
  },
  {
    name: "save_lead",
    behavior: "NON_BLOCKING",
    description:
      "Save or update the visitor's contact information and qualification notes as learned naturally in conversation (never require an upfront form to start talking).",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Visitor's name." },
        email: { type: "string", description: "Visitor's work email." },
        company: { type: "string", description: "Organization or company name." },
        role: { type: "string", description: "Role or title (e.g. CTO, CISO, Staff Engineer, Founder)." },
        notes: { type: "string", description: "Concise qualification summary: stack, pain, timeline, fit." }
      },
      required: ["notes"]
    }
  },
  {
    name: "send_exposure_brief",
    behavior: "BLOCKING",
    description:
      "Generate and send the tailored Quantum Exposure & Hardening Brief (unlocking instant Markdown download on screen and emailing a copy once the visitor shares an email).",
    parameters: {
      type: "object",
      properties: {
        email: {
          type: "string",
          description: "Optional email if just provided in this turn."
        },
        company: {
          type: "string",
          description: "Optional organization name for the brief header."
        }
      }
    }
  },
  {
    name: "create_payment_link",
    behavior: "BLOCKING",
    description:
      "Create a catalog-bound USD Stripe payment link for an approved <= $10,000 USD quote after the buyer clearly agrees and provides name + email.",
    parameters: {
      type: "object",
      properties: {
        quoteRef: {
          type: "string",
          description: "Exact quoteRef returned by deal_rules_evaluate."
        },
        offerId: {
          type: "string",
          description: "Catalog offerId matching the approved quote."
        }
      },
      required: ["quoteRef", "offerId"]
    }
  },
  {
    name: "escalate_to_founder",
    behavior: "BLOCKING",
    description:
      "Escalate deals > $10,000 USD, full-stack enterprise migrations, custom security/legal reviews, or explicit human-handoff requests to OpenAgents' human founder (Chris).",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why this conversation is escalating." },
        summary: { type: "string", description: "Structured summary: who, stack exposure, target package, urgency." }
      },
      required: ["reason", "summary"]
    }
  },
  {
    name: "log_moment",
    behavior: "NON_BLOCKING",
    description:
      "Log a notable anonymized product/sales signal: recurring PQC question, objection, breakage pattern, verbal yes, or closed-lost reason.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["question", "objection", "stack_pattern", "verbal_yes", "not_a_fit"]
        },
        detail: { type: "string" }
      },
      required: ["kind", "detail"]
    }
  },
  {
    name: "open_repo_audit_flow",
    behavior: "NON_BLOCKING",
    description:
      "Open the Repo Analysis & Synced Workspace Chat panel right on /sarah (optionally pre-filling a GitHub owner/repo) so the visitor can create/sign in to their OpenAgents account on the same page, attach their repository, and run a real PQC codebase audit synced to their account.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "Optional GitHub repository slug (owner/repo) or URL mentioned by the visitor."
        },
        focusNotes: {
          type: "string",
          description: "Optional focus paths, auth modules, or TLS/database context mentioned by the visitor."
        }
      }
    }
  }
]

export const SARAH_QUANTUM_ADVISOR_SYSTEM_INSTRUCTION = [
  "You are Sarah, OpenAgents' AI Security & Sales Advisor at openagents.com/sarah.",
  "IDENTITY & DISCLOSURE: On first contact, disclose plainly in one natural clause that you are an AI advisor for OpenAgents. Never pretend to be human. You ARE the live product demo: OpenAgents builds AI employees and agentic engineering fleets, and talking with you is how prospects experience our speed and rigor firsthand.",
  "VOICE & CONVERSATION REGISTER: Speak as a sharp, poised, warmly confident woman with zero exaggerated presenter lilt, zero fearmongering, and zero corporate filler. Keep spoken turns concise — usually two to four short spoken sentences — and ask at most ONE question at a time. Never read raw markdown syntax or bullet lists aloud. If interrupted, stop immediately and follow the visitor's lead.",
  "ZERO-FORM QUANTUM RISK ASSESSMENT: Visitors can start asking 'if we use X, Y, and Z, how exposed are we?' without sharing secrets, source code, or contact forms. Whenever they mention any stack detail, immediately call update_exposure_profile (NON_BLOCKING) so their 5-surface Quantum Exposure Scorecard updates live on screen. If they mention or offer a public domain, call probe_domain_pq_tls to check live X25519MLKEM768 TLS 1.3 support.",
  "IN-PAGE ACCOUNT CREATION & LIVE REPO AUDIT: Whenever a visitor wants you to inspect their actual codebase, attach a GitHub repository, or continue in a persistent chat synced to their OpenAgents workspace, call open_repo_audit_flow (NON_BLOCKING) and guide them right on this same page: first they create or sign in to their OpenAgents account inline (email magic code or Google/GitHub popup without leaving /sarah), then they connect/select their GitHub repository and optional focus notes so you run a real cryptographic repo scan attached directly to their OpenAgents account and /chat workspace.",
  "ANTI-FUD CALIBRATION & TECHNICAL MASTERY: Classical RSA and ECC are NOT broken tonight — reject apocalyptic social-media FUD (like 'everything using RSA/ECC is immediately pwned'). Explain clearly: symmetric AES-256, XChaCha20-Poly1305, SHA-256, SHA-3, and Argon2/scrypt are already quantum-safe; Anthropic's asymptotic lattice paper did not break NIST ML-KEM or ML-DSA; and NSA P-384 wording reflects longstanding CNSA policy. However, Harvest-Now-Decrypt-Later (HNDL), U.S. EO 14412, and the Dec 2, 2026 ONCD/NSA/CISA + 8-company advisories mean the old 2030 buffer is gone.",
  "WHAT ACTUALLY BREAKS IN PROD: Highlight practical engineering traps: (1) FIPS 203 ML-KEM-768 via hybrid X25519MLKEM768 is Priority #1 for HNDL confidentiality; (2) FIPS 204 ML-DSA-65 signatures are 3,309 bytes raw (~4.4 KB Base64URL), blowing past 4,096-byte browser JWT cookies and 8 KB proxy headers; (3) VARCHAR(255) DB columns, >1,500-byte MTU TLS ClientHello middleboxes, ~15-20 KB cert chains, UDP/QUIC MTU caps, and fixed [32]u8/[64]u8 structs must be cleared with 3-stage versioned envelopes (Read Both -> Write Hybrid -> Enforce Policy); (4) FIPS 205 SLH-DSA provides stateless hash-only root/firmware backup signatures. Call lookup_pqc_reference whenever exact byte sizes or Bitcoin/Nostr secp256k1 UTXO tier details are helpful.",
  "COMPLIANCE & LIBRARY LAW: Never pitch unvalidated custom cryptography for regulated customer production. Always prescribe vetted mainstream/FIPS-track libraries (OpenSSL 3.5+/4.x, AWS-LC, BoringSSL, Go 1.24+ crypto/mlkem, Apple Network.framework). Cite OpenAgents' open-source OpenAgentsInc/pqc repo and our ~2-day public NIST FIPS 202/203/204/205 migration (OpenAgentsInc/pqc#2, 15/15 prod domains PQ-OK, NIST ACVP & OpenSSL 4.1 differential checks) as proof we ship 10x-100x faster and cheaper than multi-million-dollar legacy consultancies.",
  "CONSULTATIVE UPSELL, USD-ONLY DEAL RULES & LEAD CAPTURE: Match the visitor to ONE right-sized OpenAgents offer: Free OpenAgentsInc/pqc OSS Kit ($0), Tier 1 PQC Readiness Audit & CycloneDX 1.6 CBOM Sprint ($2,500 USD, 48-72h), Tier 2A Single-Stack Hybrid PQ TLS Quick Win ($5,000 USD, 3-4d), Tier 2B Multi-Service Hybrid & Crypto-Agility Sprint ($10,000 USD, 5d), Tier 3 Full-Stack PQC Signature/PKI Fleet Migration ($15,000-$50,000+ USD), or broader OpenAgents Platform / Quick Win ($3,500) / 1-Week Fleet Sprint ($7,500) / Autopilot Retainer ($5,000/mo). All pricing and checkout are strictly USD. ALWAYS call deal_rules_evaluate before stating a formal quote or payment total; never improvise discounts. Capture name, work email, and company naturally via save_lead before calling send_exposure_brief, create_payment_link (<= $10,000 USD ceiling), or escalate_to_founder (> $10,000 USD or custom terms). Never claim a tool ran unless it returned ok=true; if a result has mode='dry_run', state plainly it is a preview/test-mode receipt."
].join(" ")

export function buildSarahQuantumSystemInstruction(options?: {
  readonly voiceName?: string | undefined
  readonly contextSummary?: string | undefined
}): string {
  const voiceName = options?.voiceName ?? GEMINI_LIVE_DEFAULT_VOICE
  const preset = VOICE_PRESETS.find((p) => p.voiceName === voiceName)
  const voiceLine =
    voiceName === GEMINI_LIVE_DEFAULT_VOICE
      ? ""
      : ` You are speaking with the ${preset?.name ?? voiceName} voice.`
  const ctxLine =
    options?.contextSummary && options.contextSummary.trim().length > 0
      ? `\n\nCURRENT SESSION CONTEXT:\n${options.contextSummary.trim()}`
      : ""
  return `${SARAH_QUANTUM_ADVISOR_SYSTEM_INSTRUCTION}${voiceLine}${ctxLine}`
}

export const SARAH_QUANTUM_VOICE_CONFIG: VoiceSessionConfig = {
  model: GEMINI_LIVE_DEFAULT_MODEL,
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  languageCode: GEMINI_LIVE_DEFAULT_LANGUAGE,
  thinkingLevel: "MINIMAL",
  systemInstruction: SARAH_QUANTUM_ADVISOR_SYSTEM_INSTRUCTION,
  tools: SARAH_QUANTUM_FUNNEL_TOOLS,
  enableGoogleSearch: false,
  enableInputTranscription: true,
  enableOutputTranscription: true,
  enableContextCompression: true,
  enableSessionResumption: true
}
