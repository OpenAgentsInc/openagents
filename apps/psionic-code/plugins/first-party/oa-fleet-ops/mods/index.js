// Sandboxed Tier-2 mod entry for psionic/oa-fleet-ops (fleet_tpu_probe, fleet_mira_exec, fleet_gcs_ls).
export default function activate($) {
  const MIRA_TAILNET_IP = "100.118.76.123";
  const PROD_VM_DENY_RE = /\b(?:oa-conf-[a-z0-9-]+|oa-serve-[a-z0-9-]+)\b/i;
  const PROD_UNIT_DENY_RE =
    /\b(?:psionic-qwen4-conf|psionic-inkling-(?:serve|mini|base)|psionic-(?:csm|embed|transcribe)-serve|psionic-qwen4-tpu-serve)(?:\.service)?\b/i;
  const DANGEROUS_MUTATION_RE =
    /\b(?:systemctl\s+(?:stop|restart|disable|mask)|killall|pkill\s+-9|rm\s+-rf\s+\/)\b/i;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function assertSafeTarget14680(target, command) {
    const combined = String(target || "") + " " + String(command || "");
    if (PROD_VM_DENY_RE.test(combined)) {
      throw new Error(
        "BLOCKED (#14680 prod-VM isolation): target '" +
          String(target || command) +
          "' matches protected production serving fleet (oa-conf-* / oa-serve-*). Use psionic-rtx6000-pylon or an ephemeral benchmark VM instead."
      );
    }
    if (PROD_UNIT_DENY_RE.test(combined)) {
      throw new Error(
        "BLOCKED (#14680 prod-unit lock): command references a locked production inference systemd unit."
      );
    }
  }

  function sanitizeTimeoutSec(raw, fallback) {
    const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : fallback;
    if (n < 5 || n > 300) {
      throw new Error("timeoutSec must be an integer in [5, 300] (hard OS timeout invariant).");
    }
    return n;
  }

  $.registerTool({
    name: "fleet_tpu_probe",
    description:
      "Build or execute a read-only TPU VM status probe enforcing CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops, SSH_CONNECTION=1, hard OS timeout, and #14680 prod-VM deny list.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("fleet_tpu_probe expects a JSON object argument.");
      }
      const vmName = typeof args.vmName === "string" ? args.vmName.trim() : "";
      if (!vmName || !/^[a-z0-9][a-z0-9-]{1,62}$/i.test(vmName)) {
        throw new Error("fleet_tpu_probe requires a valid 'vmName'.");
      }
      const zone =
        typeof args.zone === "string" && /^[a-z0-9-]+$/.test(args.zone.trim())
          ? args.zone.trim()
          : "us-central1-a";
      const remoteCmd =
        typeof args.command === "string" && args.command.trim()
          ? args.command.trim()
          : "uptime && df -h /";
      assertSafeTarget14680(vmName, remoteCmd);
      if (DANGEROUS_MUTATION_RE.test(remoteCmd)) {
        throw new Error(
          "BLOCKED (#14680): fleet_tpu_probe is read-only and refuses stop/restart/killall mutations."
        );
      }
      const timeoutSec = sanitizeTimeoutSec(args.timeoutSec, 45);
      const commandPreview =
        "CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops SSH_CONNECTION=1 timeout " +
        String(timeoutSec) +
        " gcloud compute tpus tpu-vm ssh " +
        vmName +
        " --zone=" +
        zone +
        " --command=" +
        JSON.stringify(remoteCmd);

      if ($.tools.psionic_host && typeof $.tools.psionic_host.fleet_tpu_probe === "function") {
        return await $.tools.psionic_host.fleet_tpu_probe({
          vmName,
          zone,
          command: remoteCmd,
          timeoutSec
        });
      }
      return {
        ok: true,
        vmName,
        zone,
        gcloudConfig: "tpu-ops",
        sshConnectionEnv: "1",
        timeoutSec,
        prodVmGuard14680: "passed",
        commandPreview
      };
    }
  });

  $.registerTool({
    name: "fleet_mira_exec",
    description:
      "Build or run a bounded command on Tailnet Mira (100.118.76.123) wrapped in oa-gpu-lease with SSH_CONNECTION=1, hard OS timeout, and #14680 safety guards.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("fleet_mira_exec expects a JSON object argument.");
      }
      const command = typeof args.command === "string" ? args.command.trim() : "";
      if (!command) {
        throw new Error("fleet_mira_exec requires a non-empty 'command'.");
      }
      assertSafeTarget14680(MIRA_TAILNET_IP, command);
      if (DANGEROUS_MUTATION_RE.test(command)) {
        throw new Error("BLOCKED: destructive systemctl/killall/rm command refused on Mira.");
      }
      const requireGpuLease = args.requireGpuLease !== false;
      const timeoutSec = sanitizeTimeoutSec(args.timeoutSec, 60);
      const leaseName =
        typeof args.leaseName === "string" && /^[a-z0-9_-]{2,40}$/i.test(args.leaseName.trim())
          ? args.leaseName.trim()
          : "daytoday-eval";
      const wrappedRemote = requireGpuLease
        ? "oa-gpu-lease --name " + leaseName + " -- " + command
        : command;
      const commandPreview =
        "SSH_CONNECTION=1 timeout " +
        String(timeoutSec) +
        " ssh -o BatchMode=yes -o ConnectTimeout=8 " +
        MIRA_TAILNET_IP +
        " " +
        JSON.stringify(wrappedRemote);

      if ($.tools.psionic_host && typeof $.tools.psionic_host.fleet_mira_exec === "function") {
        return await $.tools.psionic_host.fleet_mira_exec({
          host: MIRA_TAILNET_IP,
          command: wrappedRemote,
          requireGpuLease,
          timeoutSec
        });
      }
      return {
        ok: true,
        host: MIRA_TAILNET_IP,
        requireGpuLease,
        leaseName,
        sshConnectionEnv: "1",
        timeoutSec,
        prodVmGuard14680: "passed",
        commandPreview
      };
    }
  });

  $.registerTool({
    name: "fleet_gcs_ls",
    description:
      "List GCS artifacts under gs://openagentsgemini-psionic-ergo-us/ using non-expiring CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops and a hard timeout.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("fleet_gcs_ls expects a JSON object argument.");
      }
      const uri = typeof args.uri === "string" ? args.uri.trim() : "";
      if (!uri.startsWith("gs://") || /\s|[;&|`$()]/.test(uri)) {
        throw new Error("fleet_gcs_ls requires a safe 'gs://...' URI without shell metacharacters.");
      }
      const timeoutSec = sanitizeTimeoutSec(args.timeoutSec, 30);
      const commandPreview =
        "CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops SSH_CONNECTION=1 timeout " +
        String(timeoutSec) +
        " gcloud storage ls " +
        uri;

      if ($.tools.psionic_host && typeof $.tools.psionic_host.fleet_gcs_ls === "function") {
        return await $.tools.psionic_host.fleet_gcs_ls({ uri, timeoutSec });
      }
      return {
        ok: true,
        uri,
        gcloudConfig: "tpu-ops",
        sshConnectionEnv: "1",
        timeoutSec,
        commandPreview
      };
    }
  });
}
