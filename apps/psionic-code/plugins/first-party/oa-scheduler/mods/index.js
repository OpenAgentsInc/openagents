// Sandboxed Tier-2 mod entry for psionic/oa-scheduler (cron_create, cron_list, cron_delete, sleep).
export default function activate($) {
  const MAX_SLEEP_SECONDS = 3600;
  const CRON_MACROS = {
    "@hourly": "0 * * * *",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@weekly": "0 0 * * 0",
    "@monthly": "0 0 1 * *",
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *"
  };

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function validateCronExpression(raw) {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new Error("cron_create requires a non-empty 5-field cron 'expression'.");
    }
    const clean = raw.trim();
    const expanded = CRON_MACROS[clean.toLowerCase()] || clean;
    const fields = expanded.split(/\s+/);
    if (fields.length !== 5) {
      throw new Error("Invalid cron expression '" + clean + "': expected 5 fields (minute hour dom month dow).");
    }
    const bounds = [
      [0, 59],
      [0, 23],
      [1, 31],
      [1, 12],
      [0, 7]
    ];
    for (let i = 0; i < 5; i += 1) {
      const f = fields[i];
      const [lo, hi] = bounds[i];
      for (const part of f.split(",")) {
        const stepSplit = part.split("/");
        if (stepSplit.length > 2) throw new Error("Invalid cron step syntax in '" + clean + "'.");
        if (stepSplit.length === 2) {
          const step = Number.parseInt(stepSplit[1], 10);
          if (!/^\d+$/.test(stepSplit[1]) || step <= 0) {
            throw new Error("Invalid cron step value in '" + clean + "'.");
          }
        }
        const rangePart = stepSplit[0];
        if (rangePart === "*") continue;
        const rangeSplit = rangePart.split("-");
        if (rangeSplit.length === 1) {
          if (!/^\d+$/.test(rangeSplit[0])) throw new Error("Invalid cron token '" + part + "'.");
          const v = Number.parseInt(rangeSplit[0], 10);
          if (v < lo || v > hi) throw new Error("Cron field out of range in '" + clean + "'.");
        } else if (rangeSplit.length === 2) {
          if (!/^\d+$/.test(rangeSplit[0]) || !/^\d+$/.test(rangeSplit[1])) {
            throw new Error("Invalid cron range '" + part + "'.");
          }
          const a = Number.parseInt(rangeSplit[0], 10);
          const b = Number.parseInt(rangeSplit[1], 10);
          if (a < lo || b > hi || a > b) throw new Error("Cron range out of bounds in '" + clean + "'.");
        } else {
          throw new Error("Invalid cron field '" + part + "'.");
        }
      }
    }
    return { clean, expanded };
  }

  $.registerTool({
    name: "cron_create",
    description:
      "Schedule a 5-field cron task (session or durable scope) with deterministic jitter ceiling.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cron_create expects a JSON object argument.");
      const rawExpr = args.expression ?? args.cron ?? args.schedule;
      const { clean, expanded } = validateCronExpression(rawExpr);
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt) {
        throw new Error("cron_create requires a non-empty 'prompt'.");
      }
      const scope = args.scope === undefined ? "session" : args.scope;
      if (scope !== "session" && scope !== "durable") {
        throw new Error("cron_create 'scope' must be 'session' or 'durable'.");
      }
      const gateCmd = args.gateCommand ?? args.gate_command;
      const gateTo = args.gateTimeoutMs ?? args.gate_timeout_ms;
      if ($.tools.psionic_host && typeof $.tools.psionic_host.cron_create === "function") {
        return await $.tools.psionic_host.cron_create({
          expression: clean,
          prompt,
          scope,
          ...(typeof args.label === "string" ? { label: args.label } : {}),
          ...(typeof gateCmd === "string" && gateCmd.trim() ? { gateCommand: gateCmd.trim() } : {}),
          ...(typeof gateTo === "number" ? { gateTimeoutMs: gateTo } : {}),
          ...(typeof (args.maxJitterMs ?? args.max_jitter_ms) === "number"
            ? { maxJitterMs: args.maxJitterMs ?? args.max_jitter_ms }
            : {})
        });
      }
      return {
        ok: true,
        task: {
          id: "cron_validated",
          expression: clean,
          expandedExpression: expanded,
          prompt,
          scope,
          ...(typeof args.label === "string" ? { label: args.label } : {}),
          ...(typeof gateCmd === "string" && gateCmd.trim() ? { gateCommand: gateCmd.trim() } : {}),
          ...(typeof gateTo === "number" ? { gateTimeoutMs: gateTo } : {})
        }
      };
    }
  });

  $.registerTool({
    name: "cron_list",
    description: "List scheduled session and durable cron tasks along with missed startup schedules.",
    execute: async (args) => {
      const obj = isPlain(args) ? args : {};
      const scope = obj.scope;
      if (scope !== undefined && scope !== "session" && scope !== "durable") {
        throw new Error("cron_list 'scope' must be 'session' or 'durable'.");
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.cron_list === "function") {
        return await $.tools.psionic_host.cron_list(scope ? { scope } : {});
      }
      const inlineTasks = Array.isArray(obj.inlineTasks) ? obj.inlineTasks : [];
      return {
        ok: true,
        scope: scope || "all",
        count: inlineTasks.length,
        tasks: inlineTasks
      };
    }
  });

  $.registerTool({
    name: "cron_delete",
    description: "Delete a scheduled session or durable cron task by ID.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cron_delete expects a JSON object argument.");
      const rawId = args.id ?? args.taskId ?? args.task_id;
      const id = typeof rawId === "string" ? rawId.trim() : "";
      if (!id) {
        throw new Error("cron_delete requires a non-empty 'id'.");
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.cron_delete === "function") {
        return await $.tools.psionic_host.cron_delete({ id });
      }
      return {
        ok: true,
        deletedId: id
      };
    }
  });

  $.registerTool({
    name: "sleep",
    description:
      "Interruptible zero-process sleep up to 3600 seconds (wakes immediately on AbortSignal, user input, or task_notification).",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("sleep expects a JSON object argument.");
      const seconds = args.seconds;
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
        throw new Error("sleep requires a positive finite number 'seconds'.");
      }
      const maxSecs =
        typeof args.maxSleepSeconds === "number" && Number.isFinite(args.maxSleepSeconds) && args.maxSleepSeconds > 0
          ? args.maxSleepSeconds
          : MAX_SLEEP_SECONDS;
      if (seconds > maxSecs) {
        throw new Error("sleep 'seconds' exceeds maximum (" + String(maxSecs) + "s).");
      }
      const reason = typeof args.reason === "string" && args.reason.trim() ? args.reason.trim() : undefined;
      if ($.tools.psionic_host && typeof $.tools.psionic_host.sleep === "function") {
        return await $.tools.psionic_host.sleep({
          seconds,
          ...(reason ? { reason } : {}),
          ...(typeof args.sleepCallId === "string" ? { sleepCallId: args.sleepCallId } : {})
        });
      }
      return {
        ok: true,
        wokenBy: "timeout",
        interrupted: false,
        requestedSeconds: seconds,
        ...(reason ? { reason } : {})
      };
    }
  });
}
