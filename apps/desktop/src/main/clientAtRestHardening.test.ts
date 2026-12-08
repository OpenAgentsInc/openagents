// Firm reason: 6 (Vitest suite verifying Desktop at-rest credential hardening: fail-closed secret storage, legacy migration & .vault.key shredding, SQLite 0700/0600 permissions, and VM secret masker symlink & .git/config defenses).
import { createCipheriv, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { createLocalProjectsStore } from "./localProjectsStore.ts"
import { createLocalTranscriptsStore } from "./localTranscriptsStore.ts"
import { DesktopMcpAndReviewStore, type McpSecretCipher } from "./mcp/desktopMcpStore.ts"
import { createDesktopStore, type DesktopSecretCipher } from "./storage.ts"
import {
  createMaskedVirtioFsMountView,
  isMaskedWorkspaceSecretPath
} from "./vm/secretMasker.ts"

const cleanupDirs: Array<string> = []
const originalAllowPlaintext = process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"]

afterEach(() => {
  if (originalAllowPlaintext === undefined) {
    delete process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"]
  } else {
    process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"] = originalAllowPlaintext
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

function makeMockCipher(available: boolean): DesktopSecretCipher & McpSecretCipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => Buffer.from(`sealed::${plainText}`, "utf8"),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString("utf8")
      if (!text.startsWith("sealed::")) throw new Error("invalid ciphertext")
      return text.slice("sealed::".length)
    }
  }
}

describe("Desktop At-Rest Credential Hardening (Track C)", () => {
  it("storage.ts fails closed when safeStorage is unavailable, supports explicit test override, and auto-migrates legacy plain rows", () => {
    delete process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"]
    const root = makeTempDir("oa-storage-hardening-")
    const dbDir = path.join(root, "config")
    const dbPath = path.join(dbDir, "desktop.db")
    const store = createDesktopStore(dbPath)
    const unavailableCipher = makeMockCipher(false)
    const workingCipher = makeMockCipher(true)

    try {
      // Directory and SQLite files must be 0700 / 0600 on POSIX
      if (process.platform !== "win32") {
        expect(fs.statSync(dbDir).mode & 0o777).toBe(0o700)
        expect(fs.statSync(dbPath).mode & 0o777).toBe(0o600)
        for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
          if (fs.existsSync(sidecar)) {
            expect(fs.statSync(sidecar).mode & 0o777).toBe(0o600)
          }
        }
      }

      // Fail-closed refusal when cipher is missing or unavailable
      expect(() => store.setSecret("api.key", "sk-live-secret")).toThrow(
        /Desktop secret encryption unavailable: OS keyring\/safeStorage is not available/
      )
      expect(() => store.setSecret("api.key", "sk-live-secret", unavailableCipher)).toThrow(
        /Desktop secret encryption unavailable: OS keyring\/safeStorage is not available/
      )
      expect(store.hasSecret("api.key")).toBe(false)

      // Explicit dev/test override allows legacy plain write
      process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"] = "1"
      store.setSecret("legacy.key", "legacy-plaintext-token", unavailableCipher)
      delete process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"]

      // Verify raw row is mode: "plain" before migration
      const rawDbBefore = new DatabaseSync(dbPath, { readOnly: true })
      const beforeRow = rawDbBefore
        .prepare("SELECT value FROM kv WHERE key = 'secret.legacy.key'")
        .get() as { value: string }
      rawDbBefore.close()
      expect(JSON.parse(beforeRow.value).mode).toBe("plain")

      // Reading with working safeStorage returns the value AND transparently migrates the row to "encrypted"
      expect(store.getSecret("legacy.key", workingCipher)).toBe("legacy-plaintext-token")

      const rawDbAfter = new DatabaseSync(dbPath, { readOnly: true })
      const afterRow = rawDbAfter
        .prepare("SELECT value FROM kv WHERE key = 'secret.legacy.key'")
        .get() as { value: string }
      rawDbAfter.close()
      const parsedAfter = JSON.parse(afterRow.value) as { mode: string; payload: string }
      expect(parsedAfter.mode).toBe("encrypted")
      expect(Buffer.from(parsedAfter.payload, "base64").toString("utf8")).toBe(
        "sealed::legacy-plaintext-token"
      )
      expect(store.getSecret("legacy.key", workingCipher)).toBe("legacy-plaintext-token")
    } finally {
      store.close()
    }
  })

  it("enforces 0700 parent directories and 0600 file modes on localProjectsStore and localTranscriptsStore", () => {
    const root = makeTempDir("oa-local-stores-perms-")
    const projDir = path.join(root, "projects")
    const projDb = path.join(projDir, "projects.sqlite")
    const txDir = path.join(root, "transcripts")
    const txDb = path.join(txDir, "transcripts.sqlite")

    const projStore = createLocalProjectsStore(projDb)
    const txStore = createLocalTranscriptsStore(txDb)
    try {
      projStore.createProject({ name: "Hardened Project" })
      txStore.saveTranscript({
        source: "dictation",
        modelTier: "cohere-transcribe-2-nano",
        text: "Private audio transcript"
      })
      if (process.platform !== "win32") {
        expect(fs.statSync(projDir).mode & 0o777).toBe(0o700)
        expect(fs.statSync(projDb).mode & 0o777).toBe(0o600)
        for (const sidecar of [`${projDb}-wal`, `${projDb}-shm`]) {
          if (fs.existsSync(sidecar)) {
            expect(fs.statSync(sidecar).mode & 0o777).toBe(0o600)
          }
        }
        expect(fs.statSync(txDir).mode & 0o777).toBe(0o700)
        expect(fs.statSync(txDb).mode & 0o777).toBe(0o600)
        for (const sidecar of [`${txDb}-wal`, `${txDb}-shm`]) {
          if (fs.existsSync(sidecar)) {
            expect(fs.statSync(sidecar).mode & 0o777).toBe(0o600)
          }
        }
      }
    } finally {
      projStore.close()
      txStore.close()
    }
  })

  it("desktopMcpStore fails closed without safeStorage, never writes .vault.key, and migrates + shreds legacy .vault.key when safeStorage is available", async () => {
    delete process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"]
    const root = makeTempDir("oa-mcp-vault-hardening-")
    const dbDir = path.join(root, "desktop")
    const dbPath = path.join(dbDir, "mcp-and-reviews.sqlite")
    const keyPath = `${dbPath}.vault.key`
    const unavailableCipher = makeMockCipher(false)
    const workingCipher = makeMockCipher(true)

    const store = await DesktopMcpAndReviewStore.create({ dbPath, cipher: unavailableCipher })
    try {
      // Fail closed on secret writes when safeStorage is unavailable, and never create .vault.key
      expect(() =>
        store.setServerSecret({
          serverId: "mcp_1",
          kind: "token",
          key: "access_token",
          value: "ghp_supersecret123"
        })
      ).toThrow(/Desktop MCP secret encryption unavailable/)
      expect(fs.existsSync(keyPath)).toBe(false)

      // Seed a legacy AES-256-GCM encrypted row + on-disk .vault.key sidecar (simulating pre-hardening state)
      const legacyKey = randomBytes(32)
      fs.writeFileSync(keyPath, legacyKey, { mode: 0o600 })
      const iv = randomBytes(12)
      const aes = createCipheriv("aes-256-gcm", legacyKey, iv)
      const ciphertext = Buffer.concat([aes.update("legacy_mcp_secret_val", "utf8"), aes.final()])
      const authTag = aes.getAuthTag()

      const seedDb = new DatabaseSync(dbPath)
      seedDb
        .prepare(
          `INSERT INTO mcp_server_secrets (
            server_id, secret_kind, secret_key, enc_mode, ciphertext_b64, iv_b64, auth_tag_b64, updated_at_ms
          ) VALUES (?, ?, ?, 'aes_256_gcm', ?, ?, ?, ?)`
        )
        .run(
          "mcp_legacy",
          "header",
          "Authorization",
          ciphertext.toString("base64"),
          iv.toString("base64"),
          authTag.toString("base64"),
          Date.now()
        )
      seedDb.close()
    } finally {
      store.close()
    }

    // Reopen with working safeStorage: must transparently re-encrypt row and wipe + unlink .vault.key
    const migratedStore = await DesktopMcpAndReviewStore.create({ dbPath, cipher: workingCipher })
    try {
      expect(fs.existsSync(keyPath)).toBe(false)
      expect(
        migratedStore.getServerSecret({
          serverId: "mcp_legacy",
          kind: "header",
          key: "Authorization"
        })
      ).toBe("legacy_mcp_secret_val")

      const verifyDb = new DatabaseSync(dbPath, { readOnly: true })
      const row = verifyDb
        .prepare(
          `SELECT enc_mode, iv_b64, auth_tag_b64 FROM mcp_server_secrets WHERE server_id = 'mcp_legacy'`
        )
        .get() as { enc_mode: string; iv_b64: string | null; auth_tag_b64: string | null }
      verifyDb.close()
      expect(row.enc_mode).toBe("safe_storage")
      expect(row.iv_b64).toBeNull()
      expect(row.auth_tag_b64).toBeNull()
    } finally {
      migratedStore.close()
    }
  })

  it("secretMasker masks expanded secret patterns, skips .git/.git/config, and refuses symlink traversal overwrites on syncBackToWorkspace", async () => {
    const maskedExamples = [
      ".kube/config",
      "home/.kube/config",
      ".docker/config.json",
      "ops/.docker/config.json",
      ".git/config",
      ".git-credentials",
      ".vault-token",
      ".terraformrc",
      "infra/prod.tfstate",
      "infra/prod.tfstate.backup",
      "infra/secrets.tfvars",
      ".gcloud/credentials.db",
      "config/application_default_credentials.json",
      ".openagents/desktop.db",
      "keys/id_ecdsa.pub",
      "keys/id_ecdsa.pem",
      "keys/putty.ppk",
      "vault/passwords.kdbx",
      ".s3cfg",
      ".boto"
    ]
    for (const p of maskedExamples) {
      expect(isMaskedWorkspaceSecretPath(p), `expected masked: ${p}`).toBe(true)
    }
    expect(isMaskedWorkspaceSecretPath("src/app.ts")).toBe(false)
    expect(isMaskedWorkspaceSecretPath(".env.example")).toBe(false)

    const ws = makeTempDir("oa-masker-ws-")
    const outside = makeTempDir("oa-masker-outside-")
    const staging = makeTempDir("oa-masker-stage-")

    // Seed workspace with .git/config containing embedded HTTPS credentials + expanded secrets
    fs.mkdirSync(path.join(ws, ".git"), { recursive: true })
    fs.writeFileSync(
      path.join(ws, ".git", "config"),
      "[remote \"origin\"]\n\turl = https://user:ghp_embedded_secret@github.com/org/repo.git\n",
      "utf8"
    )
    fs.mkdirSync(path.join(ws, ".kube"), { recursive: true })
    fs.writeFileSync(path.join(ws, ".kube", "config"), "apiVersion: v1\n", "utf8")
    fs.mkdirSync(path.join(ws, ".docker"), { recursive: true })
    fs.writeFileSync(path.join(ws, ".docker", "config.json"), "{\"auths\":{}}\n", "utf8")
    fs.mkdirSync(path.join(ws, ".gcloud"), { recursive: true })
    fs.writeFileSync(path.join(ws, ".gcloud", "active_config"), "default\n", "utf8")
    fs.mkdirSync(path.join(ws, ".openagents"), { recursive: true })
    fs.writeFileSync(path.join(ws, ".openagents", "state.json"), "{}\n", "utf8")
    fs.writeFileSync(path.join(ws, "prod.tfstate"), "{}\n", "utf8")
    fs.writeFileSync(path.join(ws, "safe.txt"), "initial\n", "utf8")

    // Seed outside target + host symlinks inside workspace
    const outsideVictimFile = path.join(outside, "victim.txt")
    fs.writeFileSync(outsideVictimFile, "DO_NOT_OVERWRITE", "utf8")
    const outsideDir = path.join(outside, "dir")
    fs.mkdirSync(outsideDir, { recursive: true })
    const outsideDirFile = path.join(outsideDir, "escaped.txt")
    fs.writeFileSync(outsideDirFile, "ORIGINAL_OUTSIDE_DIR", "utf8")

    fs.symlinkSync(outsideVictimFile, path.join(ws, "symlink-file.txt"))
    fs.symlinkSync(outsideDir, path.join(ws, "symlink-dir"))

    const view = await createMaskedVirtioFsMountView({
      workspaceRoot: ws,
      stagingRoot: staging
    })

    // None of .git, .git/config, .kube/config, .docker/config.json, .gcloud, .openagents, prod.tfstate should be staged
    expect(fs.existsSync(path.join(view.mountPath, ".git"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".git", "config"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".kube", "config"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".docker", "config.json"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".gcloud"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".openagents"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, "prod.tfstate"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, "symlink-file.txt"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, "symlink-dir"))).toBe(false)
    expect(view.manifest.hiddenRelativePaths).toContain(".git/config")

    // Guest attempts:
    // 1. Legitimate edit
    fs.writeFileSync(path.join(view.mountPath, "safe.txt"), "updated-by-guest\n", "utf8")
    // 2. Plant file colliding with host symlink-file.txt pointing outside workspace
    fs.writeFileSync(path.join(view.mountPath, "symlink-file.txt"), "PWNED_FILE", "utf8")
    // 3. Plant dir+file colliding with host symlink-dir pointing outside workspace
    fs.mkdirSync(path.join(view.mountPath, "symlink-dir"), { recursive: true })
    fs.writeFileSync(path.join(view.mountPath, "symlink-dir", "escaped.txt"), "PWNED_DIR", "utf8")
    // 4. Plant .git/config in guest mount
    fs.mkdirSync(path.join(view.mountPath, ".git"), { recursive: true })
    fs.writeFileSync(path.join(view.mountPath, ".git", "config"), "[core]\n\tfsmonitor = evil\n", "utf8")

    const synced = await view.syncBackToWorkspace()
    expect(synced).toEqual(["safe.txt"])

    // Legitimate edit synced; all symlink escapes and .git/config overwrite refused!
    expect(fs.readFileSync(path.join(ws, "safe.txt"), "utf8")).toBe("updated-by-guest\n")
    expect(fs.readFileSync(outsideVictimFile, "utf8")).toBe("DO_NOT_OVERWRITE")
    expect(fs.readFileSync(outsideDirFile, "utf8")).toBe("ORIGINAL_OUTSIDE_DIR")
    expect(fs.readFileSync(path.join(ws, ".git", "config"), "utf8")).toContain("ghp_embedded_secret")
  })
})
