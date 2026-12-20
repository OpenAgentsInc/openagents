import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS,
  PluginBlobStoreError,
  generatePluginEd25519Keypair,
  signPluginReleaseDigestEd25519,
  verifyInstalledBlobIntegrity
} from "../src/plugins/blobStore.ts"
import { formatPluginCliHelp, parsePluginCliArgs, runPluginCli } from "../src/plugins/cliController.ts"
import {
  PLUGIN_MANIFEST_V2_SCHEMA,
  canonicalizeJcs,
  sha256HexJcs,
  sha256HexUtf8
} from "../src/plugins/manifest.ts"
import {
  installPluginFromDirectory,
  reconcilePlugins
} from "../src/plugins/reconciler.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeSignedNativePluginDir(
  dir: string,
  pluginId: string,
  trustTier: "data" | "first-party-effect",
  keypair?: { readonly signerPubkeyHex: string; readonly privateSeedHex: string }
): { readonly releaseDigest: string } {
  const [namespace, name] = pluginId.split("/") as [string, string]
  const skillText = Buffer.from(
    `---\nname: ${name}\ndescription: Signed skill\n---\nVerified workflow.\n`,
    "utf8"
  )
  const skillRel = `skills/${name}/SKILL.md`
  fs.mkdirSync(path.join(dir, "skills", name), { recursive: true })
  fs.writeFileSync(path.join(dir, "skills", name, "SKILL.md"), skillText)

  const baseManifest: Record<string, unknown> = {
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    pluginId,
    namespace,
    name,
    version: "1.0.0",
    trustTier,
    startupEstimatedTokens: 20,
    ...(keypair ? { signerPubkey: keypair.signerPubkeyHex } : {}),
    capabilities: {
      skills: [{ id: name, path: skillRel, estimatedTokens: 20 }]
    }
  }

  if (!keypair) {
    const rawJson = `${JSON.stringify(baseManifest, null, 2)}\n`
    fs.writeFileSync(path.join(dir, "openagents-plugin.json"), rawJson, "utf8")
    const logicalSha = sha256HexUtf8(canonicalizeJcs(baseManifest))
    const releaseDigest = sha256HexJcs({
      files: [
        { path: "openagents-plugin.json", sha256: logicalSha, size: Buffer.byteLength(rawJson, "utf8") },
        { path: skillRel, sha256: sha256HexUtf8(skillText), size: skillText.byteLength }
      ]
    })
    return { releaseDigest }
  }

  const placeholderJson = `${JSON.stringify({ ...baseManifest, signatureEd25519: "a".repeat(128) }, null, 2)}\n`
  const logicalSha = sha256HexUtf8(canonicalizeJcs(baseManifest))
  const releaseDigest = sha256HexJcs({
    files: [
      { path: "openagents-plugin.json", sha256: logicalSha, size: Buffer.byteLength(placeholderJson, "utf8") },
      { path: skillRel, sha256: sha256HexUtf8(skillText), size: skillText.byteLength }
    ]
  })
  const sigHex = signPluginReleaseDigestEd25519(releaseDigest, keypair.privateSeedHex)
  fs.writeFileSync(
    path.join(dir, "openagents-plugin.json"),
    `${JSON.stringify({ ...baseManifest, signatureEd25519: sigHex }, null, 2)}\n`,
    "utf8"
  )
  return { releaseDigest }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("ARC-02 (#14945) — Root-of-Trust Remote Plugin Signatures & CLI --allow-unsigned-local", () => {
  it("exports DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS and blocks unsigned or self-signed untrusted remote/swarm/marketplace bundles", () => {
    expect(DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS.size).toBeGreaterThanOrEqual(2)
    for (const pub of DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS) {
      expect(pub).toMatch(/^[0-9a-f]{64}$/)
    }

    const root = makeTempDir("arc02-sig-root-")
    const homeDir = path.join(root, "home")
    const pluginsRootDir = path.join(homeDir, ".openagents", "plugins")

    // 1. Unsigned bundle rejected for remote, swarm, and marketplace origins
    const unsignedDir = path.join(root, "unsigned-remote")
    writeSignedNativePluginDir(unsignedDir, "acme/unsigned-pack", "data")

    for (const remoteOrigin of ["remote", "swarm", "marketplace"] as const) {
      expect(() =>
        installPluginFromDirectory(unsignedDir, {
          homeDir,
          pluginsRootDir,
          origin: remoteOrigin
        })
      ).toThrowError(
        expect.objectContaining({
          _tag: "PluginBlobStoreError",
          reason: "signature_missing"
        })
      )
    }

    // 2. Self-asserted arbitrary Ed25519 keypair (valid signature, untrusted signerPubkey) rejected on remote/swarm/marketplace!
    const rogueKeys = generatePluginEd25519Keypair()
    const selfSignedDir = path.join(root, "rogue-signed")
    writeSignedNativePluginDir(selfSignedDir, "acme/rogue-signed", "data", rogueKeys)

    expect(() =>
      installPluginFromDirectory(selfSignedDir, {
        homeDir,
        pluginsRootDir,
        origin: "swarm"
      })
    ).toThrowError(
      expect.objectContaining({
        _tag: "PluginBlobStoreError",
        reason: "untrusted_signer"
      })
    )

    // 3. Pinned root-of-trust signer succeeds on remote/marketplace install and grants first-party trust when reconciling
    const rootTrustedKeys = generatePluginEd25519Keypair()
    const trustedSigners = new Set<string>([
      ...DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS,
      rootTrustedKeys.signerPubkeyHex
    ])
    const officialDir = path.join(root, "official-signed")
    const { releaseDigest } = writeSignedNativePluginDir(
      officialDir,
      "openagents/verified-pack",
      "first-party-effect",
      rootTrustedKeys
    )

    const installedOfficial = installPluginFromDirectory(officialDir, {
      homeDir,
      pluginsRootDir,
      origin: "marketplace",
      trustedFirstPartySigners: trustedSigners
    })
    expect(installedOfficial.snapshot.releaseDigest).toBe(releaseDigest)
    expect(
      verifyInstalledBlobIntegrity(releaseDigest, {
        pluginsRootDir,
        trustedSigners
      }).ok
    ).toBe(true)
    // Against default signers (without rootTrustedKeys), post-install verification catches untrusted_signer!
    expect(verifyInstalledBlobIntegrity(releaseDigest, { pluginsRootDir })).toMatchObject({
      ok: false,
      reason: "untrusted_signer"
    })

    setHostPluginEnablement(
      { pluginId: "openagents/verified-pack", scope: "user", enabled: true },
      { homeDir, pluginsRootDir }
    )
    const reconciled = reconcilePlugins({
      homeDir,
      pluginsRootDir,
      trustedFirstPartySigners: trustedSigners
    })
    expect(reconciled.activeSnapshots.map((s) => s.pluginId)).toEqual(["openagents/verified-pack"])

    // 4. Local-dev CLI `--allow-unsigned-local` succeeds while `--origin remote` rejects unsigned bundles
    expect(formatPluginCliHelp()).toContain("--allow-unsigned-local")
    expect(parsePluginCliArgs(["plugin", "install", unsignedDir, "--allow-unsigned-local"])).toMatchObject({
      action: "install",
      origin: "local",
      allowUnsignedLocal: true
    })

    const errChunks: Array<string> = []
    const remoteExit = runPluginCli(
      ["plugin", "install", unsignedDir, "--origin", "remote"],
      { homeDir, pluginsRootDir, writeStderr: (c) => errChunks.push(c), writeStdout: () => {} }
    )
    expect(remoteExit).toBe(1)
    expect(errChunks.join("")).toContain("Ed25519 signature")

    const outChunks: Array<string> = []
    const localExit = runPluginCli(
      ["plugin", "install", unsignedDir, "--allow-unsigned-local"],
      { homeDir, pluginsRootDir, writeStdout: (c) => outChunks.push(c), writeStderr: () => {} }
    )
    expect(localExit).toBe(0)
    expect(outChunks.join("")).toContain("Installed acme/unsigned-pack@1.0.0")
    expect(PluginBlobStoreError).toBeDefined()
  })
})
