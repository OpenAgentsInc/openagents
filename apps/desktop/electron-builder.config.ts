// Firm reason: 6 (Electron packager configuration — electron-builder exists only in Node/TS).
import { execFileSync } from "node:child_process"
import { access, chmod, copyFile, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Arch, type Configuration } from "electron-builder"
import {
  DESKTOP_TARGETS,
  getCurrentTarget,
  resolveChannel,
  resolveDesktopVersion,
  type DesktopChannel,
  type DesktopTarget
} from "./script/utils.ts"

const packageDir = path.dirname(fileURLToPath(import.meta.url))

export interface DesktopPublishConfig {
  readonly provider: "generic"
  readonly url: string
  readonly channel: string
}

const PUBLISH_URLS: Record<DesktopChannel, string> = {
  dev: "https://openagents.com/update/api/dev/desktop/openagents/",
  beta: "https://openagents.com/update/api/beta/desktop/openagents/",
  prod: "https://openagents.com/update/api/latest/desktop/openagents/"
}

export function getPublishConfig(channel: DesktopChannel): DesktopPublishConfig {
  return {
    provider: "generic",
    url: PUBLISH_URLS[channel],
    channel: "latest"
  }
}

export function resolveUpdaterCacheDirName(packageName: string): string {
  return `${packageName.replace(/[/\\:*?"<>|]/g, "").toLowerCase()}-updater`
}

export function formatAppUpdateYml(
  publish: DesktopPublishConfig,
  updaterCacheDirName: string
): string {
  const quotedCacheDir = /^[@%&*!|>'"`#?,[\]{}]/.test(updaterCacheDirName)
    ? `'${updaterCacheDirName.replace(/'/g, "''")}'`
    : updaterCacheDirName
  return (
    [
      `provider: ${publish.provider}`,
      `url: ${publish.url}`,
      `channel: ${publish.channel}`,
      `updaterCacheDirName: ${quotedCacheDir}`
    ].join("\n") + "\n"
  )
}

export async function writeAppUpdateYml(
  resourcesDir: string,
  channel: DesktopChannel,
  packageName?: string
): Promise<string> {
  let resolvedPackageName = packageName
  if (!resolvedPackageName) {
    const pkg = JSON.parse(await readFile(path.join(packageDir, "package.json"), "utf8")) as {
      name: string
    }
    resolvedPackageName = pkg.name
  }
  const content = formatAppUpdateYml(
    getPublishConfig(channel),
    resolveUpdaterCacheDirName(resolvedPackageName)
  )
  const targetPath = path.join(resourcesDir, "app-update.yml")
  await writeFile(targetPath, content, "utf8")
  return targetPath
}

export interface StampedBuildInfo {
  readonly app: "desktop"
  readonly channel: "dev" | "production"
  readonly version: string
  readonly build: number
  readonly commit: string
  readonly shortCommit: string
  readonly builtAt: string
  readonly platform: "macos" | "linux" | "windows"
  readonly arch: "arm64" | "x64"
}

function resolveGitCommit(): string {
  const envCommit = (process.env["OA_COMMIT"] ?? "").trim().toLowerCase()
  if (/^[0-9a-f]{7,40}$/.test(envCommit)) return envCommit
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: packageDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    })
      .trim()
      .toLowerCase()
  } catch {
    return ""
  }
}

export async function writeBuildInfoJson(
  resourcesDir: string,
  opts: {
    readonly channel: DesktopChannel
    readonly version: string
    readonly platform: "darwin" | "linux" | "win32" | string
    readonly arch: "arm64" | "x64"
    readonly commit?: string
    readonly build?: number
  }
): Promise<string> {
  const commit = (opts.commit ?? resolveGitCommit()).trim().toLowerCase()
  const platform: "macos" | "linux" | "windows" =
    opts.platform === "darwin" ? "macos" : opts.platform === "win32" ? "windows" : "linux"
  const buildNum =
    typeof opts.build === "number" && Number.isFinite(opts.build) && opts.build >= 0
      ? Math.floor(opts.build)
      : Math.max(0, Number.parseInt(process.env["OA_BUILD"] ?? "0", 10) || 0)
  const payload: StampedBuildInfo = {
    app: "desktop",
    channel: opts.channel === "dev" ? "dev" : "production",
    version: opts.version,
    build: buildNum,
    commit,
    shortCommit: commit.slice(0, 10),
    builtAt: new Date().toISOString(),
    platform,
    arch: opts.arch
  }
  const targetPath = path.join(resourcesDir, "build-info.json")
  await writeFile(targetPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  return targetPath
}

// Skip /usr/lib/.build-id debuginfo symlinks in RPMs so Electron ELF binaries never collide
// with other Electron apps installed on Fedora/RHEL/openSUSE.
const rpmNoBuildIdLinksFpm = "--rpm-rpmbuild-define=_build_id_links none"

const metainfoFpm = (appId: string) =>
  `${path.join(packageDir, "resources", "linux", "com.openagents.desktop.metainfo.xml")}=/usr/share/metainfo/${appId}.metainfo.xml`

const previewCompressionFpm = (target: "deb" | "rpm") => [`--${target}-compression-level`, "1"]

const APP_IDS: Record<DesktopChannel, string> = {
  dev: "com.openagents.desktop.dev",
  beta: "com.openagents.desktop.beta",
  prod: "com.openagents.desktop"
}

// Strip trailing `.desktop` from the Linux ELF executable name so libappimage's
// `*.desktop` glob at the squashfs root never matches the binary itself.
function linuxExecutableName(appId: string): string {
  return appId.replace(/\.desktop$/, "")
}

export function resolveMacSigningIdentity(
  macOptionsIdentity: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (macOptionsIdentity === null) return null
  const raw =
    (typeof macOptionsIdentity === "string" && macOptionsIdentity.trim()) ||
    (env["CSC_NAME"] ?? "").trim()
  if (!raw) return null
  if (
    raw === "-" ||
    /^[0-9a-fA-F]{40}$/.test(raw) ||
    /^(Developer ID Application|Apple Development|Apple Distribution|3rd Party Mac Developer Application|Mac Developer):/.test(
      raw
    )
  ) {
    return raw
  }
  return `Developer ID Application: ${raw}`
}

export function buildMacSidecarCodesignArgs(
  sidecarPath: string,
  identity: string,
  entitlementsPath: string = path.join(packageDir, "resources", "mac", "entitlements.mac.plist")
): ReadonlyArray<string> {
  const args = [
    "--force",
    "--options",
    "runtime",
    ...(identity === "-" ? [] : ["--timestamp"]),
    "--entitlements",
    entitlementsPath,
    "--sign",
    identity,
    sidecarPath
  ]
  return args
}

export async function signMacPsionicSidecar(
  resourcesDir: string,
  identity: string,
  opts?: {
    readonly entitlementsPath?: string | undefined
    readonly execFileSyncFn?: typeof execFileSync | undefined
  }
): Promise<boolean> {
  const sidecarNames = [
    "psionic-inkling-serve",
    "psionic-ergo-metal",
    "psionic-qwen4-serve",
    "psionic-transcribe-serve",
    "psionic-transcribe-metal",
    "openagents-swarm",
    "openagents-host"
  ] as const
  const entitlementsPath =
    opts?.entitlementsPath ?? path.join(packageDir, "resources", "mac", "entitlements.mac.plist")
  const runExec = opts?.execFileSyncFn ?? execFileSync
  let signedAny = false

  for (const name of sidecarNames) {
    const sidecarPath = path.join(resourcesDir, "psionic", name)
    try {
      await access(sidecarPath)
    } catch {
      continue
    }
    await chmod(sidecarPath, 0o755)
    runExec(
      "codesign",
      [...buildMacSidecarCodesignArgs(sidecarPath, identity, entitlementsPath)],
      { stdio: "inherit" }
    )
    signedAny = true
  }
  return signedAny
}

export function resolvePsionicExtraResources(target: DesktopTarget): Array<{
  from: string
  to: string
  filter: Array<string>
}> {
  return [
    {
      from: `resources/psionic/${target.os}-${target.cpu}`,
      to: "psionic",
      filter: ["**/*"]
    }
  ]
}

function getBase(appId: string, channel: DesktopChannel): Configuration {
  const target = getCurrentTarget()
  const desktopName = `${appId}.desktop`
  const resolvedVersion = resolveDesktopVersion(packageDir)

  return {
    artifactName: "openagents-desktop-${os}-${arch}.${ext}",
    directories: {
      output: "dist",
      buildResources: "resources"
    },
    extraMetadata: { desktopName, version: resolvedVersion },
    files: [
      "out/**/*",
      "!out/**/*.map",
      "resources/icons/**/*",
      // Strip unused cross-platform prebuilds and declaration/source-map bloat for fast ASAR header parse.
      // Also never bundle the ~404 MB proprietary Claude Code CLI optional platform binaries (#14283).
      "!**/node_modules/@anthropic-ai/claude-agent-sdk-*{,/**/*}",
      ...DESKTOP_TARGETS.filter((item) => item.os !== target.os || item.cpu !== target.cpu).map(
        (item) => `!**/node_modules/@lydell/node-pty-${item.os}-${item.cpu}{,/**/*}`
      ),
      "!**/node_modules/**/*.d.{ts,cts,mts}",
      "!**/node_modules/**/*.d.{ts,cts,mts}.map",
      "!**/node_modules/**/*.{js,cjs,mjs}.map"
    ],
    // Unpack target-scoped Psionic native inference sidecar & kernels outside app.asar
    // so the OS can exec() psionic-inkling-serve and read kernel files directly.
    extraResources: resolvePsionicExtraResources(target),
    // Prebuilt native addons (node-pty, parcel/watcher, photon-node, opencode/pty) ship platform binaries;
    // disabling npmRebuild avoids better-sqlite3 failing to compile against Electron 45 V8 headers.
    npmRebuild: false,
    asarUnpack: [
      "**/node_modules/@lydell/node-pty*/**/*",
      "**/node_modules/@parcel/watcher*/**/*",
      "**/node_modules/@ff-labs/fff-*/**/*",
      "**/node_modules/@silvia-odwyer/photon-node/**/*",
      "**/node_modules/@opencode/pty*/**/*"
    ],
    // Mirror OpenCode's Electron security fuses: OS keychain cookie encryption,
    // disable ELECTRON_RUN_AS_NODE, disable --inspect outside beta, and re-sign ad-hoc on Apple Silicon
    // only when not Developer ID signing (Developer ID signing re-signs with hardened runtime).
    electronFuses: {
      enableCookieEncryption: true,
      runAsNode: false,
      enableNodeCliInspectArguments: channel === "beta",
      resetAdHocDarwinSignature: !process.env["CSC_NAME"]
    },
    afterPack: async (context) => {
      const arch = Arch[context.arch]
      if (arch !== "x64" && arch !== "arm64") {
        throw new Error(`Unsupported desktop architecture: ${arch}`)
      }
      if (arch !== target.cpu) {
        throw new Error(`Packaging ${arch} Electron with target ${target.target}`)
      }

      const resources = context.packager.getResourcesDir(context.appOutDir)
      // Embed app-update.yml and build-info.json BEFORE macOS codesign and BEFORE
      // DMG/ZIP/NSIS/AppImage/deb packaging so both electron-updater and #14189 channel
      // identity checks work across all platforms without post-sign bundle mutation.
      await writeAppUpdateYml(resources, channel)
      const version =
        (process.env["OA_VERSION"] ?? "").trim() ||
        context.packager.appInfo?.version ||
        resolvedVersion
      await writeBuildInfoJson(resources, {
        channel,
        version,
        platform: context.electronPlatformName,
        arch
      })
      // Preserve our custom OpenAgents ICNS on macOS so no actool fallback alters the squircle,
      // and Developer ID + Hardened Runtime sign nested Contents/Resources/psionic/psionic-inkling-serve
      // before outer .app bundle sealing and DMG/ZIP/notarization.
      if (context.electronPlatformName === "darwin") {
        await copyFile(
          path.join(packageDir, "resources", "icons", "icon.icns"),
          path.join(resources, "icon.icns")
        )
        const macOpts = (
          context.packager as { platformSpecificBuildOptions?: { identity?: string | null } }
        ).platformSpecificBuildOptions
        const signIdentity = resolveMacSigningIdentity(macOpts?.identity)
        if (signIdentity) {
          await signMacPsionicSidecar(resources, signIdentity)
        }
      }
    },
    mac: {
      category: "public.app-category.developer-tools",
      icon: "resources/icons/icon.icns",
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: "resources/mac/entitlements.mac.plist",
      entitlementsInherit: "resources/mac/entitlements.mac.plist",
      extendInfo: {
        NSMicrophoneUsageDescription: "OpenAgents uses the microphone for optional voice input.",
        NSCameraUsageDescription: "OpenAgents uses the camera only when explicitly requested.",
        NSDocumentsFolderUsageDescription:
          "OpenAgents needs access to Documents when you open a project stored there.",
        NSDesktopFolderUsageDescription:
          "OpenAgents needs access to Desktop when you open a project stored there.",
        NSDownloadsFolderUsageDescription:
          "OpenAgents needs access to Downloads when you open a project stored there.",
        NSNetworkVolumesUsageDescription:
          "OpenAgents needs access to network volumes when you open a project stored there.",
        NSRemovableVolumesUsageDescription:
          "OpenAgents needs access to removable volumes when you open a project stored there.",
        NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac: true
      },
      target: ["dmg", "zip"]
    },
    dmg: {
      icon: "resources/icons/icon.icns"
    },
    protocols: {
      name: "OpenAgents",
      schemes: ["openagents"]
    },
    win: {
      icon: "resources/icons/icon.ico",
      target: ["nsis"],
      verifyUpdateCodeSignature: false
    },
    nsis: {
      include: path.join(packageDir, "resources", "windows", "installer.nsh"),
      oneClick: true,
      perMachine: false,
      installerIcon: "resources/icons/icon.ico",
      installerHeaderIcon: "resources/icons/icon.ico"
    },
    linux: {
      icon: "resources/icons",
      category: "Development",
      executableName: linuxExecutableName(appId),
      syncDesktopName: true,
      desktop: {
        entry: {
          Name: "OpenAgents",
          Comment: "OpenAgents Desktop coding agent",
          StartupWMClass: appId,
          MimeType: "x-scheme-handler/openagents;"
        }
      },
      target: ["AppImage", "deb", "rpm"]
    }
  }
}

export function getConfig(): Configuration {
  const channel = resolveChannel()
  const appId = APP_IDS[channel]
  const base = getBase(appId, channel)

  switch (channel) {
    case "dev":
      return {
        ...base,
        appId,
        productName: "OpenAgents Dev",
        protocols: { name: "OpenAgents Dev", schemes: ["openagents"] },
        publish: getPublishConfig(channel),
        deb: { fpm: [...previewCompressionFpm("deb"), metainfoFpm(appId)] },
        rpm: {
          packageName: "openagents-dev",
          fpm: [rpmNoBuildIdLinksFpm, ...previewCompressionFpm("rpm"), metainfoFpm(appId)]
        }
      }

    case "beta":
      return {
        ...base,
        appId,
        productName: "OpenAgents Beta",
        protocols: { name: "OpenAgents Beta", schemes: ["openagents"] },
        publish: getPublishConfig(channel),
        deb: { fpm: [...previewCompressionFpm("deb"), metainfoFpm(appId)] },
        rpm: {
          packageName: "openagents-beta",
          fpm: [rpmNoBuildIdLinksFpm, ...previewCompressionFpm("rpm"), metainfoFpm(appId)]
        }
      }

    case "prod":
      return {
        ...base,
        appId,
        productName: "OpenAgents",
        protocols: { name: "OpenAgents", schemes: ["openagents"] },
        publish: getPublishConfig(channel),
        deb: { fpm: [metainfoFpm(appId)] },
        rpm: {
          packageName: "openagents",
          fpm: [rpmNoBuildIdLinksFpm, metainfoFpm(appId)]
        }
      }
  }
}

export default getConfig()
