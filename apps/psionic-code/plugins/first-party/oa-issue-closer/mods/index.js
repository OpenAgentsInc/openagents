// Sandboxed Tier-2 mod entry for psionic/oa-issue-closer (issue_plan_dag, issue_verify_closure_gate).
export default function activate($) {
  const DEFAULT_COEXISTENCE_LOCKS = [
    "docs/psionic/2026-12-23-ironwood-7d-168h-compute-plan.md",
    "NEEDS_OWNER.md"
  ];

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function normalizePrefix(p) {
    return String(p || "")
      .trim()
      .replace(/^\.\//, "")
      .replace(/\/+$/, "");
  }

  function prefixesCollide(aList, bList) {
    for (const rawA of aList) {
      const a = normalizePrefix(rawA);
      if (!a) continue;
      for (const rawB of bList) {
        const b = normalizePrefix(rawB);
        if (!b) continue;
        if (a === b || a.startsWith(b + "/") || b.startsWith(a + "/")) {
          return true;
        }
      }
    }
    return false;
  }

  $.registerTool({
    name: "issue_plan_dag",
    description:
      "Build a collision-free parallel wave DAG of isolated ../oa-ic-<issue> worktrees, filtering NEEDS_OWNER.md, status:blocked, and coexistence locks.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("issue_plan_dag expects a JSON object argument.");
      }
      if (!Array.isArray(args.issues)) {
        throw new Error("issue_plan_dag requires an 'issues' array.");
      }
      const maxConcurrency =
        typeof args.maxConcurrency === "number" && Number.isInteger(args.maxConcurrency) && args.maxConcurrency >= 1
          ? Math.min(16, args.maxConcurrency)
          : 4;
      const budgetUsd =
        typeof args.budgetUsd === "number" && Number.isFinite(args.budgetUsd) && args.budgetUsd >= 0
          ? args.budgetUsd
          : 25;
      const perIssueCapUsd =
        typeof args.perIssueCapUsd === "number" && Number.isFinite(args.perIssueCapUsd) && args.perIssueCapUsd > 0
          ? Math.min(budgetUsd, args.perIssueCapUsd)
          : Math.min(budgetUsd, 25);

      const extraLocks = Array.isArray(args.coexistenceLocks) ? args.coexistenceLocks : [];
      const locks = [...DEFAULT_COEXISTENCE_LOCKS, ...extraLocks].map(normalizePrefix).filter(Boolean);
      const needsOwnerSet = new Set(
        (Array.isArray(args.needsOwnerIssueNumbers) ? args.needsOwnerIssueNumbers : []).map((n) => String(n))
      );

      const excluded = [];
      const eligible = [];

      for (const raw of args.issues) {
        if (!isPlain(raw)) continue;
        const num = raw.number ?? raw.id;
        if (num === undefined || num === null || String(num).trim() === "") {
          throw new Error("Each issue must include a numeric or string 'number'.");
        }
        const numKey = String(num).trim();
        const title = typeof raw.title === "string" ? raw.title.trim() : "Issue #" + numKey;
        const labels = Array.isArray(raw.labels)
          ? raw.labels.map((l) => String(l).trim().toLowerCase())
          : [];
        const files = Array.isArray(raw.files)
          ? raw.files.map(normalizePrefix).filter(Boolean)
          : [];
        const blockedBy = Array.isArray(raw.blockedBy) ? raw.blockedBy.map((x) => String(x)) : [];

        if (needsOwnerSet.has(numKey) || labels.includes("needs-owner") || labels.includes("status:blocked")) {
          excluded.push({ number: numKey, title, reason: "owner_or_status_blocked" });
          continue;
        }
        if (prefixesCollide(files, locks)) {
          excluded.push({ number: numKey, title, reason: "coexistence_lock_conflict" });
          continue;
        }
        eligible.push({
          number: numKey,
          title,
          files: files.length > 0 ? files : ["issue-" + numKey],
          blockedBy,
          worktreePath: "../oa-ic-" + numKey.replace(/[^a-zA-Z0-9_-]/g, ""),
          leaseCapUsdMicros: Math.round(perIssueCapUsd * 1000000)
        });
      }

      // Greedy disjoint file-ownership + dependency wave scheduler
      const scheduled = new Set();
      const remaining = [...eligible];
      const waves = [];
      while (remaining.length > 0) {
        const wave = [];
        const waveFiles = [];
        const nextRemaining = [];
        for (const item of remaining) {
          const depsMet = item.blockedBy.every(
            (dep) => scheduled.has(dep) || !eligible.some((e) => e.number === dep)
          );
          if (
            depsMet &&
            wave.length < maxConcurrency &&
            !prefixesCollide(item.files, waveFiles)
          ) {
            wave.push(item);
            for (const f of item.files) waveFiles.push(f);
          } else {
            nextRemaining.push(item);
          }
        }
        if (wave.length === 0) {
          // Cycle or unresolvable dep — break deterministically by reporting blocked
          for (const stuck of nextRemaining) {
            excluded.push({ number: stuck.number, title: stuck.title, reason: "dependency_cycle" });
          }
          break;
        }
        for (const w of wave) scheduled.add(w.number);
        waves.push({
          waveIndex: waves.length + 1,
          parallelism: wave.length,
          issues: wave
        });
        remaining.length = 0;
        remaining.push(...nextRemaining);
      }

      return {
        ok: true,
        budgetUsdMicros: Math.round(budgetUsd * 1000000),
        perIssueCapUsdMicros: Math.round(perIssueCapUsd * 1000000),
        maxConcurrency,
        eligibleCount: eligible.length,
        excludedCount: excluded.length,
        waves,
        excluded
      };
    }
  });

  $.registerTool({
    name: "issue_verify_closure_gate",
    description:
      "Fail-closed assurance gate that refuses `gh issue close` unless 100% of acceptance checkboxes carry real command + output receipts and prepush passed.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("issue_verify_closure_gate expects a JSON object argument.");
      }
      const issueNumber = args.issueNumber ?? args.issue;
      if (issueNumber === undefined || issueNumber === null || String(issueNumber).trim() === "") {
        throw new Error("issue_verify_closure_gate requires 'issueNumber'.");
      }
      if (!Array.isArray(args.acceptanceBoxes) || args.acceptanceBoxes.length === 0) {
        throw new Error(
          "CLOSURE REFUSED for issue #" +
            String(issueNumber) +
            ": acceptanceBoxes must be a non-empty array of verified criteria."
        );
      }
      const prepushPassed = args.prepushPassed === true;
      const missing = [];
      for (let i = 0; i < args.acceptanceBoxes.length; i += 1) {
        const box = args.acceptanceBoxes[i];
        const label = isPlain(box) && typeof box.criterion === "string" ? box.criterion.trim() : "box#" + String(i + 1);
        const cmd = isPlain(box) && typeof box.command === "string" ? box.command.trim() : "";
        const output = isPlain(box) && typeof box.output === "string" ? box.output.trim() : "";
        const passed = isPlain(box) && box.passed === true;
        if (!passed || !cmd || !output) {
          missing.push({
            index: i,
            criterion: label,
            reason: !passed
              ? "criterion_not_passed"
              : !cmd
                ? "missing_exact_command"
                : "missing_observed_output"
          });
        }
      }
      if (missing.length > 0 || !prepushPassed) {
        const reasons = [];
        if (missing.length > 0) {
          reasons.push(
            String(missing.length) +
              "/" +
              String(args.acceptanceBoxes.length) +
              " acceptance boxes lack verified command+output receipts"
          );
        }
        if (!prepushPassed) {
          reasons.push("prepush --replay HEAD has not passed");
        }
        throw new Error(
          "CLOSURE REFUSED (gh issue close blocked) for #" +
            String(issueNumber) +
            ": " +
            reasons.join("; ") +
            "."
        );
      }
      return {
        ok: true,
        allowClose: true,
        issueNumber: String(issueNumber),
        verifiedBoxes: args.acceptanceBoxes.length,
        totalBoxes: args.acceptanceBoxes.length,
        prepushPassed: true,
        command: "gh issue close " + String(issueNumber)
      };
    }
  });
}
