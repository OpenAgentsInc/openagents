// Firm reason: 6 (Unit & streaming HTTP tests for original-fs tar.gz update unpacker and transactional .app bundle swap #14342).
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  packDirectoryToTarGz,
  streamVerifyAndUnpackTarGz
} from "./streamingArchive.ts"
import {
  downloadAndUnpackAppUpdate,
  installExtractedAppBundle
} from "./streamingUpdater.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Streaming original-fs archive unpacker & transactional bundle swap (#14342)", () => {
  it("streams download + SHA-256 + Ed25519 verification + tar unpack (including .asar & >100-char paths)", async () => {
    const srcApp = path.join(makeTempDir("oa-src-app-"), "OpenAgents.app")
    const longSubdir =
      "Contents/Resources/deeply-nested-component-directory-with-over-one-hundred-characters-in-archive-path-entry"
    fs.mkdirSync(path.join(srcApp, longSubdir), { recursive: true })
    fs.mkdirSync(path.join(srcApp, "Contents/MacOS"), { recursive: true })
    fs.writeFileSync(path.join(srcApp, "Contents/MacOS/OpenAgents"), "#!/bin/sh\necho v2\n", {
      mode: 0o755
    })
    const asarPayload = `MOCK_ASAR_${"0123456789abcdef".repeat(2048)}`
    fs.writeFileSync(path.join(srcApp, "Contents/Resources/app.asar"), asarPayload)
    fs.writeFileSync(path.join(srcApp, longSubdir, "manifest.json"), '{"ok":true}\n')
    fs.symlinkSync("Contents/MacOS/OpenAgents", path.join(srcApp, "OpenAgentsAlias"))

    const packed = await packDirectoryToTarGz({
      sourceDir: srcApp,
      archiveRootName: "OpenAgents.app"
    })

    const { publicKey, privateKey } = generateKeyPairSync("ed25519")
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString()
    const sigBase64 = cryptoSign(
      null,
      Buffer.from(packed.sha256Hex.toLowerCase(), "utf8"),
      privateKey
    ).toString("base64")

    // Serve the archive in small 64B drip chunks to exercise concurrent streaming unpack
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/gzip",
        "content-length": String(packed.buffer.length)
      })
      let offset = 0
      const step = () => {
        if (offset >= packed.buffer.length) {
          res.end()
          return
        }
        const slice = packed.buffer.subarray(offset, offset + 64)
        offset += slice.length
        res.write(slice)
        setTimeout(step, 2)
      }
      step()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port

    try {
      const stagingDir = makeTempDir("oa-upd-staging-")
      const progressEvents: Array<number> = []
      const res = await downloadAndUnpackAppUpdate({
        archiveUrl: `http://127.0.0.1:${port}/OpenAgents.app.tar.gz`,
        stagingDir,
        expectedSha256Hex: packed.sha256Hex,
        signatureBase64: sigBase64,
        ed25519PublicKeyPem: pubPem,
        onProgress: ({ downloadedBytes }) => progressEvents.push(downloadedBytes)
      })

      expect(progressEvents.length).toBeGreaterThan(1)
      expect(res.sha256Hex).toBe(packed.sha256Hex)
      expect(
        fs.readFileSync(path.join(res.extractedAppDir, "Contents/Resources/app.asar"), "utf8")
      ).toBe(asarPayload)
      expect(
        fs.readFileSync(path.join(res.extractedAppDir, longSubdir, "manifest.json"), "utf8")
      ).toBe('{"ok":true}\n')
      expect(fs.readlinkSync(path.join(res.extractedAppDir, "OpenAgentsAlias"))).toBe(
        "Contents/MacOS/OpenAgents"
      )
    } finally {
      server.close()
    }
  })

  it("rejects tampered archives and wipes the staging directory before returning", async () => {
    const srcDir = path.join(makeTempDir("oa-tamper-src-"), "OpenAgents.app")
    fs.mkdirSync(srcDir, { recursive: true })
    fs.writeFileSync(path.join(srcDir, "payload.txt"), "clean")
    const packed = await packDirectoryToTarGz({ sourceDir: srcDir })

    const destDir = path.join(makeTempDir("oa-tamper-dest-"), "app")
    await expect(
      streamVerifyAndUnpackTarGz({
        source: Readable.from([packed.buffer]),
        destinationDir: destDir,
        expectedSha256Hex: "0".repeat(64)
      })
    ).rejects.toThrow(/SHA-256 mismatch/)

    expect(fs.existsSync(destDir)).toBe(false)
  })

  it("transactionally swaps .app bundles and restores the previous bundle if swap fails", async () => {
    const installRoot = makeTempDir("oa-install-root-")
    const targetApp = path.join(installRoot, "OpenAgents.app")
    fs.mkdirSync(targetApp, { recursive: true })
    fs.writeFileSync(path.join(targetApp, "version.txt"), "1.0.0")

    const stagedApp = path.join(makeTempDir("oa-staged-ok-"), "OpenAgents.app")
    fs.mkdirSync(stagedApp, { recursive: true })
    fs.writeFileSync(path.join(stagedApp, "version.txt"), "2.0.0")

    await installExtractedAppBundle({
      extractedAppDir: stagedApp,
      targetAppPath: targetApp
    })
    expect(fs.readFileSync(path.join(targetApp, "version.txt"), "utf8")).toBe("2.0.0")

    // Simulate failed second rename (missing staged source) -> existing 2.0.0 app MUST be restored!
    const missingStage = path.join(installRoot, "non-existent-staged.app")
    await expect(
      installExtractedAppBundle({
        extractedAppDir: missingStage,
        targetAppPath: targetApp
      })
    ).rejects.toThrow()

    expect(fs.existsSync(targetApp)).toBe(true)
    expect(fs.readFileSync(path.join(targetApp, "version.txt"), "utf8")).toBe("2.0.0")
  })
})
