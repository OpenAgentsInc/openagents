// Firm reason: 6 (Offline-first Local Environments provider for Two-Track Local parity #14461 Wave T3).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type LocalEnvironmentKind = "host_mac" | "local_microvm" | "local_docker" | "tailnet_peer"

export interface LocalEnvironmentEntry {
  readonly id: string
  readonly name: string
  readonly kind: LocalEnvironmentKind
  readonly status: "ready" | "available" | "offline"
  readonly track: "local"
  readonly costUsd: 0
  readonly endpoint?: string | undefined
  readonly detail?: string | undefined
}

export interface LocalEnvironmentProbeOptions {
  readonly homeDir?: string | undefined
  readonly dockerSocketPaths?: ReadonlyArray<string> | undefined
  readonly peerRegistryPath?: string | undefined
}

/**
 * Discovers Local-track execution environments without touching any cloud control plane:
 *  1. This machine (always `ready`, `$0.00`).
 *  2. Local Cowork Micro-VM image (if staged under `~/.openagents/cowork/` or `~/.openagents/vm/`).
 *  3. Local Docker daemon socket (if present locally).
 *  4. Directly paired LAN/Tailnet peers (from `~/.openagents/peers.json`, if present).
 */
export function discoverLocalEnvironments(
  opts?: LocalEnvironmentProbeOptions
): ReadonlyArray<LocalEnvironmentEntry> {
  const home = opts?.homeDir ?? os.homedir()
  const hostLabel = os.platform() === "darwin" ? "This Mac" : `This Host (${os.hostname()})`
  const entries: Array<LocalEnvironmentEntry> = [
    {
      id: "local-host",
      name: hostLabel,
      kind: "host_mac",
      status: "ready",
      track: "local",
      costUsd: 0,
      detail: `${os.arch()} · ${os.cpus().length} cores`
    }
  ]

  const vmDirs = [
    path.join(home, ".openagents", "cowork"),
    path.join(home, ".openagents", "vm")
  ]
  const vmPresent = vmDirs.some((dir) => {
    try {
      return fs.existsSync(dir) && fs.readdirSync(dir).length > 0
    } catch {
      return false
    }
  })
  entries.push({
    id: "local-microvm",
    name: "Local Micro-VM",
    kind: "local_microvm",
    status: vmPresent ? "ready" : "available",
    track: "local",
    costUsd: 0,
    detail: vmPresent ? "Staged locally" : "Runs on-device when enabled"
  })

  const dockerSockets = opts?.dockerSocketPaths ?? [
    "/var/run/docker.sock",
    path.join(home, ".docker", "run", "docker.sock"),
    path.join(home, ".orbstack", "run", "docker.sock")
  ]
  const activeDocker = dockerSockets.find((sock) => {
    try {
      return fs.existsSync(sock)
    } catch {
      return false
    }
  })
  if (activeDocker) {
    entries.push({
      id: "local-docker",
      name: "Local Docker",
      kind: "local_docker",
      status: "ready",
      track: "local",
      costUsd: 0,
      endpoint: activeDocker
    })
  }

  const peerFile = opts?.peerRegistryPath ?? path.join(home, ".openagents", "peers.json")
  try {
    if (fs.existsSync(peerFile)) {
      const parsed = JSON.parse(fs.readFileSync(peerFile, "utf8")) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item !== "object" || item === null) continue
          const rec = item as Record<string, unknown>
          const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
          const name = typeof rec["name"] === "string" ? rec["name"].trim() : ""
          const endpoint = typeof rec["endpoint"] === "string" ? rec["endpoint"].trim() : ""
          if (!id || !name) continue
          entries.push({
            id: `peer-${id}`,
            name,
            kind: "tailnet_peer",
            status: rec["online"] === true ? "ready" : "offline",
            track: "local",
            costUsd: 0,
            ...(endpoint ? { endpoint } : {})
          })
        }
      }
    }
  } catch {
    // Malformed peer registry never blocks local host discovery.
  }

  return entries
}
