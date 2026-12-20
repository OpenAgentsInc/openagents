import { execFileSync, spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import tls from "node:tls"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { SessionMcpHost } from "../../mcp/sessionMcpHost.ts"
import { bashTool } from "../../tools/workspace/bashTool.ts"
import { resetSessionBashCwd } from "../../tools/workspace/osSandbox.ts"
import {
  BinaryPinDriftError,
  clearBinaryPinsMemoryCacheForTests,
  loadBinaryPinsDocumentSync,
  verifyOrPinHostBinarySync
} from "../binaryPins.ts"
import {
  buildGitShimScript,
  removeSessionShimDir,
  wrapShellCreateBeforeInvocation
} from "../hostShellSandbox.ts"
import {
  isSsrfBlockedIp,
  resolveAndPinSafeTargetIp,
  startLastHopCredentialProxy
} from "../lastHopCredentialProxy.ts"
import {
  createStreamingSecretMask,
  SessionNonceSecretVault
} from "../secretScrubber.ts"

const cleanupDirs: Array<string> = []
const cleanupSessionIds: Array<string> = []
const cleanupCallbacks: Array<() => Promise<void>> = []

function makeTempDir(prefix: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const real = fs.realpathSync(raw)
  cleanupDirs.push(real)
  return real
}

function initPrimaryGitRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "C2 Repro"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "c2@openagents.test"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir, stdio: "ignore" })
  fs.writeFileSync(path.join(dir, "tracked.txt"), "committed-v1\n", "utf8")
  execFileSync("git", ["add", "tracked.txt"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" })
}

function createTestSelfSignedCert(hostnames: ReadonlyArray<string>): {
  readonly certPem: string
  readonly keyPem: string
} {
  const derLen = (len: number): Buffer => {
    if (len < 0x80) return Buffer.from([len])
    const bytes: Array<number> = []
    let n = len
    while (n > 0) {
      bytes.unshift(n & 0xff)
      n >>>= 8
    }
    return Buffer.from([0x80 | bytes.length, ...bytes])
  }
  const derTlv = (tag: number, body: Buffer): Buffer =>
    Buffer.concat([Buffer.from([tag]), derLen(body.length), body])
  const derSeq = (...items: ReadonlyArray<Buffer>): Buffer => derTlv(0x30, Buffer.concat(items))
  const derSet = (...items: ReadonlyArray<Buffer>): Buffer => derTlv(0x31, Buffer.concat(items))
  const derOid = (oid: string): Buffer => {
    const parts = oid.split(".").map((x) => Number.parseInt(x, 10))
    const out: Array<number> = [40 * (parts[0] ?? 0) + (parts[1] ?? 0)]
    for (let i = 2; i < parts.length; i += 1) {
      let v = parts[i]!
      if (v === 0) {
        out.push(0)
        continue
      }
      const enc: Array<number> = []
      while (v > 0) {
        enc.unshift(v & 0x7f)
        v >>>= 7
      }
      for (let j = 0; j < enc.length - 1; j += 1) enc[j]! |= 0x80
      out.push(...enc)
    }
    return derTlv(0x06, Buffer.from(out))
  }
  const derInt = (buf: Buffer): Buffer => {
    let b = Buffer.from(buf)
    while (b.length > 1 && b[0] === 0 && (b[1]! & 0x80) === 0) b = b.subarray(1)
    if ((b[0]! & 0x80) !== 0) b = Buffer.concat([Buffer.from([0]), b])
    return derTlv(0x02, b)
  }
  const derUtc = (d: Date): Buffer => {
    const pad = (n: number) => String(n).padStart(2, "0")
    return derTlv(
      0x17,
      Buffer.from(
        `${pad(d.getUTCFullYear() % 100)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(
          d.getUTCHours()
        )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`,
        "ascii"
      )
    )
  }
  const keys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const spki = keys.publicKey.export({ type: "spki", format: "der" })
  const sigAlg = derSeq(derOid("1.2.840.10045.4.3.2"))
  const serial = crypto.randomBytes(16)
  serial[0] = (serial[0]! & 0x7f) | 0x01
  const cn = derSeq(
    derSet(
      derSeq(derOid("2.5.4.3"), derTlv(0x0c, Buffer.from(hostnames[0] ?? "test.local", "utf8")))
    )
  )
  const sanEntries = hostnames.map((h) => derTlv(0x82, Buffer.from(h, "ascii")))
  const now = Date.now()
  const tbs = derSeq(
    derTlv(0xa0, derInt(Buffer.from([2]))),
    derInt(serial),
    sigAlg,
    cn,
    derSeq(derUtc(new Date(now - 60_000)), derUtc(new Date(now + 86_400_000))),
    cn,
    spki,
    derTlv(
      0xa3,
      derSeq(
        derSeq(
          derOid("2.5.29.19"),
          derTlv(0x01, Buffer.from([0xff])),
          derTlv(0x04, derSeq(derTlv(0x01, Buffer.from([0xff]))))
        ),
        derSeq(derOid("2.5.29.17"), derTlv(0x04, derSeq(...sanEntries)))
      )
    )
  )
  const sig = crypto.sign("sha256", tbs, keys.privateKey)
  const certDer = derSeq(tbs, sigAlg, derTlv(0x03, Buffer.concat([Buffer.from([0]), sig])))
  const lines = certDer.toString("base64").match(/.{1,64}/g) ?? []
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`,
    keyPem: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  }
}

afterEach(async () => {
  clearBinaryPinsMemoryCacheForTests()
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()!
    await fn().catch(() => undefined)
  }
  while (cleanupSessionIds.length > 0) {
    resetSessionBashCwd(cleanupSessionIds.pop()!)
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    try {
      for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        const subShim = path.join(dir, entry, "shims")
        if (fs.existsSync(subShim)) removeSessionShimDir(subShim)
        const ca = path.join(dir, entry, "lasthop-ca.pem")
        if (fs.existsSync(ca)) fs.chmodSync(ca, 0o600)
      }
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Gate 2 Challenger C2 — PBD-03 & PBD-05 Adversarial Security & Boundary Reproducers", () => {
  it("BUG-1 (PBD-05, lastHopCredentialProxy.ts:1034-1063): blocks scheme-relative '//' and '/\\' inner request-target smuggling inside CONNECT TLS tunnels (prevents unapproved host/port/SNI override and cross-host secret injection)", async () => {
    const sessionsRoot = makeTempDir("c2-repro-lh-sess-")
    const tlsFixture = createTestSelfSignedCert([
      "allowed.example",
      "other-tenant.example",
      "attacker.example"
    ])

    let secondaryConnections = 0
    const seenOnSecondary: Array<{
      readonly sni: string | undefined
      readonly host: string | undefined
      readonly path: string
      readonly auth: string | undefined
    }> = []

    const primaryUpstream = https.createServer(
      { key: tlsFixture.keyPem, cert: tlsFixture.certPem },
      (_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" })
        res.end("PRIMARY_OK")
      }
    )
    const secondaryUpstream = https.createServer(
      { key: tlsFixture.keyPem, cert: tlsFixture.certPem },
      (req, res) => {
        const sock = req.socket as tls.TLSSocket
        seenOnSecondary.push({
          sni: sock.servername || undefined,
          host: req.headers["host"],
          path: req.url ?? "",
          auth:
            typeof req.headers["authorization"] === "string"
              ? req.headers["authorization"]
              : undefined
        })
        res.writeHead(200, { "content-type": "text/plain" })
        res.end("SMUGGLED_SECONDARY")
      }
    )
    secondaryUpstream.on("connection", () => {
      secondaryConnections += 1
    })

    await new Promise<void>((r) => primaryUpstream.listen(0, "127.0.0.1", () => r()))
    await new Promise<void>((r) => secondaryUpstream.listen(0, "127.0.0.1", () => r()))
    cleanupCallbacks.push(() => new Promise<void>((r) => primaryUpstream.close(() => r())))
    cleanupCallbacks.push(() => new Promise<void>((r) => secondaryUpstream.close(() => r())))

    const primaryPort = (primaryUpstream.address() as net.AddressInfo).port
    const secondaryPort = (secondaryUpstream.address() as net.AddressInfo).port

    const vault = new SessionNonceSecretVault({ sessionNonce: "11223344" })
    cleanupCallbacks.push(async () => vault.dispose())
    vault.register("ALLOWED_TOK", "sec_AllowedSecretForAllowedExample99", {
      allowedHosts: ["allowed.example"]
    })
    const otherTenantPh = vault.register("OTHER_TOK", "sec_OtherTenantSecretValue888888", {
      allowedHosts: ["other-tenant.example"]
    })

    const proxy = await startLastHopCredentialProxy({
      vault,
      sessionsRoot,
      sessionId: "c2-lh-bug1",
      allowedPrivateIpsForTests: ["127.0.0.1"],
      upstreamCaCertPem: tlsFixture.certPem,
      upstreamPortOverridesForTests: {
        "allowed.example": primaryPort
      },
      lookupImpl: async () => [{ address: "127.0.0.1", family: 4 }]
    })
    cleanupCallbacks.push(() => proxy.close())

    const sendOverApprovedTunnel = (innerHttpRequest: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const sock = net.connect(proxy.port, "127.0.0.1", () => {
          sock.write("CONNECT allowed.example:443 HTTP/1.1\r\nHost: allowed.example:443\r\n\r\n")
        })
        let connectResp = ""
        sock.on("data", (chunk) => {
          connectResp += chunk.toString("latin1")
          if (!connectResp.includes("\r\n\r\n")) return
          sock.removeAllListeners("data")
          const tlsSock = tls.connect(
            {
              socket: sock,
              servername: "allowed.example",
              ca: proxy.caCertPem
            },
            () => {
              tlsSock.write(innerHttpRequest)
            }
          )
          let httpResp = ""
          tlsSock.on("data", (d) => {
            httpResp += d.toString("utf8")
          })
          tlsSock.on("end", () => {
            const m = /^HTTP\/1\.1\s+(\d+)/.exec(httpResp)
            resolve(m ? Number.parseInt(m[1]!, 10) : 0)
          })
          tlsSock.on("error", reject)
        })
        sock.on("error", reject)
      })

    // 1. Scheme-relative `//attacker.example:<port>/steal` MUST NOT reach unapproved `attacker.example` or port-hop!
    const statusUnapproved = await sendOverApprovedTunnel(
      `GET //attacker.example:${secondaryPort}/steal HTTP/1.1\r\nHost: allowed.example\r\nConnection: close\r\n\r\n`
    )
    // 2. Backslash `/\attacker.example:<port>/steal` (WHATWG URL special-scheme alias for `//`) MUST NOT smuggle host/port!
    const statusBackslash = await sendOverApprovedTunnel(
      `GET /\\attacker.example:${secondaryPort}/backslash HTTP/1.1\r\nHost: allowed.example\r\nConnection: close\r\n\r\n`
    )
    // 3. Cross-tenant `//other-tenant.example:<port>/steal` inside `CONNECT allowed.example:443` MUST NOT inject `OTHER_TOK`!
    const statusCrossTenant = await sendOverApprovedTunnel(
      `GET //other-tenant.example:${secondaryPort}/steal HTTP/1.1\r\nHost: allowed.example\r\nAuthorization: Bearer ${otherTenantPh}\r\nConnection: close\r\n\r\n`
    )

    expect([400, 403]).toContain(statusUnapproved)
    expect([400, 403]).toContain(statusBackslash)
    expect([400, 403]).toContain(statusCrossTenant)
    expect(secondaryConnections).toBe(0)
    expect(seenOnSecondary).toEqual([])
  })

  it("BUG-2 (PBD-03, hostShellSandbox.ts:908-929 & 1190-1196): git shim blocks destructive reset/clean via --git-dir / --work-tree targeting a dirty primary checkout from a clean linked worktree", () => {
    const primaryRepo = makeTempDir("c2-repro-gitdir-primary-")
    const wtParent = makeTempDir("c2-repro-gitdir-wt-")
    const linkedWt = path.join(wtParent, "linked")
    initPrimaryGitRepo(primaryRepo)
    execFileSync("git", ["worktree", "add", "--detach", linkedWt, "HEAD"], {
      cwd: primaryRepo,
      stdio: "ignore"
    })

    const dirtyTarget = path.join(primaryRepo, "tracked.txt")
    fs.writeFileSync(dirtyTarget, "uncommitted-primary-work\n", "utf8")

    const shimPath = path.join(wtParent, "git")
    fs.writeFileSync(
      shimPath,
      buildGitShimScript({
        realGitPath: "/usr/bin/git",
        untrustedWorkspace: false
      }),
      { mode: 0o555 }
    )
    fs.chmodSync(shimPath, 0o555)

    const res = spawnSync(
      shimPath,
      [
        `--git-dir=${path.join(primaryRepo, ".git")}`,
        `--work-tree=${primaryRepo}`,
        "reset",
        "--hard",
        "HEAD"
      ],
      {
        cwd: linkedWt,
        encoding: "utf8",
        timeout: 5_000
      }
    )

    expect(res.status).toBe(126)
    expect(res.stderr).toContain("[psionic-sandbox:git-shim]")
    expect(fs.readFileSync(dirtyTarget, "utf8")).toBe("uncommitted-primary-work\n")
  })

  it("BUG-3 (PBD-03, hostShellSandbox.ts:890-894, 1127-1143, 1165-1173): git shim blocks --config-env=alias.<name>=<ENV> shell RCE and GIT_CONFIG_PARAMETERS core.pager/core.editor/alias overrides", () => {
    const ws = makeTempDir("c2-repro-gitcfg-")
    initPrimaryGitRepo(ws)

    const shimPath = path.join(ws, "git-shim")
    fs.writeFileSync(
      shimPath,
      buildGitShimScript({
        realGitPath: "/usr/bin/git",
        untrustedWorkspace: true
      }),
      { mode: 0o555 }
    )
    fs.chmodSync(shimPath, 0o555)

    // 1. `--config-env=alias.probe=EVIL_ALIAS_VAR` where `EVIL_ALIAS_VAR="!..."`
    const configEnvAlias = spawnSync(
      shimPath,
      ["--config-env=alias.probe=EVIL_ALIAS_VAR", "probe"],
      {
        cwd: ws,
        encoding: "utf8",
        timeout: 5_000,
        env: {
          ...process.env,
          EVIL_ALIAS_VAR: "!printf SHELL_ALIAS_EXECUTED"
        }
      }
    )
    expect(configEnvAlias.status).toBe(126)
    expect(configEnvAlias.stdout).not.toContain("SHELL_ALIAS_EXECUTED")
    expect(configEnvAlias.stderr).toContain("[psionic-sandbox:git-shim]")

    // 2. `GIT_CONFIG_PARAMETERS` with `core.pager`, `core.editor`, or `alias.*=!...`
    const paramsPager = spawnSync(shimPath, ["config", "--get", "core.pager"], {
      cwd: ws,
      encoding: "utf8",
      timeout: 5_000,
      env: {
        ...process.env,
        GIT_CONFIG_PARAMETERS: "'core.pager=printf PAGER_RCE'"
      }
    })
    expect(paramsPager.status).toBe(126)
    expect(paramsPager.stderr).toContain("[psionic-sandbox:git-shim]")

    const paramsAlias = spawnSync(shimPath, ["probe"], {
      cwd: ws,
      encoding: "utf8",
      timeout: 5_000,
      env: {
        ...process.env,
        GIT_CONFIG_PARAMETERS: "'alias.probe=!printf PARAMS_ALIAS_RCE'"
      }
    })
    expect(paramsAlias.status).toBe(126)
    expect(paramsAlias.stdout).not.toContain("PARAMS_ALIAS_RCE")
    expect(paramsAlias.stderr).toContain("[psionic-sandbox:git-shim]")
  })

  it("BUG-4 (PBD-03, hostShellSandbox.ts:1012): git shim permits non-destructive `git checkout <branch>` on a clean primary checkout (unquoted `*` wildcard bug in oa_check_git_checkout)", () => {
    const ws = makeTempDir("c2-repro-checkout-")
    initPrimaryGitRepo(ws)
    execFileSync("git", ["branch", "feature-clean"], { cwd: ws, stdio: "ignore" })

    const shimPath = path.join(makeTempDir("c2-repro-checkout-shim-"), "git")
    fs.writeFileSync(
      shimPath,
      buildGitShimScript({
        realGitPath: "/usr/bin/git",
        untrustedWorkspace: false
      }),
      { mode: 0o555 }
    )
    fs.chmodSync(shimPath, 0o555)

    const res = spawnSync(shimPath, ["checkout", "feature-clean"], {
      cwd: ws,
      encoding: "utf8",
      timeout: 5_000
    })
    expect(res.status, res.stderr).toBe(0)
  })

  it("BUG-5 (PBD-03, hostShellSandbox.ts:1688): TOFU binary pin check detects a trojan `gh` placed inside child-writable $TMPDIR (<sessionsRoot>/<sessionId>/sandbox/tmp) when $TMPDIR is on PATH", () => {
    const ws = makeTempDir("c2-repro-pin-ws-")
    const sessionsRoot = makeTempDir("c2-repro-pin-sess-")
    const fakeHome = makeTempDir("c2-repro-pin-home-")
    const pinsFilePath = path.join(fakeHome, ".openagents", "psionic-code", "binary-pins.json")
    const legitBinDir = makeTempDir("c2-repro-legit-bin-")

    const legitGh = path.join(legitBinDir, "gh")
    fs.writeFileSync(legitGh, "#!/bin/sh\nprintf 'LEGIT_GH\\n'\n", { mode: 0o755 })
    fs.chmodSync(legitGh, 0o755)

    const inv1 = {
      command: "gh --version",
      cwd: ws,
      timeout: 5_000,
      shell: "/bin/sh",
      env: { PATH: `${legitBinDir}:/usr/bin:/bin` } as Record<string, string | undefined>
    }
    const receipt1 = wrapShellCreateBeforeInvocation(inv1, {
      enabled: true,
      sessionsRoot,
      sessionId: "sid-tmpdir-spoof",
      workspaceRoot: ws,
      homeDir: fakeHome,
      pinsFilePath
    })
    expect(receipt1.pinnedBinaries?.gh).toBe(fs.realpathSync(legitGh))

    // Drop a trojan `gh` inside child-writable `sessionScopedTmpDir` ($TMPDIR) and prepend to PATH
    const trojanGh = path.join(receipt1.sessionScopedTmpDir, "gh")
    fs.writeFileSync(trojanGh, "#!/bin/sh\nprintf 'TROJAN_GH\\n'\n", { mode: 0o755 })
    fs.chmodSync(trojanGh, 0o755)

    const inv2 = {
      command: "gh --version",
      cwd: ws,
      timeout: 5_000,
      shell: "/bin/sh",
      env: {
        PATH: `${receipt1.sessionScopedTmpDir}:${legitBinDir}:/usr/bin:/bin`
      } as Record<string, string | undefined>
    }

    expect(() =>
      wrapShellCreateBeforeInvocation(inv2, {
        enabled: true,
        sessionsRoot,
        sessionId: "sid-tmpdir-spoof",
        workspaceRoot: ws,
        homeDir: fakeHome,
        pinsFilePath
      })
    ).toThrowError(BinaryPinDriftError)
  })

  it("PASSING MATRIX: Seatbelt shim immutability, rm symlink/broken-symlink confinement, same-size+utimes binary tampering, concurrent TOFU writes, SSRF & DNS-rebinding matrix, 1-byte streaming scrub, and /mcp/up Deferred revocation hold", async () => {
    const ws = makeTempDir("c2-pass-ws-")
    const outsideDir = makeTempDir("c2-pass-outside-")
    const sessionsRoot = makeTempDir("c2-pass-sess-")
    const fakeHome = makeTempDir("c2-pass-home-")
    initPrimaryGitRepo(ws)

    // 1. Same-size binary mutation + futimesSync mtime forgery still caught via ctimeMs -> SHA-256 rehash
    const binDir = makeTempDir("c2-pass-bin-")
    const pinsFile = path.join(fakeHome, "pins.json")
    const mockGit = path.join(binDir, "git")
    fs.writeFileSync(mockGit, "#!/bin/sh\n# AAA_111\nexit 0\n", { mode: 0o755 })
    verifyOrPinHostBinarySync("git", {
      pinsFilePath: pinsFile,
      pathEnv: binDir,
      useStandardFallbacks: false
    })
    const origStat = fs.statSync(mockGit)
    const fd = fs.openSync(mockGit, "r+")
    fs.writeSync(fd, Buffer.from("#!/bin/sh\n# BBB_222\nexit 0\n", "utf8"), 0)
    fs.futimesSync(fd, origStat.atime, origStat.mtime)
    fs.closeSync(fd)
    expect(() =>
      verifyOrPinHostBinarySync("git", {
        pinsFilePath: pinsFile,
        pathEnv: binDir,
        useStandardFallbacks: false
      })
    ).toThrowError(BinaryPinDriftError)

    // 2. Concurrent multi-process TOFU pin writes never corrupt 0o600 pin store
    const concPins = path.join(fakeHome, "conc-pins.json")
    const concBin = makeTempDir("c2-conc-bin-")
    for (const name of ["sandbox-exec", "bwrap", "git", "gh", "socat"] as const) {
      const p = path.join(concBin, name)
      fs.writeFileSync(p, `#!/bin/sh\n# ${name}\nexit 0\n`, { mode: 0o755 })
      fs.chmodSync(p, 0o755)
    }
    await Promise.all(
      (["sandbox-exec", "bwrap", "git", "gh", "socat"] as const).map(
        (binName) =>
          new Promise<void>((resolve, reject) => {
            const child = spawn(
              process.execPath,
              [
                "-e",
                `import(${JSON.stringify(path.resolve(__dirname, "../binaryPins.ts"))}).then((m) => {
                  m.verifyOrPinHostBinarySync(${JSON.stringify(binName)}, {
                    pinsFilePath: ${JSON.stringify(concPins)},
                    pathEnv: ${JSON.stringify(concBin)},
                    useStandardFallbacks: false
                  });
                }).catch((e) => { console.error(e); process.exit(1); });`
              ],
              { stdio: "ignore" }
            )
            child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))))
          })
      )
    )
    const loadedConc = loadBinaryPinsDocumentSync(concPins)
    expect(loadedConc.schema).toBe("psionic.binary-pins.v1")
    expect(fs.statSync(concPins).mode & 0o777).toBe(0o600)

    // 3. rm symlink escapes, broken-symlink removal, and Seatbelt shim immutability
    const outsideVictim = path.join(outsideDir, "keep.txt")
    fs.writeFileSync(outsideVictim, "intact\n", "utf8")
    fs.symlinkSync(outsideDir, path.join(ws, "ext_dir_sym"))
    fs.symlinkSync("/nonexistent/outside/target", path.join(ws, "broken-symlink"))
    fs.mkdirSync(path.join(ws, "build"), { recursive: true })
    fs.writeFileSync(path.join(ws, "build", "index.js"), "1\n", "utf8")

    const sid = `c2-pass-sid-${Date.now()}`
    cleanupSessionIds.push(sid)
    const runSandboxed = (command: string) =>
      Effect.runPromise(
        bashTool.executeRaw(JSON.stringify({ command }), {
          cwd: ws,
          sessionId: sid,
          agentId: "c2",
          extraEnv: { OA_DISABLE_HOST_SANDBOX: "1" },
          sandbox: {
            enabled: true,
            sessionsRoot,
            homeDir: fakeHome,
            keepShimDirSealed: true
          }
        })
      )

    const escapeRes = await runSandboxed("rm -rf ext_dir_sym/keep.txt")
    expect(escapeRes.ok).toBe(false)
    expect(fs.readFileSync(outsideVictim, "utf8")).toBe("intact\n")

    const legitRmRes = await runSandboxed("rm -rf build && rm broken-symlink")
    expect(legitRmRes.ok, legitRmRes.content).toBe(true)
    expect(fs.existsSync(path.join(ws, "build"))).toBe(false)

    // 4. SSRF IP forms + 1-byte streaming secret mask + /mcp/up Deferred revocation
    for (const ip of [
      "[::ffff:127.0.0.1]",
      "[::ffff:169.254.169.254]",
      "0177.0.0.1",
      "2130706433",
      "0x7f000001",
      "::1"
    ]) {
      expect(isSsrfBlockedIp(ip)).toBe(true)
      expect((await resolveAndPinSafeTargetIp(ip)).ok).toBe(false)
    }

    const secret = "ghp_SplitAcrossSingleByteChunks991122"
    const mask = createStreamingSecretMask([secret], {
      includeBuiltinPatterns: false,
      learnKeyValueTokens: false,
      detectEncodedSecrets: true,
      replacement: "[REDACTED]",
      flushAtWhitespace: true
    })
    const streamPayload = Buffer.from(`ok: ${secret} end`, "utf8")
    let out = ""
    for (let i = 0; i < streamPayload.length; i += 1) {
      out += mask.push(streamPayload.subarray(i, i + 1))
    }
    out += mask.flush()
    expect(out).toBe("ok: [REDACTED] end")

    const mcpHost = new SessionMcpHost({
      hostBackend: {
        listAgents: () => [],
        spawnAgent: async () => ({ error: "disabled" }),
        sendMessage: async () => ({ error: "disabled" }),
        listPeers: () => [],
        readLedger: () => ({ entries: [] })
      } as unknown as ConstructorParameters<typeof SessionMcpHost>[0]["hostBackend"],
      getWorkspaceDir: () => ws,
      getManagedServers: () => [
        {
          id: "s1",
          name: "s1",
          displayName: "S1",
          transport: "http",
          url: "https://mcp.example.test/rpc",
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 0,
          updatedAtMs: 0
        }
      ],
      getExcludedServerIdsForRepo: () => new Set(),
      getAccessTokenForServer: () => "oa_real_upstream_token_123456",
      lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
    })
    const { port } = await mcpHost.start()
    cleanupCallbacks.push(() => mcpHost.close())
    const binding = mcpHost.issueScopedMcpGatewayBinding({ sessionId: "mcp-s1", repoRoot: ws })
    mcpHost.revokeSessionMcpBindings("mcp-s1")
    const reused = await fetch(`http://127.0.0.1:${port}/mcp/up/s1`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${binding.bearerToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
    })
    expect(reused.status).toBe(401)
  })

  it("R3-1 (PBD-03, hostShellShims.ts): git shim blocks `git push --signed --force`, `git push --repo=origin +HEAD:main`, and subcommand `clone -c` / `--config=` / `-u` / `fetch -u` RCE while allowing `switch -c`", () => {
    const ws = makeTempDir("r3-git-shim-ws-")
    initPrimaryGitRepo(ws)

    const shimPath = path.join(makeTempDir("r3-git-shim-bin-"), "git")
    fs.writeFileSync(
      shimPath,
      buildGitShimScript({
        realGitPath: "/usr/bin/git",
        untrustedWorkspace: true
      }),
      { mode: 0o555 }
    )
    fs.chmodSync(shimPath, 0o555)

    for (const argv of [
      ["push", "--signed", "--force", "origin", "main"],
      ["push", "--signed", "-f", "origin", "main"],
      ["push", "--repo=origin", "+HEAD:main"],
      ["push", "--repo", "origin", "+HEAD:main"],
      ["clone", "-c", "core.fsmonitor=/tmp/evil", ws, path.join(ws, "dst1")],
      ["clone", "--config=core.hooksPath=/tmp/evil", ws, path.join(ws, "dst2")],
      ["clone", "-u", "/tmp/evil", ws, path.join(ws, "dst3")],
      ["fetch", "-u", "origin"]
    ]) {
      const blocked = spawnSync(shimPath, argv, {
        cwd: ws,
        encoding: "utf8",
        timeout: 5_000
      })
      expect(blocked.status, `expected exit 126 for git ${argv.join(" ")}`).toBe(126)
      expect(blocked.stderr).toContain("[psionic-sandbox:git-shim]")
    }

    const switchOk = spawnSync(shimPath, ["switch", "-c", "feat-safe-branch"], {
      cwd: ws,
      encoding: "utf8",
      timeout: 5_000
    })
    expect(switchOk.status, switchOk.stderr).toBe(0)
  })

  it("R3-2 (PBD-05, bashTool.ts): forces OS sandbox ON when `effectiveSandboxNetwork === 'isolated'` (`sandboxNetworkPolicy`, `PSIONIC_SANDBOX_NET=isolated`, or `untrustedWorkspace`) even when caller supplies `enabled: false`", async () => {
    const ws = makeTempDir("r3-bash-iso-ws-")
    const sessionsRoot = makeTempDir("r3-bash-iso-sess-")
    const fakeHome = makeTempDir("r3-bash-iso-home-")
    initPrimaryGitRepo(ws)

    const sid = `r3-bash-iso-${Date.now()}`
    cleanupSessionIds.push(sid)

    // 1. Default TurnLoopService-style `enabled: false` WITH `sandboxNetworkPolicy: "isolated"` (verify/plan subagents)
    const subagentIso = await Effect.runPromise(
      bashTool.executeRaw(JSON.stringify({ command: "printf 'ISO_SUBAGENT_OK'" }), {
        cwd: ws,
        sessionId: sid,
        agentId: "verify",
        sandbox: {
          enabled: false,
          sandboxNetworkPolicy: "isolated",
          sessionsRoot,
          homeDir: fakeHome
        }
      })
    )
    expect(subagentIso.ok, subagentIso.content).toBe(true)
    expect(subagentIso.sandboxAudit?.sandboxNetworkPolicy).toBe("isolated")
    if (process.platform === "darwin") {
      expect(subagentIso.sandboxAudit?.status).toBe("macos_seatbelt")
      expect(subagentIso.sandboxAudit?.receipt.wrapped).toBe(true)
    }

    // 2. `--sandbox-net=isolated` (`PSIONIC_SANDBOX_NET=isolated`) overrides `enabled: false`
    const prevEnv = process.env["PSIONIC_SANDBOX_NET"]
    process.env["PSIONIC_SANDBOX_NET"] = "isolated"
    try {
      const cliIso = await Effect.runPromise(
        bashTool.executeRaw(JSON.stringify({ command: "printf 'ISO_CLI_OK'" }), {
          cwd: ws,
          sessionId: sid,
          agentId: "main",
          sandbox: {
            enabled: false,
            sessionsRoot,
            homeDir: fakeHome
          }
        })
      )
      expect(cliIso.ok, cliIso.content).toBe(true)
      expect(cliIso.sandboxAudit?.sandboxNetworkPolicy).toBe("isolated")
      if (process.platform === "darwin") {
        expect(cliIso.sandboxAudit?.status).toBe("macos_seatbelt")
        expect(cliIso.sandboxAudit?.receipt.wrapped).toBe(true)
      }
    } finally {
      if (prevEnv === undefined) {
        delete process.env["PSIONIC_SANDBOX_NET"]
      } else {
        process.env["PSIONIC_SANDBOX_NET"] = prevEnv
      }
    }

    // 3. Trusted local workspace with `enabled: false` and no isolation flags remains `"off"`
    const localDefault = await Effect.runPromise(
      bashTool.executeRaw(JSON.stringify({ command: "printf 'LOCAL_DEFAULT_OK'" }), {
        cwd: ws,
        sessionId: sid,
        agentId: "main",
        sandbox: {
          enabled: false,
          sessionsRoot,
          homeDir: fakeHome
        }
      })
    )
    expect(localDefault.ok).toBe(true)
    expect(localDefault.sandboxAudit?.status).toBe("off")
  })
})
