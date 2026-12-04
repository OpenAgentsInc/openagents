#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone oa-chats CLI from strict TypeScript source, #14322).
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
// \0rolldown/runtime.js
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
	if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
		key = keys[i];
		if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
			get: ((k) => from[k]).bind(null, key),
			enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
		});
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));
let node_fs = require("node:fs");
node_fs = __toESM(node_fs, 1);
let node_os = require("node:os");
node_os = __toESM(node_os, 1);
let node_path = require("node:path");
node_path = __toESM(node_path, 1);
// src/standalone/env-utils.ts
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var parseJsonSafe = (raw) => {
	try {
		return {
			ok: true,
			value: JSON.parse(raw)
		};
	} catch {
		return { ok: false };
	}
};
var parseEnvFile = (filePath) => {
	const out = {};
	try {
		const raw = node_fs.default.readFileSync(filePath, "utf8");
		for (const line of raw.split("\n")) {
			const t = line.trim();
			if (!t || t.startsWith("#")) continue;
			const eq = t.indexOf("=");
			if (eq <= 0) continue;
			const k = t.slice(0, eq).trim();
			let v = t.slice(eq + 1).trim();
			if (v.startsWith("\"") && v.endsWith("\"") || v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
			out[k] = v;
		}
	} catch {}
	return out;
};
// src/standalone/oa-chats.ts
/**
* OpenAgents tenant-scoped cross-chat & project thread reader CLI (`oa-chats`).
*
* Works seamlessly across:
*   1. Direct Sandbox Env (`OA_SANDBOX_BASE_URL` + `OA_SANDBOX_SESSION_SECRET` / `OA_SANDBOX_CHATS_SECRET`)
*   2. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set)
*   3. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`)
*/
var readTransport = (opts = {}) => {
	const env = opts.env ?? process.env;
	const directBaseUrl = (env["OA_SANDBOX_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
	const directSecret = (env["OA_SANDBOX_SESSION_SECRET"] ?? env["OA_SANDBOX_CHATS_SECRET"] ?? "").trim();
	if (directBaseUrl && directSecret) return {
		mode: "sandbox",
		baseUrl: directBaseUrl,
		headers: { "x-oa-session-secret": directSecret },
		listPath: "/local/chats/list",
		readPath: "/local/chats/read",
		searchPath: "/local/chats/search",
		accountId: "",
		defaultProjectId: ""
	};
	const authPath = (env["OA_DESKTOP_AUTH_FILE"] ?? "").trim();
	if (authPath) {
		const parsed = parseJsonSafe(node_fs.default.readFileSync(authPath, "utf8"));
		if (!parsed.ok || !isRecord(parsed.value) || typeof parsed.value["baseUrl"] !== "string" || typeof parsed.value["secret"] !== "string") throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.");
		return {
			mode: "sandbox",
			baseUrl: parsed.value["baseUrl"].replace(/\/+$/, ""),
			headers: { "x-oa-session-secret": parsed.value["secret"] },
			listPath: "/local/chats/list",
			readPath: "/local/chats/read",
			searchPath: "/local/chats/search",
			accountId: "",
			defaultProjectId: ""
		};
	}
	const fileVars = parseEnvFile(opts.envFile ?? node_path.default.join(node_os.default.homedir(), ".openagents", "desktop-bridge", "bridge.env"));
	const origin = (env["OA_DESKTOP_ORIGIN"] || env["OA_CONTROL_PLANE_ORIGIN"] || fileVars["OA_DESKTOP_ORIGIN"] || fileVars["OA_CONTROL_PLANE_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, "");
	const desktopToken = (env["OA_DESKTOP_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim();
	const bridgeToken = (env["OA_SANDBOX_BRIDGE_TOKEN"] || fileVars["OA_SANDBOX_BRIDGE_TOKEN"] || "").trim();
	const accountId = (env["OA_ACCOUNT_ID"] || fileVars["OA_ACCOUNT_ID"] || "").trim();
	const defaultProjectId = (env["OA_PROJECT_ID"] || fileVars["OA_PROJECT_ID"] || "").trim();
	if (desktopToken) return {
		mode: "direct",
		baseUrl: origin,
		headers: { authorization: `Bearer ${desktopToken}` },
		listPath: "/api/internal/chats/list",
		readPath: "/api/internal/chats/read",
		searchPath: "/api/internal/chats/search",
		accountId: "",
		defaultProjectId
	};
	if (bridgeToken) return {
		mode: "direct",
		baseUrl: origin,
		headers: { "x-oa-sandbox-token": bridgeToken },
		listPath: "/api/internal/chats/list",
		readPath: "/api/internal/chats/read",
		searchPath: "/api/internal/chats/search",
		accountId,
		defaultProjectId
	};
	throw new Error("No OpenAgents chat credentials found. Run inside an OpenAgents Cloud Sandbox (OA_DESKTOP_AUTH_FILE), set OA_DESKTOP_TOKEN, or configure ~/.openagents/desktop-bridge/bridge.env.");
};
var requestJson = async (transport, pathname, body, fetchImpl = fetch) => {
	const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/json",
			...transport.headers
		},
		body: JSON.stringify(body)
	});
	const text = await res.text();
	const parsed = parseJsonSafe(text);
	const decoded = parsed.ok ? parsed.value : { error: text || `HTTP ${res.status}` };
	return {
		status: res.status,
		ok: res.ok,
		body: decoded
	};
};
var usageText = () => "Usage:\n  oa-chats list [--project | --all] [--project-id ID] [--limit N] [--archived] [--include-empty] [--json]\n  oa-chats search <query> [--project | --all] [--project-id ID] [--limit N] [--archived] [--json]\n  oa-chats read <conversationId> [--tail N] [--max-chars N] [--json]\n";
var parseCliArgs = (argv) => {
	const sub = argv[0];
	if (!sub || sub === "-h" || sub === "--help") return { kind: "help" };
	let scope = void 0;
	let projectId = void 0;
	let limit = void 0;
	let tail = void 0;
	let maxChars = void 0;
	let asJson = false;
	let includeArchived = false;
	let includeEmpty = false;
	const positionals = [];
	for (let i = 1; i < argv.length; i++) {
		const tok = argv[i];
		if (tok === void 0) continue;
		if (tok === "--json") {
			asJson = true;
			continue;
		}
		if (tok === "--all") {
			scope = "account";
			continue;
		}
		if (tok === "--project") {
			scope = "project";
			continue;
		}
		if (tok.startsWith("--project=")) {
			scope = "project";
			const v = tok.slice(10).trim();
			if (v) projectId = v;
			continue;
		}
		if (tok === "--project-id" && i + 1 < argv.length) {
			scope = "project";
			projectId = argv[++i];
			continue;
		}
		if (tok.startsWith("--project-id=")) {
			scope = "project";
			const v = tok.slice(13).trim();
			if (v) projectId = v;
			continue;
		}
		if (tok === "--archived" || tok === "--include-archived") {
			includeArchived = true;
			continue;
		}
		if (tok === "--include-empty") {
			includeEmpty = true;
			continue;
		}
		if (tok === "--limit" && i + 1 < argv.length) {
			limit = Number(argv[++i]);
			continue;
		}
		if (tok.startsWith("--limit=")) {
			limit = Number(tok.slice(8));
			continue;
		}
		if (tok === "--tail" && i + 1 < argv.length) {
			tail = Number(argv[++i]);
			continue;
		}
		if (tok.startsWith("--tail=")) {
			tail = Number(tok.slice(7));
			continue;
		}
		if (tok === "--max-chars" && i + 1 < argv.length) {
			maxChars = Number(argv[++i]);
			continue;
		}
		if (tok.startsWith("--max-chars=")) {
			maxChars = Number(tok.slice(12));
			continue;
		}
		positionals.push(tok);
	}
	if (sub === "list") return {
		kind: "list",
		scope,
		projectId,
		limit,
		includeArchived,
		includeEmpty,
		asJson
	};
	if (sub === "search") return {
		kind: "search",
		query: positionals.join(" ").trim(),
		scope,
		projectId,
		limit,
		includeArchived,
		asJson
	};
	if (sub === "read") return {
		kind: "read",
		conversationId: (positionals[0] ?? "").trim(),
		tail,
		maxChars,
		asJson
	};
	return {
		kind: "unknown",
		sub
	};
};
var formatTimestamp = (ms) => {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
	try {
		return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
	} catch {
		return "";
	}
};
var formatListOutput = (body) => {
	const chats = isRecord(body) && Array.isArray(body["chats"]) ? body["chats"] : [];
	if (chats.length === 0) return "No conversations found.\n";
	const lines = [];
	for (const rawChat of chats) {
		if (!isRecord(rawChat)) continue;
		const title = (typeof rawChat["title"] === "string" && rawChat["title"] ? rawChat["title"] : "(untitled)").replace(/\s+/g, " ").trim();
		const tags = [];
		if (rawChat["isCoordinator"]) tags.push("coordinator");
		if (typeof rawChat["triageState"] === "string" && rawChat["triageState"]) tags.push(rawChat["triageState"]);
		const tagStr = tags.length > 0 ? `  [${tags.join(", ")}]` : "";
		const branchStr = typeof rawChat["branchName"] === "string" && rawChat["branchName"] ? `  branch=${rawChat["branchName"]}` : "";
		const openPrNumbers = rawChat["openPrNumbers"];
		const prs = Array.isArray(openPrNumbers) && openPrNumbers.length > 0 ? `  PRs=${openPrNumbers.map((n) => `#${String(n)}`).join(",")}` : "";
		const updated = formatTimestamp(rawChat["updatedAtMs"]);
		const updatedStr = updated ? `  updated=${updated}` : "";
		lines.push(`${String(rawChat["id"] ?? "")}  ${title}${tagStr}${branchStr}${prs}${updatedStr}`);
		const triageSummary = rawChat["triageSummary"];
		if (triageSummary !== void 0 && triageSummary !== null && String(triageSummary).trim().length > 0) lines.push(`  summary: ${String(triageSummary).replace(/\s+/g, " ").trim()}`);
	}
	return `${lines.join("\n")}\n`;
};
var formatSearchOutput = (body, query) => {
	const results = isRecord(body) && Array.isArray(body["results"]) ? body["results"] : [];
	if (results.length === 0) return `No matching conversations found for "${query}".\n`;
	const lines = [];
	for (const hit of results) {
		if (!isRecord(hit)) continue;
		const title = (typeof hit["title"] === "string" && hit["title"] ? hit["title"] : "(untitled)").replace(/\s+/g, " ").trim();
		const updated = formatTimestamp(hit["updatedAtMs"]);
		const updatedStr = updated ? `  updated=${updated}` : "";
		const projStr = typeof hit["projectId"] === "string" && hit["projectId"] ? `  project=${hit["projectId"]}` : "";
		lines.push(`${String(hit["conversationId"] ?? "")}  ${title}${projStr}${updatedStr}`);
		const matches = Array.isArray(hit["matches"]) ? hit["matches"] : [];
		for (const m of matches) {
			if (!isRecord(m)) continue;
			lines.push(`  [${String(m["role"] ?? "")}] ${String(m["snippet"] ?? "")}`);
		}
	}
	return `${lines.join("\n")}\n`;
};
var formatReadOutput = (body) => {
	const rec = isRecord(body) ? body : {};
	const conv = isRecord(rec["conversation"]) ? rec["conversation"] : {};
	const messages = Array.isArray(rec["messages"]) ? rec["messages"] : [];
	const title = (typeof conv["title"] === "string" && conv["title"] ? conv["title"] : "(untitled)").replace(/\s+/g, " ").trim();
	const projStr = typeof conv["projectId"] === "string" && conv["projectId"] ? ` [project=${conv["projectId"]}]` : "";
	const truncated = Boolean(rec["truncated"]);
	const truncStr = truncated ? " [truncated]" : "";
	const out = [`# ${title} (${typeof conv["id"] === "string" && conv["id"] ? conv["id"] : "unknown"})${projStr}${truncStr}`];
	if (messages.length === 0) out.push("(no messages)");
	else for (const m of messages) {
		if (!isRecord(m)) continue;
		const role = String(m["role"] || "unknown").toUpperCase();
		const turnLabel = typeof m["turn"] === "number" ? `Turn ${m["turn"]} · ` : "";
		const toolCount = m["toolCount"];
		const toolsLabel = typeof toolCount === "number" && toolCount > 0 ? ` (${toolCount} tool ${toolCount === 1 ? "call" : "calls"})` : "";
		out.push("");
		out.push(`[${turnLabel}${role}]${toolsLabel}`);
		out.push(String(m["text"] ?? ""));
	}
	if (truncated) {
		out.push("");
		out.push("[oa-chats: output truncated; pass --tail N or --max-chars N to adjust]");
	}
	return `${out.join("\n")}\n`;
};
var bodyErrorText = (body) => {
	if (isRecord(body) && typeof body["error"] === "string" && body["error"].length > 0) return body["error"];
	return JSON.stringify(body);
};
var runCli = async (argv, deps = {}) => {
	const fetchImpl = deps.fetchImpl ?? fetch;
	const stdout = deps.stdout ?? ((s) => process.stdout.write(s));
	const stderr = deps.stderr ?? ((s) => process.stderr.write(s));
	const parsed = parseCliArgs(argv);
	if (parsed.kind === "help") {
		stderr(usageText());
		return 0;
	}
	if (parsed.kind === "unknown") {
		stderr(`Unknown subcommand: ${parsed.sub}\n${usageText()}`);
		return 2;
	}
	const transport = deps.transport ?? readTransport({
		env: deps.env,
		envFile: deps.envFile
	});
	if (parsed.kind === "list") {
		const payload = {
			...transport.accountId ? { accountId: transport.accountId } : {},
			...parsed.scope ? { scope: parsed.scope } : {},
			...parsed.projectId ? { projectId: parsed.projectId } : parsed.scope !== "account" && transport.defaultProjectId ? { projectId: transport.defaultProjectId } : {},
			...typeof parsed.limit === "number" && Number.isFinite(parsed.limit) ? { limit: parsed.limit } : {},
			...parsed.includeArchived ? { includeArchived: true } : {},
			...parsed.includeEmpty ? { includeEmpty: true } : {}
		};
		const { ok, status, body } = await requestJson(transport, transport.listPath, payload, fetchImpl);
		if (!ok) {
			stderr(`oa-chats list failed (${status}): ${bodyErrorText(body)}\n`);
			return 1;
		}
		stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatListOutput(body));
		return 0;
	}
	if (parsed.kind === "search") {
		if (!parsed.query) {
			stderr(`oa-chats search requires a query.\n${usageText()}`);
			return 2;
		}
		const payload = {
			query: parsed.query,
			...transport.accountId ? { accountId: transport.accountId } : {},
			...parsed.scope ? { scope: parsed.scope } : {},
			...parsed.projectId ? { projectId: parsed.projectId } : parsed.scope !== "account" && transport.defaultProjectId ? { projectId: transport.defaultProjectId } : {},
			...typeof parsed.limit === "number" && Number.isFinite(parsed.limit) ? { limit: parsed.limit } : {},
			...parsed.includeArchived ? { includeArchived: true } : {}
		};
		const { ok, status, body } = await requestJson(transport, transport.searchPath, payload, fetchImpl);
		if (!ok) {
			stderr(`oa-chats search failed (${status}): ${bodyErrorText(body)}\n`);
			return 1;
		}
		stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatSearchOutput(body, parsed.query));
		return 0;
	}
	if (!parsed.conversationId) {
		stderr(`oa-chats read requires a conversationId.\n${usageText()}`);
		return 2;
	}
	const payload = {
		conversationId: parsed.conversationId,
		...transport.accountId ? { accountId: transport.accountId } : {},
		...typeof parsed.tail === "number" && Number.isFinite(parsed.tail) ? { tail: parsed.tail } : {},
		...typeof parsed.maxChars === "number" && Number.isFinite(parsed.maxChars) ? { maxChars: parsed.maxChars } : {}
	};
	const { ok, status, body } = await requestJson(transport, transport.readPath, payload, fetchImpl);
	if (!ok) {
		stderr(`oa-chats read failed (${status}): ${bodyErrorText(body)}\n`);
		return 1;
	}
	stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatReadOutput(body));
	return 0;
};
exports.formatListOutput = formatListOutput;
exports.formatReadOutput = formatReadOutput;
exports.formatSearchOutput = formatSearchOutput;
exports.parseCliArgs = parseCliArgs;
exports.parseEnvFile = parseEnvFile;
exports.readTransport = readTransport;
exports.requestJson = requestJson;
exports.runCli = runCli;
if (typeof require === "function" && typeof module === "object" && require.main === module) {
  exports.runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`oa-chats error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
