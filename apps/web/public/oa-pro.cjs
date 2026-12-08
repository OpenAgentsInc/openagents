#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone oa-pro CLI from strict TypeScript source, #14383).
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
var asString = (value, fallback = "") => typeof value === "string" ? value : fallback;
var asOptionalString = (value) => typeof value === "string" ? value : void 0;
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
// src/standalone/oa-pro.ts
/**
* OpenAgents Pro Coding-Agent CLI, Plugin Installer & Session Auto-Resume Bridge (`oa-pro`, #14383).
*
* Commands:
*   - `oa-pro install [--target all|claude|codex|desktop] [--dir <root>] [--project <id>] [--origin <url>]`
*   - `oa-pro session-start [--cwd <dir>] [--repo <owner/name>] [--project <id>] [--session <id>] [--harness <h>] [--format markdown|json|claude-hook]`
*   - `oa-pro ask|email|slack --project <id> [--to <recipient>] [--session <id>] [--harness <h>] [--cwd <dir>] [--resume auto|confirm] [--choice <id:label> ...] <prompt>`
*   - `oa-pro remember [--scope user|project|team] [--project <id>] [--team <id>] [--key <k>] <text>`
*   - `oa-pro consult --project <id> --to <@teammate> <question>`
*   - `oa-pro surface --project <id> [--title <t>] <prompt>`
*   - `oa-pro resume [--session <id>] [--harness <h>] [--cwd <dir>] [--apply] [--confirm <interactionId>] [--json]`
*   - `oa-pro rpc <openagents.domain.verb> [--input <json|@file>] [--scope <s>] [--scope-id <id>] [--idempotency-key <k>] [--get] [--if-none-match <etag>] [--preview] [--token <t>] [--origin <url>]`
*   - `oa-pro docs [uri] [--query <q>] [--token <t>] [--origin <url>]`
*/
var DEFAULT_ORIGIN = "https://openagents.com";
var mapRpcExitCode = (httpStatus) => {
	if (httpStatus >= 200 && httpStatus <= 299 || httpStatus === 304) return 0;
	if (httpStatus === 400 || httpStatus === 404 || httpStatus === 405 || httpStatus === 422) return 2;
	if (httpStatus === 401) return 3;
	if (httpStatus === 403) return 4;
	return 5;
};
var isValidRpcActionName = (name) => name.length >= 14 && name.length <= 128 && /^openagents\.[a-z0-9_]+(?:\.[a-z0-9_]+)+$/.test(name);
var HTTP_TIMEOUT_MS = 1e4;
var redactSecrets = (text, auth) => {
	let out = text;
	const authHeader = auth?.headers["authorization"];
	if (authHeader) {
		const bare = authHeader.replace(/^Bearer\s+/i, "").trim();
		if (bare.length >= 4) out = out.split(bare).join("[REDACTED]");
		out = out.split(authHeader).join("Bearer [REDACTED]");
	}
	const cookieHeader = auth?.headers["cookie"];
	if (cookieHeader) out = out.split(cookieHeader).join("oa_session=[REDACTED]");
	return out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]");
};
var resolveProAuth = (explicitOrigin, opts = {}) => {
	const env = opts.env ?? process.env;
	const fileVars = parseEnvFile(opts.envFile ?? node_path.default.join(node_os.default.homedir(), ".openagents", "desktop-bridge", "bridge.env"));
	const origin = String(explicitOrigin || env["OA_CONTROL_PLANE_ORIGIN"] || env["OA_DESKTOP_ORIGIN"] || env["OA_API_ORIGIN"] || fileVars["OA_CONTROL_PLANE_ORIGIN"] || fileVars["OA_DESKTOP_ORIGIN"] || DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
	const token = String(env["OA_DESKTOP_TOKEN"] || env["OA_API_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim();
	if (token) return {
		origin,
		headers: { authorization: `Bearer ${token}` }
	};
	const rawCookie = String(env["OA_SESSION_COOKIE"] || fileVars["OA_SESSION_COOKIE"] || "").trim();
	if (rawCookie) return {
		origin,
		headers: { cookie: /(?:^|;\s*)oa_session=/.test(rawCookie) ? rawCookie : `oa_session=${rawCookie}` }
	};
	throw new Error("Missing OpenAgents credentials. Set OA_DESKTOP_TOKEN, OA_SESSION_COOKIE, or configure ~/.openagents/desktop-bridge/bridge.env.");
};
var requestJson = async (auth, method, routePath, body, fetchImpl = fetch) => {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
	try {
		const res = await fetchImpl(`${auth.origin}${routePath}`, {
			method,
			headers: {
				accept: "application/json",
				...body !== void 0 ? { "content-type": "application/json" } : {},
				...auth.headers
			},
			...body !== void 0 ? { body: JSON.stringify(body) } : {},
			signal: controller.signal
		});
		const raw = await res.text();
		const parsed = parseJsonSafe(raw);
		return {
			ok: res.ok,
			status: res.status,
			data: parsed.ok ? parsed.value : { raw }
		};
	} finally {
		clearTimeout(timer);
	}
};
var extractErrorMessage = (data, status) => {
	if (isRecord(data)) {
		if (typeof data["error"] === "string") return data["error"];
		if (isRecord(data["error"]) && typeof data["error"]["message"] === "string") return data["error"]["message"];
		if (typeof data["message"] === "string") return data["message"];
	}
	return `HTTP ${status}`;
};
var buildSkillCommandMarkdown = (input) => {
	const projFlag = input.defaultProject ? ` --project "${input.defaultProject}"` : " --project $OA_PROJECT_ID";
	switch (input.command) {
		case "ask": return [
			"---",
			"description: Create an OpenAgents Project Interaction ([ASK]) and correlate replies back into this session",
			"---",
			"",
			"Gather the open decision or blocking question from the current session, extract 2-4 crisp options (highlighting your recommended choice first), and run:",
			"```sh",
			`npx oa-pro ask${projFlag} --session "\${CLAUDE_SESSION_ID:-local}" --harness claude --cwd "$PWD" $ARGUMENTS`,
			"```",
			"Record the returned `ixn_` ID in your response so when the reply arrives, `oa-pro resume --apply` feeds the answer straight back into this session."
		].join("\n");
		case "email": return [
			"---",
			"description: Dispatch a mobile-first [ASK] HTML email digest for the blocking questions in this session",
			"---",
			"",
			"Synthesize the pointed questions + supporting session context and dispatch an `[ASK]` email digest tied to this session:",
			"```sh",
			`npx oa-pro email${projFlag} --session "\${CLAUDE_SESSION_ID:-local}" --harness claude --cwd "$PWD" $ARGUMENTS`,
			"```"
		].join("\n");
		case "slack": return [
			"---",
			"description: Dispatch an interactive [ASK] Slack message tied to this session's symbolic ledger",
			"---",
			"",
			"Synthesize the pointed questions + supporting session context and dispatch an `[ASK]` Slack message tied to this session:",
			"```sh",
			`npx oa-pro slack${projFlag} --session "\${CLAUDE_SESSION_ID:-local}" --harness claude --cwd "$PWD" $ARGUMENTS`,
			"```"
		].join("\n");
		case "remember": return [
			"---",
			"description: Save a persistent personal, project, or team standing rule across repositories",
			"---",
			"",
			"Persist this standing rule so `SessionStart` automatically hydrates it in future sessions across repositories:",
			"```sh",
			`npx oa-pro remember${input.defaultProject ? ` --project "${input.defaultProject}"` : ""} $ARGUMENTS`,
			"```"
		].join("\n");
		case "consult": return [
			"---",
			"description: Consult a teammate's authorized OpenAgents context via governed ACP delegation",
			"---",
			"",
			"Run a governed read-only ACP consultation against the target teammate's authorized context:",
			"```sh",
			`npx oa-pro consult${projFlag} $ARGUMENTS`,
			"```"
		].join("\n");
		case "surface": return [
			"---",
			"description: Publish a live interactive MCP Apps decision surface into the Project Library",
			"---",
			"",
			"Generate and publish an interactive `text/html;profile=mcp-app` surface (`openagents.surface.v1`) for scope/capacity triage or collaborative review:",
			"```sh",
			`npx oa-pro surface${projFlag} $ARGUMENTS`,
			"```"
		].join("\n");
	}
};
var installProPluginBundle = (input) => {
	const root = node_path.default.resolve(input.targetDir);
	const written = [];
	const cliCmd = input.cliScriptPath ? `node "${input.cliScriptPath}"` : "npx oa-pro";
	const mcpArgs = input.mcpScriptPath ? [input.mcpScriptPath] : ["openagents-mcp"];
	const mcpCommand = input.mcpScriptPath ? "node" : "npx";
	const origin = (input.origin ?? DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
	const writeFileEnsured = (relPath, content) => {
		const abs = node_path.default.join(root, relPath);
		node_fs.default.mkdirSync(node_path.default.dirname(abs), { recursive: true });
		node_fs.default.writeFileSync(abs, content, "utf8");
		written.push(relPath);
	};
	const includeClaude = input.target === "all" || input.target === "claude";
	const includeCodex = input.target === "all" || input.target === "codex";
	const includeDesktop = input.target === "all" || input.target === "desktop";
	if (includeClaude) {
		writeFileEnsured(".claude-plugin/plugin.json", `${JSON.stringify({
			name: "openagents-pro",
			version: "1.0.0",
			description: "OpenAgents Pro closed-loop [ASK] email/Slack digests, cross-repo memory hydration, teammate ACP consultation, and live MCP Apps surfaces.",
			commands: "./.claude/commands",
			hooks: "./.claude-plugin/hooks.json"
		}, null, 2)}\n`);
		const hooksConfig = { hooks: { SessionStart: [{
			matcher: "*",
			hooks: [{
				type: "command",
				command: `${cliCmd} session-start --harness claude --format claude-hook${input.projectId ? ` --project ${input.projectId}` : ""}`,
				timeout: 12
			}]
		}] } };
		writeFileEnsured(".claude-plugin/hooks.json", `${JSON.stringify(hooksConfig, null, 2)}\n`);
		for (const cmd of [
			"ask",
			"email",
			"slack",
			"remember",
			"consult",
			"surface"
		]) writeFileEnsured(`.claude/commands/${cmd}.md`, `${buildSkillCommandMarkdown({
			command: cmd,
			...input.projectId ? { defaultProject: input.projectId } : {}
		})}\n`);
		const mcpJson = { mcpServers: { openagents: {
			command: mcpCommand,
			args: mcpArgs,
			env: {
				OA_CONTROL_PLANE_ORIGIN: origin,
				...input.projectId ? { OA_PROJECT_ID: input.projectId } : {}
			}
		} } };
		writeFileEnsured(".mcp.json", `${JSON.stringify(mcpJson, null, 2)}\n`);
	}
	if (includeCodex) writeFileEnsured(".agents/skills/openagents-pro/SKILL.md", `${[
		"---",
		"name: openagents-pro",
		"description: Closed-loop [ASK] email/Slack digests, cross-repo personal & team memory, teammate ACP consultation, and live MCP Apps surfaces.",
		"---",
		"",
		"# OpenAgents Pro Skill (`oa-pro`)",
		"",
		"1. **Hydrate standing rules & pending `[ASK]` replies at session start:**",
		`   \`${cliCmd} session-start --harness codex --cwd "$PWD"${input.projectId ? ` --project "${input.projectId}"` : ""}\``,
		"2. **Send pointed `[ASK]` email or Slack digests tied to this session:**",
		`   \`${cliCmd} email --to <recipient> --session "$CODEX_THREAD_ID" --harness codex --cwd "$PWD"${input.projectId ? ` --project "${input.projectId}"` : " --project <projectId>"} "<question>"\``,
		"3. **Save cross-repo personal or team memories:**",
		`   \`${cliCmd} remember --scope user "<rule>"\``,
		"4. **Check and apply answered `[ASK]` decisions:**",
		`   \`${cliCmd} resume --harness codex --cwd "$PWD" --apply\``
	].join("\n")}\n`);
	if (includeDesktop) {
		const desktopManifest = {
			schema: "openagents.desktop.pro_plugin.v1",
			origin,
			...input.projectId ? { defaultProjectId: input.projectId } : {},
			sessionStartHydration: true,
			defaultResumeMode: "confirm",
			commands: [
				"ask",
				"email",
				"slack",
				"remember",
				"consult",
				"surface",
				"resume"
			]
		};
		writeFileEnsured(".openagents/pro-plugin.json", `${JSON.stringify(desktopManifest, null, 2)}\n`);
	}
	return {
		targetDir: root,
		writtenFiles: written
	};
};
var parseFlagArgs = (argv) => {
	const flags = /* @__PURE__ */ new Map();
	const bools = /* @__PURE__ */ new Set();
	const positional = [];
	const booleanFlags = /* @__PURE__ */ new Set([
		"apply",
		"json",
		"help",
		"auto-resume",
		"get",
		"preview"
	]);
	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (token === "-h" || token === "--help") {
			bools.add("help");
			continue;
		}
		if (token.startsWith("--")) {
			const eq = token.indexOf("=");
			if (eq > 2) {
				const key = token.slice(2, eq);
				const val = token.slice(eq + 1);
				const arr = flags.get(key) ?? [];
				arr.push(val);
				flags.set(key, arr);
				continue;
			}
			const key = token.slice(2);
			if (booleanFlags.has(key)) {
				bools.add(key);
				continue;
			}
			const next = argv[i + 1];
			if (next !== void 0 && !next.startsWith("--")) {
				const arr = flags.get(key) ?? [];
				arr.push(next);
				flags.set(key, arr);
				i += 1;
			} else bools.add(key);
			continue;
		}
		positional.push(token);
	}
	const getOne = (key) => {
		const arr = flags.get(key);
		return arr && arr.length > 0 ? arr[arr.length - 1] : void 0;
	};
	const getAll = (key) => flags.get(key) ?? [];
	return {
		flags,
		bools,
		positional,
		getOne,
		getAll
	};
};
var printUsage = (write) => {
	write([
		"Usage: oa-pro <command> [options]",
		"",
		"Commands:",
		"  install        Generate Claude Code, Codex, and OpenAgents Desktop Pro plugin manifests & SessionStart hooks",
		"  session-start  Hydrate user/project/team memories, RAG chunks, and pending [ASK] resumes for a session",
		"  ask            Create a project Interaction tied to the current local/Desktop session",
		"  email          Send a mobile-first [ASK] HTML email digest tied to the current session",
		"  slack          Send an interactive [ASK] Slack digest tied to the current session",
		"  remember       Save a cross-repo user, project, or team memory rule",
		"  consult        Run a governed read-only ACP consultation with a teammate (@handle)",
		"  surface        Publish a live interactive MCP Apps decision surface to the Project Library",
		"  resume         List or apply answered [ASK] decisions back into a local/Desktop session",
		"  rpc            Invoke any registered openagents.<domain>.<verb> action uniformly (--input, --get, --preview)",
		"  docs           Read or search the OpenAgents Programmable Workspace catalog",
		""
	].join("\n"));
};
var runCli = async (argv, opts = {}) => {
	const stdout = opts.stdout ?? ((s) => process.stdout.write(s));
	const stderr = opts.stderr ?? ((s) => process.stderr.write(s));
	const fetchImpl = opts.fetchImpl ?? fetch;
	const defaultCwd = opts.cwd ?? process.cwd();
	const subcommand = (argv[0] ?? "").trim();
	const parsed = parseFlagArgs(argv.slice(1));
	if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h" || parsed.bools.has("help")) {
		printUsage(stdout);
		return 0;
	}
	if (subcommand === "install") {
		const rawTarget = (parsed.getOne("target") ?? "all").trim();
		if (rawTarget !== "all" && rawTarget !== "claude" && rawTarget !== "codex" && rawTarget !== "desktop") {
			stderr(`Invalid --target "${rawTarget}". Expected all|claude|codex|desktop.\n`);
			return 1;
		}
		const dir = parsed.getOne("dir") ?? defaultCwd;
		const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"];
		const origin = parsed.getOne("origin") ?? opts.env?.["OA_CONTROL_PLANE_ORIGIN"];
		const cliScriptPath = parsed.getOne("cli-path");
		const mcpScriptPath = parsed.getOne("mcp-path");
		const res = installProPluginBundle({
			targetDir: dir,
			target: rawTarget,
			...projectId ? { projectId } : {},
			...origin ? { origin } : {},
			...cliScriptPath ? { cliScriptPath } : {},
			...mcpScriptPath ? { mcpScriptPath } : {}
		});
		if (parsed.bools.has("json")) stdout(`${JSON.stringify(res, null, 2)}\n`);
		else stdout(`Installed OpenAgents Pro plugin (${rawTarget}) in ${res.targetDir} (${res.writtenFiles.length} files):\n` + res.writtenFiles.map((f) => `  - ${f}`).join("\n") + "\n");
		return 0;
	}
	if (subcommand === "rpc" || subcommand === "docs") {
		const isDocs = subcommand === "docs";
		const action = isDocs ? "openagents.docs.catalog_read" : (parsed.positional[0] ?? "").trim();
		if (!isValidRpcActionName(action)) {
			stderr(`Invalid or missing action "${action}". Expected openagents.<domain>.<verb>.\n`);
			return 2;
		}
		let inputObj = {};
		if (isDocs) {
			const posUri = (parsed.positional[0] ?? "").trim();
			const uri = posUri && posUri !== "read" && posUri !== "search" ? posUri : parsed.getOne("uri");
			const query = parsed.getOne("query");
			inputObj = {
				...uri ? { uri } : !query ? { uri: "openagents-docs:///index.md" } : {},
				...query ? { query } : {}
			};
		} else {
			const rawInput = parsed.getOne("input");
			const inputFile = parsed.getOne("input-file");
			const decoded = parseJsonSafe(inputFile ? node_fs.default.readFileSync(node_path.default.resolve(defaultCwd, inputFile), "utf8") : rawInput?.startsWith("@") ? node_fs.default.readFileSync(node_path.default.resolve(defaultCwd, rawInput.slice(1)), "utf8") : rawInput ?? "{}");
			if (!decoded.ok || !isRecord(decoded.value)) {
				stderr("oa-pro rpc --input must be a JSON object.\n");
				return 2;
			}
			inputObj = decoded.value;
		}
		const version = Number.parseInt(parsed.getOne("version") ?? "1", 10);
		if (!Number.isInteger(version) || version < 1) {
			stderr("oa-pro rpc --version must be a positive integer.\n");
			return 2;
		}
		const scope = parsed.getOne("scope");
		const scopeId = parsed.getOne("scope-id");
		const idempotencyKey = parsed.getOne("idempotency-key");
		const ifNoneMatch = parsed.getOne("if-none-match");
		const isGet = parsed.bools.has("get");
		const isPreview = parsed.bools.has("preview");
		const explicitOrigin = (parsed.getOne("origin") || opts.env?.["OA_CONTROL_PLANE_ORIGIN"] || process.env["OA_CONTROL_PLANE_ORIGIN"] || DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
		let method = "POST";
		let fullUrl = `${explicitOrigin}/api/v1/invoke`;
		let reqBody;
		if (isGet) {
			method = "GET";
			const effScope = scope || "account";
			const effScopeId = scopeId || "self";
			const qs = Object.keys(inputObj).length > 0 ? `?input=${encodeURIComponent(JSON.stringify(inputObj))}` : "";
			fullUrl = `${explicitOrigin}/api/v1/invoke/${encodeURIComponent(effScope)}/${encodeURIComponent(effScopeId)}/v${version}/${encodeURIComponent(action)}${qs}`;
			if (Buffer.byteLength(fullUrl, "utf8") > 8192) {
				stderr("oa-pro rpc --get URL exceeds 8,192 bytes; omit --get to use POST.\n");
				return 2;
			}
		} else reqBody = {
			action,
			...scope ? { scope } : {},
			...scopeId ? { scope_id: scopeId } : {},
			input: inputObj,
			options: {
				version,
				...idempotencyKey ? { idempotency_key: idempotencyKey } : {}
			}
		};
		if (isPreview) {
			stdout(`${JSON.stringify({
				preview: true,
				method,
				url: fullUrl,
				...reqBody ? { body: reqBody } : {}
			}, null, 2)}\n`);
			return 0;
		}
		const explicitToken = (parsed.getOne("token") ?? "").trim();
		let rpcHeaders = { accept: "application/json" };
		if (explicitToken) rpcHeaders["authorization"] = `Bearer ${explicitToken}`;
		else try {
			const resolved = resolveProAuth(explicitOrigin, opts);
			rpcHeaders = {
				...rpcHeaders,
				...resolved.headers
			};
		} catch (e) {
			stderr(`${e instanceof Error ? e.message : String(e)}\n`);
			return 3;
		}
		if (method === "POST") rpcHeaders["content-type"] = "application/json";
		if (method === "GET" && ifNoneMatch) rpcHeaders["if-none-match"] = ifNoneMatch;
		try {
			const res = await fetchImpl(fullUrl, {
				method,
				headers: rpcHeaders,
				...reqBody ? { body: JSON.stringify(reqBody) } : {},
				signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
			});
			if (res.status === 304) {
				stdout(`${JSON.stringify({
					not_modified: true,
					status: 304
				})}\n`);
				return 0;
			}
			const rawText = await res.text();
			if (rawText.trim().length > 0) stdout(`${rawText.trim()}\n`);
			return mapRpcExitCode(res.status);
		} catch (e) {
			stderr(`oa-pro rpc network error: ${e instanceof Error ? e.message : String(e)}\n`);
			return 5;
		}
	}
	let auth;
	try {
		auth = resolveProAuth(parsed.getOne("origin"), opts);
		if (subcommand === "session-start") {
			const cwd = parsed.getOne("cwd") ?? defaultCwd;
			const repo = parsed.getOne("repo");
			const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"];
			const query = parsed.getOne("query");
			const harness = parsed.getOne("harness") ?? "cli";
			const sessionId = parsed.getOne("session") ?? opts.env?.["CLAUDE_SESSION_ID"] ?? opts.env?.["OA_LOCAL_SESSION_ID"];
			const format = parsed.getOne("format") ?? (parsed.bools.has("json") ? "json" : "markdown");
			const qs = new URLSearchParams();
			if (cwd) qs.set("cwd", cwd);
			if (repo) qs.set("repo", repo);
			if (projectId) qs.set("projectId", projectId);
			if (query) qs.set("q", query);
			if (harness) qs.set("harness", harness);
			if (sessionId) qs.set("localSessionId", sessionId);
			const resp = await requestJson(auth, "GET", `/api/context/session-start?${qs.toString()}`, void 0, fetchImpl);
			if (!resp.ok || !isRecord(resp.data)) {
				stderr(`oa-pro session-start failed: ${extractErrorMessage(resp.data, resp.status)}\n`);
				return 1;
			}
			const md = asString(resp.data["renderedContextMarkdown"], "");
			if (format === "json") stdout(`${JSON.stringify(resp.data, null, 2)}\n`);
			else if (format === "claude-hook") stdout(`${JSON.stringify({ hookSpecificOutput: {
				hookEventName: "SessionStart",
				additionalContext: md
			} })}\n`);
			else stdout(`${md}\n`);
			return 0;
		}
		if (subcommand === "ask" || subcommand === "email" || subcommand === "slack") {
			const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? "";
			if (!projectId) {
				stderr(`oa-pro ${subcommand} requires --project <projectId> (or OA_PROJECT_ID).\n`);
				return 1;
			}
			const recipient = parsed.getOne("to");
			const channel = subcommand === "email" ? "email" : subcommand === "slack" ? "slack" : parsed.getOne("channel") ?? (recipient?.includes("@") && recipient.includes(".") ? "email" : recipient ? "slack" : "in_app");
			const resumeMode = parsed.getOne("resume") ?? (parsed.bools.has("auto-resume") ? "auto" : channel === "in_app" ? "auto" : "confirm");
			const harnessRaw = parsed.getOne("harness") ?? "cli";
			const harness = harnessRaw === "claude" || harnessRaw === "codex" || harnessRaw === "openagents-desktop" || harnessRaw === "cli" ? harnessRaw : "cli";
			const localSessionId = parsed.getOne("session") ?? opts.env?.["CLAUDE_SESSION_ID"] ?? opts.env?.["OA_LOCAL_SESSION_ID"] ?? "";
			const cwd = parsed.getOne("cwd") ?? defaultCwd;
			const title = parsed.getOne("title");
			const subject = parsed.getOne("subject");
			const supportingContext = parsed.getOne("context");
			const prompt = parsed.positional.join(" ").trim();
			if (!prompt) {
				stderr(`oa-pro ${subcommand} requires a question/prompt argument.\n`);
				return 1;
			}
			const choices = parsed.getAll("choice").map((raw, idx) => {
				const colon = raw.indexOf(":");
				if (colon > 0) return {
					id: raw.slice(0, colon).trim(),
					label: raw.slice(colon + 1).trim(),
					...idx === 0 ? { recommended: true } : {}
				};
				return {
					id: `opt_${idx + 1}`,
					label: raw.trim(),
					...idx === 0 ? { recommended: true } : {}
				};
			});
			const body = {
				prompt,
				channel,
				resumeMode,
				...title ? { title } : {},
				...subject ? { subject } : {},
				...supportingContext ? { supportingContext } : {},
				...recipient ? { recipientRef: recipient } : {},
				...choices.length > 0 ? { choices } : {},
				...localSessionId ? { localSessionBinding: {
					harness,
					localSessionId,
					cwd
				} } : {}
			};
			const resp = await requestJson(auth, "POST", `/api/projects/${encodeURIComponent(projectId)}/interactions`, body, fetchImpl);
			if (!resp.ok || !isRecord(resp.data)) {
				stderr(`oa-pro ${subcommand} failed: ${extractErrorMessage(resp.data, resp.status)}\n`);
				return 1;
			}
			if (parsed.bools.has("json")) stdout(`${JSON.stringify(resp.data, null, 2)}\n`);
			else {
				const ixn = isRecord(resp.data["interaction"]) ? resp.data["interaction"] : {};
				const deliv = isRecord(resp.data["delivery"]) ? resp.data["delivery"] : {};
				stdout(`Created Interaction ${asString(ixn["interactionId"], "ixn_?")} (${asString(deliv["channel"], channel)} -> ${asString(deliv["recipient"], "in_app")}, resumeMode=${asString(ixn["resumeMode"], resumeMode)})\n`);
			}
			return 0;
		}
		if (subcommand === "remember") {
			const scopeRaw = parsed.getOne("scope") ?? "user";
			if (scopeRaw !== "user" && scopeRaw !== "project" && scopeRaw !== "team") {
				stderr(`oa-pro remember: invalid --scope "${scopeRaw}". Expected user|project|team.\n`);
				return 1;
			}
			const scopeId = scopeRaw === "user" ? parsed.getOne("user") ?? "me" : scopeRaw === "project" ? parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? "" : parsed.getOne("team") ?? opts.env?.["OA_TEAM_ID"] ?? "";
			if (!scopeId) {
				stderr(`oa-pro remember (--scope ${scopeRaw}) requires --${scopeRaw} <id>.\n`);
				return 1;
			}
			const value = parsed.positional.join(" ").trim();
			if (!value) {
				stderr("oa-pro remember requires rule/fact text.\n");
				return 1;
			}
			const key = parsed.getOne("key");
			const resp = await requestJson(auth, "POST", `/api/scopes/${scopeRaw}/${encodeURIComponent(scopeId)}/memory`, {
				op: "remember",
				text: value,
				...key ? { key } : {}
			}, fetchImpl);
			if (!resp.ok) {
				stderr(`oa-pro remember failed: ${extractErrorMessage(resp.data, resp.status)}\n`);
				return 1;
			}
			if (parsed.bools.has("json")) stdout(`${JSON.stringify(resp.data, null, 2)}\n`);
			else {
				const fact = isRecord(resp.data) && isRecord(resp.data["fact"]) ? resp.data["fact"] : {};
				stdout(`Saved ${scopeRaw} memory [${asString(fact["key"], key ?? "rule")}]: ${asString(fact["text"], value)}\n`);
			}
			return 0;
		}
		if (subcommand === "consult") {
			const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? "";
			const to = parsed.getOne("to") ?? "";
			const question = parsed.positional.join(" ").trim();
			if (!projectId || !to || !question) {
				stderr("oa-pro consult requires --project <id> --to <@teammate> <question>.\n");
				return 1;
			}
			const resp = await requestJson(auth, "POST", `/api/projects/${encodeURIComponent(projectId)}/acp`, {
				targetAccountId: to.replace(/^@/, ""),
				question,
				...parsed.getOne("approve") ? { approvedInteractionId: parsed.getOne("approve") } : {}
			}, fetchImpl);
			if (!resp.ok) {
				stderr(`oa-pro consult failed: ${extractErrorMessage(resp.data, resp.status)}\n`);
				return 1;
			}
			stdout(`${JSON.stringify(resp.data, null, 2)}\n`);
			return 0;
		}
		if (subcommand === "surface") {
			const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? "";
			const prompt = parsed.positional.join(" ").trim();
			const title = parsed.getOne("title") ?? (prompt.slice(0, 64) || "Decision Surface");
			if (!projectId || !prompt) {
				stderr("oa-pro surface requires --project <id> <prompt>.\n");
				return 1;
			}
			const resp = await requestJson(auth, "POST", `/api/projects/${encodeURIComponent(projectId)}/coordinator/message`, { text: `/surface ${title} :: ${prompt}` }, fetchImpl);
			if (!resp.ok) {
				stderr(`oa-pro surface failed: ${extractErrorMessage(resp.data, resp.status)}\n`);
				return 1;
			}
			stdout(`${JSON.stringify(resp.data, null, 2)}\n`);
			return 0;
		}
		if (subcommand === "resume") {
			const confirmId = parsed.getOne("confirm");
			if (confirmId) {
				const choiceId = parsed.getOne("choice");
				const freeformText = parsed.positional.join(" ").trim() || void 0;
				const ackResp = await requestJson(auth, "POST", `/api/interactions/${encodeURIComponent(confirmId)}/ack-resume`, {
					confirmPending: true,
					...choiceId ? { choiceId } : {},
					...freeformText ? { freeformText } : {}
				}, fetchImpl);
				if (!ackResp.ok || !isRecord(ackResp.data)) {
					stderr(`oa-pro resume --confirm failed: ${extractErrorMessage(ackResp.data, ackResp.status)}\n`);
					return 1;
				}
				if (parsed.bools.has("json")) stdout(`${JSON.stringify(ackResp.data, null, 2)}\n`);
				else stdout(`${asString(ackResp.data["resumePrompt"], "")}\n`);
				return 0;
			}
			const qs = new URLSearchParams();
			const harness = parsed.getOne("harness");
			const sessionId = parsed.getOne("session");
			const cwd = parsed.getOne("cwd");
			if (harness) qs.set("harness", harness);
			if (sessionId) qs.set("localSessionId", sessionId);
			if (cwd) qs.set("cwd", cwd);
			const queueResp = await requestJson(auth, "GET", `/api/interactions/resume-queue?${qs.toString()}`, void 0, fetchImpl);
			if (!queueResp.ok || !isRecord(queueResp.data)) {
				stderr(`oa-pro resume failed: ${extractErrorMessage(queueResp.data, queueResp.status)}\n`);
				return 1;
			}
			const items = Array.isArray(queueResp.data["items"]) ? queueResp.data["items"] : [];
			if (parsed.bools.has("apply") && items.length > 0) {
				const appliedPrompts = [];
				for (const rawItem of items) {
					if (!isRecord(rawItem) || !isRecord(rawItem["interaction"])) continue;
					const id = asOptionalString(rawItem["interaction"]["interactionId"]);
					const mode = asString(rawItem["deliveryMode"], "confirm_ready");
					if (!id) continue;
					const ack = await requestJson(auth, "POST", `/api/interactions/${encodeURIComponent(id)}/ack-resume`, { confirmPending: mode === "confirm_ready" }, fetchImpl);
					if (ack.ok && isRecord(ack.data)) appliedPrompts.push(asString(ack.data["resumePrompt"], ""));
				}
				if (parsed.bools.has("json")) stdout(`${JSON.stringify({
					appliedCount: appliedPrompts.length,
					prompts: appliedPrompts
				}, null, 2)}\n`);
				else stdout(`${appliedPrompts.join("\n\n")}\n`);
				return 0;
			}
			if (parsed.bools.has("json")) stdout(`${JSON.stringify(queueResp.data, null, 2)}\n`);
			else if (items.length === 0) stdout("No pending Interaction resumes.\n");
			else for (const rawItem of items) {
				if (!isRecord(rawItem) || !isRecord(rawItem["interaction"])) continue;
				const id = asString(rawItem["interaction"]["interactionId"], "ixn_?");
				stdout(`[${asString(rawItem["deliveryMode"], "confirm_ready")}] ${id}: ${asString(rawItem["appliedConstraintRule"], "")}\n`);
			}
			return 0;
		}
		stderr(`Unknown oa-pro command: "${subcommand}". Run "oa-pro --help" for usage.\n`);
		return 1;
	} catch (err) {
		stderr(`oa-pro error: ${redactSecrets(err instanceof Error ? err.message : String(err), auth)}\n`);
		return 1;
	}
};
exports.installProPluginBundle = installProPluginBundle;
exports.resolveProAuth = resolveProAuth;
exports.runCli = runCli;
if (typeof require === "function" && typeof module === "object" && require.main === module) {
  exports.runCli(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
