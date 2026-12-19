/**
 * Process-lifetime `--parent-pid <process.pid>` refcount for local Psionic sidecars
 * spawned by `psionic-code acp` and `PsionicDaemonServer`, while keeping standalone
 * interactive `psionic-code` TUI sessions detached by default so `:8093` stays warm.
 */
let activeParentProcessBindingCount = 0

export function acquireLocalPsionicParentBinding(): () => void {
  activeParentProcessBindingCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    activeParentProcessBindingCount = Math.max(0, activeParentProcessBindingCount - 1)
  }
}

export function isLocalPsionicParentBindingActive(): boolean {
  return activeParentProcessBindingCount > 0
}
