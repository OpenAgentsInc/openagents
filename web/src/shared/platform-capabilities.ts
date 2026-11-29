import { Schema } from "effect"
import type { DesktopHostState, DesktopOS } from "./desktop-bridge.ts"

export const PlatformSurface = Schema.Literals(["web", "desktop", "mobile"])
export type PlatformSurface = typeof PlatformSurface.Type

export const PlatformOS = Schema.Literals([
  "macos",
  "linux",
  "windows",
  "ios",
  "android",
  "web"
])
export type PlatformOS = typeof PlatformOS.Type

export const LocalPlatformCapabilities = Schema.Struct({
  localOaWorker: Schema.Boolean,
  localWorktrees: Schema.Boolean,
  localFilesystem: Schema.Boolean,
  psionic: Schema.Boolean,
  openInEditor: Schema.Boolean,
  ptyTerminal: Schema.Boolean,
  nativeDesktopBridge: Schema.Boolean,
  nativeWindowChrome: Schema.Boolean,
  offlineLocalChat: Schema.Boolean,
  nativeMobileBridge: Schema.Boolean,
  haptics: Schema.Boolean,
  nativeExternalLinks: Schema.Boolean
})
export type LocalPlatformCapabilities = typeof LocalPlatformCapabilities.Type

export const CloudPlatformCapabilities = Schema.Struct({
  projectsV2: Schema.Boolean,
  teams: Schema.Boolean,
  environments: Schema.Boolean,
  cloudSandboxes: Schema.Boolean,
  remoteDesktopHosts: Schema.Boolean,
  convexRealtimeSync: Schema.Boolean,
  cloudControlPlane: Schema.Boolean,
  providerAccounts: Schema.Boolean
})
export type CloudPlatformCapabilities = typeof CloudPlatformCapabilities.Type

export const PlatformCapabilitiesInfo = Schema.Struct({
  surface: PlatformSurface,
  os: PlatformOS,
  appVersion: Schema.String,
  local: LocalPlatformCapabilities,
  cloud: CloudPlatformCapabilities
})
export type PlatformCapabilitiesInfo = typeof PlatformCapabilitiesInfo.Type

export interface PlatformCapabilitiesOverrides {
  readonly os?: PlatformOS | undefined
  readonly appVersion?: string | undefined
  readonly local?: Partial<LocalPlatformCapabilities> | undefined
  readonly cloud?: Partial<CloudPlatformCapabilities> | undefined
}

export const ALL_CLOUD_CAPABILITIES: CloudPlatformCapabilities = {
  projectsV2: true,
  teams: true,
  environments: true,
  cloudSandboxes: true,
  remoteDesktopHosts: true,
  convexRealtimeSync: true,
  cloudControlPlane: true,
  providerAccounts: true
}

const NO_LOCAL_CAPABILITIES: LocalPlatformCapabilities = {
  localOaWorker: false,
  localWorktrees: false,
  localFilesystem: false,
  psionic: false,
  openInEditor: false,
  ptyTerminal: false,
  nativeDesktopBridge: false,
  nativeWindowChrome: false,
  offlineLocalChat: false,
  nativeMobileBridge: false,
  haptics: false,
  nativeExternalLinks: false
}

export const makeWebCapabilities = (
  overrides?: PlatformCapabilitiesOverrides
): PlatformCapabilitiesInfo => ({
  surface: "web",
  os: overrides?.os ?? "web",
  appVersion: overrides?.appVersion ?? "web",
  local: {
    ...NO_LOCAL_CAPABILITIES,
    ...overrides?.local
  },
  cloud: {
    ...ALL_CLOUD_CAPABILITIES,
    ...overrides?.cloud
  }
})

export const makeSsrCapabilities = (
  overrides?: PlatformCapabilitiesOverrides
): PlatformCapabilitiesInfo => ({
  surface: "web",
  os: overrides?.os ?? "web",
  appVersion: overrides?.appVersion ?? "ssr",
  local: {
    ...NO_LOCAL_CAPABILITIES,
    ...overrides?.local
  },
  cloud: {
    ...ALL_CLOUD_CAPABILITIES,
    ...overrides?.cloud
  }
})

export const makeDesktopCapabilities = (
  meta?: {
    readonly os?: DesktopOS | undefined
    readonly appVersion?: string | undefined
  } | null,
  overrides?: PlatformCapabilitiesOverrides
): PlatformCapabilitiesInfo => ({
  surface: "desktop",
  os: overrides?.os ?? meta?.os ?? "macos",
  appVersion: overrides?.appVersion ?? meta?.appVersion ?? "desktop",
  local: {
    localOaWorker: true,
    localWorktrees: true,
    localFilesystem: true,
    psionic: true,
    openInEditor: true,
    ptyTerminal: true,
    nativeDesktopBridge: true,
    nativeWindowChrome: true,
    offlineLocalChat: true,
    nativeMobileBridge: false,
    haptics: false,
    nativeExternalLinks: true,
    ...overrides?.local
  },
  cloud: {
    ...ALL_CLOUD_CAPABILITIES,
    ...overrides?.cloud
  }
})

export const makeMobileCapabilities = (
  meta?: {
    readonly os?: "ios" | "android" | undefined
    readonly appVersion?: string | undefined
  } | null,
  overrides?: PlatformCapabilitiesOverrides
): PlatformCapabilitiesInfo => ({
  surface: "mobile",
  os: overrides?.os ?? meta?.os ?? "ios",
  appVersion: overrides?.appVersion ?? meta?.appVersion ?? "mobile",
  local: {
    localOaWorker: false,
    localWorktrees: false,
    localFilesystem: false,
    psionic: false,
    openInEditor: false,
    ptyTerminal: false,
    nativeDesktopBridge: false,
    nativeWindowChrome: false,
    offlineLocalChat: false,
    nativeMobileBridge: true,
    haptics: true,
    nativeExternalLinks: true,
    ...overrides?.local
  },
  cloud: {
    ...ALL_CLOUD_CAPABILITIES,
    ...overrides?.cloud
  }
})

/**
 * Refines OS, version, and local workstation capability flags from a live
 * `DesktopHostState` payload while unconditionally keeping all cloud control-plane
 * capabilities enabled (Projects v2, Teams, Environments, Convex sync, etc.).
 */
export const mergeDesktopHostCapabilities = (
  base: PlatformCapabilitiesInfo,
  host: DesktopHostState | null
): PlatformCapabilitiesInfo => {
  if (host === null) return base
  return {
    surface: "desktop",
    os: host.os,
    appVersion: host.appVersion,
    local: {
      localOaWorker: host.capabilities.localCodingAgents,
      localWorktrees: host.capabilities.gitWorktreesAndDiff,
      localFilesystem: host.capabilities.localFilesystem,
      psionic: host.capabilities.psionicLocalModels === true,
      openInEditor: host.capabilities.localFilesystem,
      ptyTerminal: base.local.ptyTerminal || host.capabilities.localCodingAgents,
      nativeDesktopBridge: true,
      nativeWindowChrome: host.capabilities.nativeWindowChrome,
      offlineLocalChat: true,
      nativeMobileBridge: false,
      haptics: false,
      nativeExternalLinks: true
    },
    cloud: {
      ...ALL_CLOUD_CAPABILITIES
    }
  }
}
