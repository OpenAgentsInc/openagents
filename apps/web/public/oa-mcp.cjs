#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone oa-mcp CLI from strict TypeScript source, #14322).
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
let node_vm = require("node:vm");
node_vm = __toESM(node_vm, 1);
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
// src/standalone/oa-mcp.ts
/**
* OpenAgents Progressive MCP Tool Gateway & Code-Mode CLI (`oa-mcp`, #18 / #21).
*
* Works seamlessly across:
*   1. Direct Sandbox Env (`OA_SANDBOX_GATEWAY_URL` / `OA_SANDBOX_BASE_URL` + `OA_SANDBOX_*_SECRET`)
*   2. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set)
*   3. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`)
*/
var DEFAULT_ORIGIN = "https://openagents.com";
var MAX_CODE_CHARS = 65536;
var DEFAULT_MAX_CALLS = 32;
var DEFAULT_TIMEOUT_MS = 3e4;
var MAX_OUTPUT_BYTES = 65536;
var resolveGatewayTransport = (opts = {}) => {
	const env = opts.env ?? process.env;
	const directGatewayUrl = (env["OA_SANDBOX_GATEWAY_URL"] ?? "").trim().replace(/\/+$/, "");
	const directBaseUrl = (env["OA_SANDBOX_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
	const directGatewaySecret = (env["OA_SANDBOX_GATEWAY_SECRET"] || env["OA_SANDBOX_SESSION_SECRET"] || env["OA_SANDBOX_MCP_SECRET"] || "").trim();
	if ((directGatewayUrl || directBaseUrl) && directGatewaySecret) return {
		mode: "sandbox",
		gatewayBase: directGatewayUrl || `${directBaseUrl}/local/gateway`,
		headers: { "x-oa-session-secret": directGatewaySecret }
	};
	const authPath = (env["OA_DESKTOP_AUTH_FILE"] ?? "").trim();
	if (authPath) {
		const parsed = parseJsonSafe(node_fs.default.readFileSync(authPath, "utf8"));
		if (!parsed.ok || !isRecord(parsed.value) || typeof parsed.value["secret"] !== "string") throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.");
		const rawGatewayUrl = parsed.value["gatewayUrl"];
		const rawBaseUrl = parsed.value["baseUrl"];
		const base = typeof rawGatewayUrl === "string" && rawGatewayUrl.trim().length > 0 ? rawGatewayUrl.trim().replace(/\/+$/, "") : typeof rawBaseUrl === "string" && rawBaseUrl.trim().length > 0 ? `${rawBaseUrl.trim().replace(/\/+$/, "")}/local/gateway` : "";
		if (!base) throw new Error("OA_DESKTOP_AUTH_FILE missing baseUrl/gatewayUrl.");
		return {
			mode: "sandbox",
			gatewayBase: base,
			headers: { "x-oa-session-secret": parsed.value["secret"] }
		};
	}
	const fileVars = parseEnvFile(opts.envFile ?? node_path.default.join(node_os.default.homedir(), ".openagents", "desktop-bridge", "bridge.env"));
	const origin = String(env["OA_DESKTOP_ORIGIN"] || env["OA_CONTROL_PLANE_ORIGIN"] || env["OA_API_ORIGIN"] || fileVars["OA_DESKTOP_ORIGIN"] || DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
	const token = String(env["OA_DESKTOP_TOKEN"] || env["OA_API_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim();
	if (!token) throw new Error("No OpenAgents gateway credentials found. Run inside an OpenAgents Cloud Sandbox (OA_DESKTOP_AUTH_FILE), set OA_DESKTOP_TOKEN, or configure ~/.openagents/desktop-bridge/bridge.env.");
	return {
		mode: "remote",
		gatewayBase: `${origin}/api/mcp/gateway`,
		headers: { authorization: `Bearer ${token}` }
	};
};
var gatewayPost = async (transport, op, payload, fetchImpl = fetch) => {
	const res = await fetchImpl(`${transport.gatewayBase}/${op}`, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/json",
			...transport.headers
		},
		body: JSON.stringify(payload ?? {})
	});
	const text = await res.text();
	const parsed = parseJsonSafe(text);
	const body = parsed.ok ? parsed.value : { error: text };
	return {
		ok: res.ok,
		status: res.status,
		body
	};
};
var usageText = () => [
	"OpenAgents Progressive MCP Tool Gateway CLI (oa-mcp)",
	"",
	"Usage:",
	"  oa-mcp search [query] [--namespace NS] [--project-id ID] [--limit N] [--offset N] [--json]",
	"  oa-mcp list [query] [--namespace NS] [--project-id ID] [--limit N] [--offset N] [--json]  (alias for search)",
	"  oa-mcp describe <path> [path2 ...] [--project-id ID] [--json]",
	"  oa-mcp call <path> ['<json>'] [--project-id ID] [--save-file PATH] [--json]",
	"  oa-mcp call --batch '<json-array>' [--project-id ID] [--json]",
	"  oa-mcp execute ['<js-code>'] [--file PATH] [--project-id ID] [--max-calls N] [--timeout MS] [--remote] [--json]",
	"  oa-mcp skills [namespace] [name] [file] [--project-id ID] [--json]",
	"  oa-mcp resource <uri> [--json]"
].join("\n");
var parseArgs = (argv) => {
	const positional = [];
	const flags = {};
	for (let i = 0; i < argv.length; i++) {
		const tok = argv[i];
		if (tok === void 0) continue;
		if (tok === "--json" || tok === "--remote" || tok === "-h" || tok === "--help") flags[tok.replace(/^-+/, "")] = true;
		else if (tok === "--namespace" || tok === "--project-id" || tok === "--limit" || tok === "--offset" || tok === "--batch" || tok === "--file" || tok === "--save-file" || tok === "--max-calls" || tok === "--timeout") {
			const next = argv[i + 1];
			if (next === void 0) throw new Error(`Missing value for ${tok}`);
			flags[tok.slice(2)] = next;
			i += 1;
		} else if (tok.startsWith("--") && tok.includes("=")) {
			const idx = tok.indexOf("=");
			flags[tok.slice(2, idx)] = tok.slice(idx + 1);
		} else positional.push(tok);
	}
	return {
		positional,
		flags
	};
};
var readBodyError = (body, fallback) => {
	if (isRecord(body) && typeof body["error"] === "string" && body["error"].length > 0) return body["error"];
	return fallback;
};
var runLocalCodeMode = async ({ code, transport, projectId, maxCalls = DEFAULT_MAX_CALLS, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch }) => {
	if (!code || !code.trim()) throw new Error("Code is required for `oa-mcp execute`.");
	if (code.length > MAX_CODE_CHARS) return {
		ok: false,
		error: {
			code: "budget_exceeded",
			message: `Code exceeds ${MAX_CODE_CHARS} chars`
		},
		callLog: []
	};
	const boundedCalls = Math.max(1, Math.min(64, Number(maxCalls) || DEFAULT_MAX_CALLS));
	const boundedTimeout = Math.max(500, Math.min(12e4, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
	const callLog = [];
	let callCount = 0;
	const dispatch = async (toolPath, rawArgs) => {
		callCount += 1;
		if (callCount > boundedCalls) throw new Error(`BudgetExceeded: exceeded maxToolCalls (${boundedCalls})`);
		const started = Date.now();
		if (toolPath === "search" || toolPath === "describe" || toolPath === "skills") {
			const res = await gatewayPost(transport, toolPath, {
				...isRecord(rawArgs) ? rawArgs : {},
				...projectId ? { project_id: projectId } : {}
			}, fetchImpl);
			callLog.push({
				path: toolPath,
				ok: res.ok,
				durationMs: Date.now() - started
			});
			if (!res.ok) throw new Error(readBodyError(res.body, `HTTP ${res.status}`));
			return res.body;
		}
		const res = await gatewayPost(transport, "call", {
			calls: {
				path: toolPath,
				input: isRecord(rawArgs) ? rawArgs : {}
			},
			...projectId ? { project_id: projectId } : {}
		}, fetchImpl);
		if (!res.ok) {
			const msg = readBodyError(res.body, `HTTP ${res.status}`);
			callLog.push({
				path: toolPath,
				ok: false,
				durationMs: Date.now() - started,
				error: msg
			});
			throw new Error(msg);
		}
		const results = isRecord(res.body) && Array.isArray(res.body["results"]) ? res.body["results"] : [];
		const first = isRecord(results[0]) ? results[0] : null;
		if (!first || !first["ok"]) {
			const errObj = first && isRecord(first["error"]) ? first["error"] : null;
			const errMsg = errObj ? `${String(errObj["code"] ?? "error")}: ${String(errObj["message"] ?? "Tool call failed")}` : "Tool call failed";
			const resolvedPath = first && typeof first["path"] === "string" && first["path"] ? first["path"] : toolPath;
			const dur = first && typeof first["durationMs"] === "number" ? first["durationMs"] : Date.now() - started;
			callLog.push({
				path: resolvedPath,
				ok: false,
				durationMs: dur,
				error: errMsg
			});
			throw new Error(errMsg);
		}
		const resolvedPath = typeof first["path"] === "string" && first["path"] ? first["path"] : toolPath;
		const dur = typeof first["durationMs"] === "number" ? first["durationMs"] : Date.now() - started;
		callLog.push({
			path: resolvedPath,
			ok: true,
			durationMs: dur
		});
		return first["value"];
	};
	const FORBIDDEN = /* @__PURE__ */ new Set([
		"constructor",
		"__proto__",
		"prototype",
		"toString",
		"valueOf"
	]);
	const makeProxy = (segments) => new Proxy(function() {}, {
		get(_t, prop) {
			if (typeof prop === "symbol" || prop === "then") return void 0;
			if (FORBIDDEN.has(prop)) return void 0;
			return makeProxy([...segments, prop]);
		},
		apply(_t, _thisArg, argArray) {
			if (segments.length === 0) return Promise.reject(/* @__PURE__ */ new Error("Specify a tool path such as tools.openagents.projects.list({})"));
			return dispatch(segments.join("."), argArray[0] ?? {});
		}
	});
	const sandbox = Object.create(null);
	sandbox["tools"] = makeProxy([]);
	const ctx = node_vm.default.createContext(sandbox, {
		name: "oa-mcp-code-mode",
		codeGeneration: {
			strings: false,
			wasm: false
		}
	});
	let timer;
	try {
		const script = new node_vm.default.Script(`(async () => {\n"use strict";\n${code}\n})()`, { filename: "oa-mcp-execute.js" });
		const value = await Promise.race([script.runInContext(ctx, { timeout: boundedTimeout }), new Promise((_resolve, reject) => {
			timer = setTimeout(() => reject(/* @__PURE__ */ new Error(`BudgetExceeded: execution timed out after ${boundedTimeout}ms`)), boundedTimeout);
		})]);
		const parsedPlain = parseJsonSafe(JSON.stringify(value ?? null) || "null");
		const plain = parsedPlain.ok ? parsedPlain.value : null;
		const serialized = JSON.stringify(plain) || "null";
		const outputBytes = Buffer.byteLength(serialized, "utf8");
		if (outputBytes > MAX_OUTPUT_BYTES) return {
			ok: true,
			value: `${serialized.slice(0, 65408)}… [truncated ${outputBytes} bytes]`,
			truncated: true,
			outputBytes,
			callLog
		};
		return {
			ok: true,
			value: plain,
			truncated: false,
			outputBytes,
			callLog
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return {
			ok: false,
			error: {
				code: message.startsWith("BudgetExceeded:") ? "budget_exceeded" : "execution_error",
				message
			},
			callLog
		};
	} finally {
		if (timer) clearTimeout(timer);
	}
};
var formatSearchHuman = (body) => {
	const rec = isRecord(body) ? body : {};
	const lines = [];
	const items = Array.isArray(rec["items"]) ? rec["items"] : [];
	if (items.length === 0) lines.push("No matching tools.");
	else for (const it of items) {
		if (!isRecord(it)) continue;
		const modeTag = it["readOnly"] ? "[read]" : it["destructive"] ? "[write/destructive]" : "[write]";
		lines.push(`${String(it["path"] ?? "")} ${modeTag} — ${String(it["description"] ?? "")}`);
		lines.push(`  input: ${String(it["input"] ?? "")}`);
	}
	const remaining = rec["remaining"];
	const next = isRecord(rec["next"]) ? rec["next"] : null;
	if (typeof remaining === "number" && remaining > 0 && next) lines.push(`(${remaining} more matches — re-run with --offset ${String(next["offset"] ?? 0)})`);
	const namespaces = Array.isArray(rec["namespaces"]) ? rec["namespaces"] : [];
	if (namespaces.length > 0) lines.push(`Namespaces: ${namespaces.filter(isRecord).map((n) => `${String(n["namespace"] ?? "")} (${String(n["toolCount"] ?? 0)})`).join(", ")}`);
	const unavailable = Array.isArray(rec["unavailable"]) ? rec["unavailable"] : [];
	if (unavailable.length > 0) lines.push(`Unavailable: ${unavailable.filter(isRecord).map((u) => `${String(u["namespace"] ?? "")}: ${String(u["reason"] ?? "")}`).join("; ")}`);
	return lines.join("\n");
};
var parseJsonInputStrict = (raw) => {
	const parsed = parseJsonSafe(raw);
	if (!parsed.ok) throw new SyntaxError(`Invalid JSON: ${raw.slice(0, 120)}`);
	return parsed.value;
};
var savePayloadContentToFile = (payload, targetPath) => {
	const rawContent = payload["content"];
	if (typeof rawContent !== "string") return null;
	const encoding = payload["encoding"] === "base64" ? "base64" : "utf8";
	const resolved = node_path.default.resolve(targetPath);
	node_fs.default.mkdirSync(node_path.default.dirname(resolved), { recursive: true });
	const bytes = Buffer.from(rawContent, encoding);
	node_fs.default.writeFileSync(resolved, bytes);
	return {
		...payload,
		content: `[saved to ${resolved} (${bytes.byteLength} bytes)]`,
		savedTo: resolved,
		savedBytes: bytes.byteLength
	};
};
var applySaveFileToCallBody = (body, targetPath) => {
	if (!isRecord(body)) return body;
	if (Array.isArray(body["results"])) {
		let saved = false;
		const nextResults = body["results"].map((entry) => {
			if (saved || !isRecord(entry) || !entry["ok"] || !isRecord(entry["value"])) return entry;
			const updatedValue = savePayloadContentToFile(entry["value"], targetPath);
			if (!updatedValue) return entry;
			saved = true;
			return {
				...entry,
				value: updatedValue
			};
		});
		return saved ? {
			...body,
			results: nextResults
		} : body;
	}
	return savePayloadContentToFile(body, targetPath) ?? body;
};
var runCli = async (argv, opts = {}) => {
	const stdout = opts.stdout ?? ((s) => process.stdout.write(s));
	const stderr = opts.stderr ?? ((s) => process.stderr.write(s));
	const fetchImpl = opts.fetchImpl ?? fetch;
	const stdinText = opts.stdinText;
	const { positional, flags } = parseArgs(argv);
	const cmd = positional[0];
	if (!cmd || flags["h"] || flags["help"] || cmd === "help") {
		stdout(`${usageText()}\n`);
		return 0;
	}
	const transport = resolveGatewayTransport(opts);
	const projectId = flags["project-id"] ? String(flags["project-id"]).trim() : void 0;
	if (cmd === "search" || cmd === "list" || cmd === "ls") {
		const query = positional.slice(1).join(" ").trim();
		const res = await gatewayPost(transport, "search", {
			...query ? { query } : {},
			...flags["namespace"] ? { namespace: String(flags["namespace"]).trim() } : {},
			...projectId ? { project_id: projectId } : {},
			...flags["limit"] !== void 0 ? { limit: Number(flags["limit"]) } : {},
			...flags["offset"] !== void 0 ? { offset: Number(flags["offset"]) } : {}
		}, fetchImpl);
		if (!res.ok) {
			stderr(`oa-mcp search failed (${res.status}): ${readBodyError(res.body, JSON.stringify(res.body))}\n`);
			return 1;
		}
		stdout(flags["json"] ? `${JSON.stringify(res.body, null, 2)}\n` : `${formatSearchHuman(res.body)}\n`);
		return 0;
	}
	if (cmd === "describe") {
		const paths = positional.slice(1).filter(Boolean);
		if (paths.length === 0) {
			stderr("oa-mcp describe requires at least one tool path.\n");
			return 2;
		}
		const res = await gatewayPost(transport, "describe", {
			paths,
			...projectId ? { project_id: projectId } : {}
		}, fetchImpl);
		if (!res.ok) {
			stderr(`oa-mcp describe failed (${res.status}): ${readBodyError(res.body, JSON.stringify(res.body))}\n`);
			return 1;
		}
		if (flags["json"]) stdout(`${JSON.stringify(res.body, null, 2)}\n`);
		else {
			const rec = isRecord(res.body) ? res.body : {};
			const lines = [];
			const items = Array.isArray(rec["items"]) ? rec["items"] : [];
			for (const it of items) {
				if (!isRecord(it)) continue;
				lines.push(`${String(it["path"] ?? "")}`);
				lines.push(`  ${String(it["description"] ?? "")}`);
				lines.push(`  signature: ${String(it["signature"] ?? "")}`);
			}
			const missing = Array.isArray(rec["missing"]) ? rec["missing"] : [];
			for (const m of missing) {
				if (!isRecord(m)) continue;
				const matches = Array.isArray(m["matches"]) ? m["matches"].map(String) : [];
				lines.push(`MISSING: ${String(m["path"] ?? "")} (did you mean: ${matches.join(", ")})`);
			}
			stdout(`${lines.join("\n")}\n`);
		}
		return 0;
	}
	if (cmd === "call") {
		let calls;
		if (flags["batch"]) calls = parseJsonInputStrict(String(flags["batch"]));
		else {
			const toolPath = positional[1];
			if (!toolPath) {
				stderr("oa-mcp call requires <path> ['<json>'] or --batch '<json-array>'.\n");
				return 2;
			}
			const rawJson = positional.slice(2).join(" ").trim();
			calls = {
				path: toolPath,
				input: rawJson ? parseJsonInputStrict(rawJson) : {}
			};
		}
		const res = await gatewayPost(transport, "call", {
			calls,
			...projectId ? { project_id: projectId } : {}
		}, fetchImpl);
		if (!res.ok) {
			stderr(`oa-mcp call failed (${res.status}): ${readBodyError(res.body, JSON.stringify(res.body))}\n`);
			return 1;
		}
		const saveFilePath = typeof flags["save-file"] === "string" && flags["save-file"].trim().length > 0 ? flags["save-file"].trim() : void 0;
		const outputBody = saveFilePath ? applySaveFileToCallBody(res.body, saveFilePath) : res.body;
		stdout(`${JSON.stringify(outputBody, null, 2)}\n`);
		return (isRecord(outputBody) && Array.isArray(outputBody["results"]) ? outputBody["results"] : []).every((r) => isRecord(r) && Boolean(r["ok"])) ? 0 : 1;
	}
	if (cmd === "execute") {
		let code = positional.slice(1).join(" ");
		if (flags["file"]) code = node_fs.default.readFileSync(String(flags["file"]), "utf8");
		else if (!code.trim()) {
			if (typeof stdinText === "string") code = stdinText;
			else if (!process.stdin.isTTY) code = node_fs.default.readFileSync(0, "utf8");
		}
		if (!code.trim()) {
			stderr("oa-mcp execute requires inline JS code, --file PATH, or stdin.\n");
			return 2;
		}
		if (flags["remote"]) {
			const res = await gatewayPost(transport, "execute", {
				code,
				...projectId ? { project_id: projectId } : {},
				...flags["max-calls"] !== void 0 ? { max_tool_calls: Number(flags["max-calls"]) } : {},
				...flags["timeout"] !== void 0 ? { timeout_ms: Number(flags["timeout"]) } : {}
			}, fetchImpl);
			if (!res.ok) {
				stderr(`oa-mcp execute failed (${res.status}): ${readBodyError(res.body, JSON.stringify(res.body))}\n`);
				return 1;
			}
			stdout(`${JSON.stringify(res.body, null, 2)}\n`);
			return isRecord(res.body) && Boolean(res.body["ok"]) ? 0 : 1;
		}
		const out = await runLocalCodeMode({
			code,
			transport,
			projectId,
			...flags["max-calls"] !== void 0 ? { maxCalls: Number(flags["max-calls"]) } : {},
			...flags["timeout"] !== void 0 ? { timeoutMs: Number(flags["timeout"]) } : {},
			fetchImpl
		});
		stdout(`${JSON.stringify(out, null, 2)}\n`);
		return out.ok ? 0 : 1;
	}
	if (cmd === "skills") {
		const res = await gatewayPost(transport, "skills", {
			...positional[1] ? { namespace: positional[1] } : {},
			...positional[2] ? { name: positional[2] } : {},
			...positional[3] ? { file: positional[3] } : {},
			...projectId ? { project_id: projectId } : {}
		}, fetchImpl);
		if (!res.ok) {
			stderr(`oa-mcp skills failed (${res.status}): ${readBodyError(res.body, JSON.stringify(res.body))}\n`);
			return 1;
		}
		const doc = isRecord(res.body) && isRecord(res.body["document"]) ? res.body["document"] : null;
		if (flags["json"] || !doc) stdout(`${JSON.stringify(res.body, null, 2)}\n`);
		else stdout(`${String(doc["text"] ?? "")}\n`);
		return 0;
	}
	if (cmd === "resource") {
		const uri = positional[1];
		if (!uri) {
			stderr("oa-mcp resource requires <uri> (e.g. openagents://projects).\n");
			return 2;
		}
		const res = await gatewayPost(transport, "resource", {
			uri,
			...projectId ? { project_id: projectId } : {}
		}, fetchImpl);
		if (!res.ok) {
			stderr(`oa-mcp resource failed (${res.status}): ${readBodyError(res.body, JSON.stringify(res.body))}\n`);
			return 1;
		}
		const text = isRecord(res.body) && typeof res.body["text"] === "string" ? res.body["text"] : "";
		stdout(flags["json"] ? `${JSON.stringify(res.body, null, 2)}\n` : `${text}\n`);
		return 0;
	}
	stderr(`Unknown oa-mcp command: ${cmd}\n${usageText()}\n`);
	return 2;
};
exports.resolveGatewayTransport = resolveGatewayTransport;
exports.runCli = runCli;
exports.runLocalCodeMode = runLocalCodeMode;
if (typeof require === "function" && typeof module === "object" && require.main === module) {
  exports.runCli(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
