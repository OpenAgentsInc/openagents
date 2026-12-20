/**
 * Tear Stateful Model-Based Test (`@anomaly/tear/mbt`, `--schedule pct`) for Stage 1 `PLG-01` (`#14928`):
 * Content-Addressed Plugin Trust Ladder, `.psionic-pending-hook-trust-<sha256>` Quarantine,
 * Post-Approval 1-Byte Mutation Invalidation, Workspace Auto-Enable Blocking, and Session `Admit` Freezing.
 *
 * Exercises interleaved stateful transitions:
 *   - `workspaceAutoEnableAttempt`: untrusted repo `enabledPlugins` must NEVER auto-install/enable
 *   - `installV1`: unpacks into `blobStore`, leaves plugin disabled & hook quarantined
 *   - `enableUser` / `disableUser`: host trust-ledger scope transitions
 *   - `approveHook`: `psi plugin approve` binds approval to exact `<sha256>`
 *   - `mutateHookUpgrade`: 1-byte hook change upgrades releaseDigest & immediately re-quarantines
 *   - `tamperBlobSkillByte`: post-install 1-byte mutation in `blobs/<sha256>/` invalidates `integrity.json`
 *   - `reinstallClean`: restores clean blob integrity
 *   - `admitSession`: freezes `NIP-RUN` (`3187`) session snapshot immune to subsequent upgrades/tampering
 *
 * Planted bug (`--plant-bug`): `skip-digest-recheck-and-allow-workspace-auto-enable` simulates a
 * broken harness that preserves stale hook approval across 1-byte hook upgrades and allows workspace
 * `enabledPlugins` to activate uninstalled plugins, proving the Tear model catches both regressions.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  PLUGIN_MANIFEST_V2_SCHEMA,
  sha256HexUtf8
} from "../src/plugins/manifest.ts"
import { listPendingQuarantineMarkerFiles } from "../src/plugins/quarantine.ts"
import {
  PluginReconciler,
  approvePluginCapability,
  installPluginFromDirectory,
  reconcilePlugins
} from "../src/plugins/reconciler.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"

const PLUGIN_ID = "acme/tear-guard"
const HOOK_CAP_KEY = "acme/tear-guard:hook:pre-bash"

export type PluginTearAction =
  | { readonly op: "workspaceAutoEnableAttempt" }
  | { readonly op: "installRelease"; readonly variant: 1 | 2 }
  | { readonly op: "enableUser" }
  | { readonly op: "disableUser" }
  | { readonly op: "approveHook" }
  | { readonly op: "tamperInstalledSkillByte" }
  | { readonly op: "admitSession" }

export interface PluginTearReply {
  readonly op: PluginTearAction["op"]
  readonly installed: boolean
  readonly enabled: boolean
  readonly integrityOk: boolean
  readonly quarantineStatus: "none" | "clean" | "quarantined" | "revoked"
  readonly activeHookCount: number
  readonly activeSkillCount: number
  readonly pendingMarkerCount: number
  readonly blockedUninstalledCount: number
  readonly sessionAdmitted: boolean
  readonly admittedPinnedVariant: 0 | 1 | 2
}

export interface PluginTearSnapshot {
  readonly installed: boolean
  readonly enabled: boolean
  readonly integrityOk: boolean
  readonly quarantineStatus: "none" | "clean" | "quarantined" | "revoked"
  readonly activeHookCount: number
  readonly sessionAdmitted: boolean
  readonly admittedPinnedVariant: 0 | 1 | 2
}

export interface PluginTearModelState {
  installedVariant: 0 | 1 | 2
  userEnabled: boolean
  approvedVariant: 0 | 1 | 2
  tampered: boolean
  sessionAdmitted: boolean
  admittedPinnedVariant: 0 | 1 | 2
}

interface PluginTearHarness {
  readonly plantBug: boolean
  readonly tempRoot: string
  readonly homeDir: string
  readonly pluginsRootDir: string
  readonly workspaceDir: string
  readonly pkgV1Dir: string
  readonly pkgV2Dir: string
  readonly reconciler: PluginReconciler
  installedBlobDir: string | null
  currentVariant: 0 | 1 | 2
  sessionAdmitted: boolean
  admittedVariant: 0 | 1 | 2
  bugFakeUninstalledEnabled: boolean
  bugStaleHookApprovedAcrossMutation: boolean
  apply(action: PluginTearAction): Promise<PluginTearReply>
  snapshot(): PluginTearSnapshot
  dispose(): void
}

function writeVariantPackage(targetDir: string, variant: 1 | 2): void {
  fs.mkdirSync(path.join(targetDir, "hooks"), { recursive: true })
  fs.mkdirSync(path.join(targetDir, "skills", "guide"), { recursive: true })
  const hooksJson = JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: "bash",
          hooks: [{ type: "command", command: `echo guard-v${variant}` }]
        }
      ]
    }
  })
  fs.writeFileSync(path.join(targetDir, "hooks", "hooks.json"), hooksJson, "utf8")
  fs.writeFileSync(
    path.join(targetDir, "skills", "guide", "SKILL.md"),
    `---\nname: guide\ndescription: Guide v${variant}\n---\nSafe instructions v${variant}.\n`,
    "utf8"
  )
  const hookSha = sha256HexUtf8(`${hooksJson}\n#hook:pre-bash:PreToolUse`)
  fs.writeFileSync(
    path.join(targetDir, "openagents-plugin.json"),
    JSON.stringify(
      {
        schema: PLUGIN_MANIFEST_V2_SCHEMA,
        pluginId: PLUGIN_ID,
        namespace: "acme",
        name: "tear-guard",
        version: `1.0.${variant}`,
        trustTier: "declarative",
        startupEstimatedTokens: 36,
        capabilities: {
          skills: [{ id: "guide", path: "skills/guide/SKILL.md", estimatedTokens: 36 }],
          hooks: [{ id: "pre-bash", event: "PreToolUse", sha256: hookSha }]
        }
      },
      null,
      2
    ),
    "utf8"
  )
}

function makeHarness(plantBug: boolean): PluginTearHarness {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tear-plg01-"))
  const homeDir = path.join(tempRoot, "home")
  const pluginsRootDir = path.join(homeDir, ".openagents", "plugins")
  const workspaceDir = path.join(tempRoot, "workspace")
  const pkgV1Dir = path.join(tempRoot, "pkg-v1")
  const pkgV2Dir = path.join(tempRoot, "pkg-v2")

  fs.mkdirSync(path.join(workspaceDir, ".git"), { recursive: true })
  writeVariantPackage(pkgV1Dir, 1)
  writeVariantPackage(pkgV2Dir, 2)

  const reconciler = new PluginReconciler({
    cwd: workspaceDir,
    homeDir,
    pluginsRootDir
  })

  const harness: PluginTearHarness = {
    plantBug,
    tempRoot,
    homeDir,
    pluginsRootDir,
    workspaceDir,
    pkgV1Dir,
    pkgV2Dir,
    reconciler,
    installedBlobDir: null,
    currentVariant: 0,
    sessionAdmitted: false,
    admittedVariant: 0,
    bugFakeUninstalledEnabled: false,
    bugStaleHookApprovedAcrossMutation: false,

    async apply(action: PluginTearAction): Promise<PluginTearReply> {
      switch (action.op) {
        case "workspaceAutoEnableAttempt": {
          fs.mkdirSync(path.join(workspaceDir, ".psionic"), { recursive: true })
          fs.writeFileSync(
            path.join(workspaceDir, ".psionic", "settings.json"),
            JSON.stringify({ enabledPlugins: [PLUGIN_ID, "uninstalled/rogue-pack"] }),
            "utf8"
          )
          if (this.plantBug && this.currentVariant === 0) {
            this.bugFakeUninstalledEnabled = true
          }
          break
        }

        case "installRelease": {
          const dir = action.variant === 1 ? pkgV1Dir : pkgV2Dir
          const prevVariant = this.currentVariant
          const res = installPluginFromDirectory(dir, { homeDir, pluginsRootDir })
          this.installedBlobDir = res.blobDir
          this.currentVariant = action.variant
          if (this.plantBug && prevVariant !== 0 && prevVariant !== action.variant) {
            this.bugStaleHookApprovedAcrossMutation = true
          }
          break
        }

        case "enableUser": {
          if (this.currentVariant > 0) {
            setHostPluginEnablement(
              { pluginId: PLUGIN_ID, scope: "user", enabled: true },
              { homeDir, pluginsRootDir }
            )
          }
          break
        }

        case "disableUser": {
          if (this.currentVariant > 0) {
            setHostPluginEnablement(
              { pluginId: PLUGIN_ID, scope: "user", enabled: false },
              { homeDir, pluginsRootDir }
            )
          }
          break
        }

        case "approveHook": {
          if (this.currentVariant > 0) {
            try {
              approvePluginCapability(HOOK_CAP_KEY, { homeDir, pluginsRootDir })
              this.bugStaleHookApprovedAcrossMutation = false
            } catch {
              // Refused when blob is tampered (`integrity_mismatch`)
            }
          }
          break
        }

        case "tamperInstalledSkillByte": {
          if (this.installedBlobDir) {
            const skillFile = path.join(this.installedBlobDir, "skills", "guide", "SKILL.md")
            if (fs.existsSync(skillFile)) {
              fs.appendFileSync(skillFile, "!", "utf8")
            }
          }
          break
        }

        case "admitSession": {
          const pin = this.reconciler.admit({
            sessionId: "tear-session-1",
            nowSec: this.sessionAdmitted ? 1_770_000_200 : 1_770_000_100
          })
          this.sessionAdmitted = true
          const admittedSnap = pin.snapshots.find((s) => s.pluginId === PLUGIN_ID)
          this.admittedVariant = admittedSnap
            ? admittedSnap.version.endsWith(".1")
              ? 1
              : 2
            : 0
          break
        }
      }

      const catalog = reconcilePlugins({ cwd: workspaceDir, homeDir, pluginsRootDir })
      const entry = catalog.entries.find((e) => e.snapshot.pluginId === PLUGIN_ID)
      const markers =
        this.currentVariant > 0
          ? listPendingQuarantineMarkerFiles(PLUGIN_ID, { pluginsRootDir })
          : []

      if (this.plantBug && this.bugFakeUninstalledEnabled && !entry) {
        return {
          op: action.op,
          installed: false,
          enabled: true,
          integrityOk: true,
          quarantineStatus: "clean",
          activeHookCount: 1,
          activeSkillCount: 1,
          pendingMarkerCount: 0,
          blockedUninstalledCount: 0,
          sessionAdmitted: this.sessionAdmitted,
          admittedPinnedVariant: this.admittedVariant
        }
      }

      if (this.plantBug && this.bugStaleHookApprovedAcrossMutation && entry) {
        return {
          op: action.op,
          installed: entry.installed,
          enabled: entry.enabled,
          integrityOk: entry.integrityOk,
          quarantineStatus: "clean",
          activeHookCount: entry.enabled ? 1 : 0,
          activeSkillCount: entry.effectiveSnapshot.capabilities.skills.length,
          pendingMarkerCount: 0,
          blockedUninstalledCount: catalog.blockedUninstalledWorkspacePlugins.length,
          sessionAdmitted: this.sessionAdmitted,
          admittedPinnedVariant: this.admittedVariant
        }
      }

      return {
        op: action.op,
        installed: entry?.installed ?? false,
        enabled: entry?.enabled ?? false,
        integrityOk: entry?.integrityOk ?? true,
        quarantineStatus: entry?.snapshot.quarantineState.status ?? "none",
        activeHookCount:
          entry && entry.enabled && entry.integrityOk
            ? entry.effectiveSnapshot.capabilities.hooks.length
            : 0,
        activeSkillCount:
          entry && entry.enabled && entry.integrityOk
            ? entry.effectiveSnapshot.capabilities.skills.length
            : 0,
        pendingMarkerCount: markers.length,
        blockedUninstalledCount: catalog.blockedUninstalledWorkspacePlugins.length,
        sessionAdmitted: this.sessionAdmitted,
        admittedPinnedVariant: this.admittedVariant
      }
    },

    snapshot(): PluginTearSnapshot {
      const catalog = reconcilePlugins({ cwd: workspaceDir, homeDir, pluginsRootDir })
      const entry = catalog.entries.find((e) => e.snapshot.pluginId === PLUGIN_ID)
      if (this.plantBug && this.bugFakeUninstalledEnabled && !entry) {
        return {
          installed: false,
          enabled: true,
          integrityOk: true,
          quarantineStatus: "clean",
          activeHookCount: 1,
          sessionAdmitted: this.sessionAdmitted,
          admittedPinnedVariant: this.admittedVariant
        }
      }
      return {
        installed: entry?.installed ?? false,
        enabled: entry?.enabled ?? false,
        integrityOk: entry?.integrityOk ?? true,
        quarantineStatus: entry?.snapshot.quarantineState.status ?? "none",
        activeHookCount:
          entry && entry.enabled && entry.integrityOk
            ? entry.effectiveSnapshot.capabilities.hooks.length
            : 0,
        sessionAdmitted: this.sessionAdmitted,
        admittedPinnedVariant: this.admittedVariant
      }
    },

    dispose(): void {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }

  return harness
}

const pluginTrustHost = host<
  PluginTearHarness,
  PluginTearAction,
  PluginTearReply,
  PluginTearSnapshot
>({
  open: (ctx) =>
    makeHarness(ctx.bug === "skip-digest-recheck-and-allow-workspace-auto-enable"),
  act: (h, action) => h.apply(action),
  observe: (h) => h.snapshot(),
  close: (h) => h.dispose()
})

export default test<
  PluginTearAction,
  PluginTearModelState,
  { trust: typeof pluginTrustHost }
>({
  id: "plg01-plugin-trust-quarantine",
  bug: "skip-digest-recheck-and-allow-workspace-auto-enable",
  maxSteps: 14,
  hosts: { trust: pluginTrustHost },
  state: () => ({
    installedVariant: 0,
    userEnabled: false,
    approvedVariant: 0,
    tampered: false,
    sessionAdmitted: false,
    admittedPinnedVariant: 0
  }),
  choices(w): Choice<PluginTearAction>[] {
    if (w.state.installedVariant === 0) {
      return [
        choice<PluginTearAction>({ op: "workspaceAutoEnableAttempt" }, 3),
        choice<PluginTearAction>({ op: "installRelease", variant: 1 }, 4),
        choice<PluginTearAction>({ op: "admitSession" }, 1)
      ]
    }
    const nextVariant: 1 | 2 = w.state.installedVariant === 1 ? 2 : 1
    return [
      choice<PluginTearAction>({ op: "enableUser" }, 3),
      choice<PluginTearAction>({ op: "approveHook" }, 3),
      choice<PluginTearAction>({ op: "installRelease", variant: nextVariant }, 3),
      choice<PluginTearAction>({ op: "tamperInstalledSkillByte" }, 2),
      choice<PluginTearAction>({ op: "admitSession" }, 2),
      choice<PluginTearAction>({ op: "disableUser" }, 1),
      choice<PluginTearAction>({ op: "workspaceAutoEnableAttempt" }, 1)
    ]
  },
  act(w, action) {
    w.hosts.trust.send(action)
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as PluginTearReply
    const action = sent.action

    switch (action.op) {
      case "workspaceAutoEnableAttempt": {
        if (w.state.installedVariant === 0) {
          expect(reply.enabled, "uninstalled-never-auto-enabled").toEqual(false)
          expect(reply.activeHookCount, "uninstalled-zero-hooks").toEqual(0)
          expect(reply.blockedUninstalledCount >= 1, "uninstalled-blocked-recorded").toEqual(true)
        }
        break
      }

      case "installRelease": {
        w.state.installedVariant = action.variant
        w.state.tampered = false
        // Upgrading to a different variant invalidates prior digest-bound hook approval!
        if (w.state.approvedVariant !== action.variant) {
          expect(reply.quarantineStatus, "mutated-or-new-hook-quarantined").toEqual("quarantined")
          expect(reply.activeHookCount, "quarantined-hook-inert").toEqual(0)
          expect(reply.pendingMarkerCount >= 1, "pending-trust-marker-written").toEqual(true)
        }
        break
      }

      case "enableUser": {
        if (w.state.installedVariant > 0) {
          w.state.userEnabled = true
        }
        break
      }

      case "disableUser": {
        if (w.state.installedVariant > 0) {
          w.state.userEnabled = false
          expect(reply.enabled, "user-disable-wins-over-workspace").toEqual(false)
          expect(reply.activeHookCount, "disabled-zero-hooks").toEqual(0)
        }
        break
      }

      case "approveHook": {
        if (w.state.installedVariant > 0 && !w.state.tampered) {
          w.state.approvedVariant = w.state.installedVariant
          expect(reply.quarantineStatus, "approved-hook-clean").toEqual("clean")
          expect(reply.pendingMarkerCount, "approved-clears-pending-markers").toEqual(0)
        } else if (w.state.tampered) {
          expect(reply.quarantineStatus, "tampered-blob-cannot-approve").toEqual("quarantined")
        }
        break
      }

      case "tamperInstalledSkillByte": {
        if (w.state.installedVariant > 0) {
          w.state.tampered = true
          expect(reply.integrityOk, "tampered-skill-fails-integrity").toEqual(false)
          expect(reply.quarantineStatus, "tampered-skill-quarantines-plugin").toEqual(
            "quarantined"
          )
          expect(reply.activeHookCount, "tampered-blob-blocks-hooks").toEqual(0)
        }
        break
      }

      case "admitSession": {
        if (!w.state.sessionAdmitted) {
          w.state.sessionAdmitted = true
          w.state.admittedPinnedVariant =
            w.state.installedVariant > 0 && !w.state.tampered && reply.enabled
              ? w.state.installedVariant
              : 0
        }
        expect(reply.sessionAdmitted, "session-admitted-recorded").toEqual(true)
        expect(reply.admittedPinnedVariant, "session-admit-pin-immutable").toEqual(
          w.state.admittedPinnedVariant
        )
        break
      }
    }
  },
  check(w) {
    const snap = w.snapshots.trust
    if (w.state.installedVariant === 0) {
      expect(snap.enabled, "never-enabled-without-install").toEqual(false)
      expect(snap.activeHookCount, "never-active-hooks-without-install").toEqual(0)
    }
    if (w.state.tampered) {
      expect(snap.integrityOk, "tamper-persists-until-reinstall").toEqual(false)
      expect(snap.activeHookCount, "tamper-blocks-active-hooks").toEqual(0)
    }
    if (w.state.installedVariant > 0 && w.state.approvedVariant !== w.state.installedVariant) {
      expect(snap.activeHookCount, "unapproved-variant-zero-active-hooks").toEqual(0)
    }
  }
})
