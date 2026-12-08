#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone oa-desktop CLI from strict TypeScript source, #14322).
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
let node_module = require("node:module");
let node_os = require("node:os");
node_os = __toESM(node_os, 1);
let node_path = require("node:path");
node_path = __toESM(node_path, 1);
let node_fs_promises = require("node:fs/promises");
node_fs_promises = __toESM(node_fs_promises, 1);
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
var parseJsonOrNull = (raw) => {
	const parsed = parseJsonSafe(raw);
	return parsed.ok ? parsed.value : null;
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
// src/standalone/oa-desktop/convex.ts
var DEFAULT_ISSUER = "https://openagents.com";
var TERMINAL_EXEC_STATUSES = /* @__PURE__ */ new Set([
	"completed",
	"failed",
	"refused",
	"timeout"
]);
var buildActingAsIdentity = (accountId, issuer = DEFAULT_ISSUER) => {
	const cleanIssuer = String(issuer || DEFAULT_ISSUER).trim().replace(/\/+$/, "") || DEFAULT_ISSUER;
	return {
		subject: accountId,
		issuer: cleanIssuer,
		tokenIdentifier: `${cleanIssuer}|${accountId}`,
		sid: "",
		trust: "L1"
	};
};
var buildConvexAuthHeader = ({ adminKey, syncToken, accountId }) => {
	if (adminKey) {
		if (accountId) return `Convex ${adminKey}:${Buffer.from(JSON.stringify(buildActingAsIdentity(accountId)), "utf8").toString("base64")}`;
		return `Convex ${adminKey}`;
	}
	if (syncToken) return `Bearer ${syncToken}`;
};
var readTransport = (opts = {}) => {
	const env = opts.env ?? process.env;
	const httpOnly = Boolean(opts.httpOnly || env["OA_DESKTOP_HTTP_ONLY"] === "1");
	const directBaseUrl = (env["OA_SANDBOX_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
	const directSecret = (env["OA_SANDBOX_SESSION_SECRET"] ?? "").trim();
	if (directBaseUrl && directSecret) return {
		mode: "sandbox",
		baseUrl: directBaseUrl,
		headers: { "x-oa-session-secret": directSecret },
		hostsPath: "/local/desktop/hosts",
		execPath: "/local/desktop/exec"
	};
	const authPath = (env["OA_DESKTOP_AUTH_FILE"] ?? "").trim();
	if (authPath) {
		const parsed = parseJsonSafe(node_fs.default.readFileSync(authPath, "utf8"));
		if (!parsed.ok || !isRecord(parsed.value) || typeof parsed.value["baseUrl"] !== "string" || typeof parsed.value["secret"] !== "string") throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.");
		return {
			mode: "sandbox",
			baseUrl: parsed.value["baseUrl"].replace(/\/+$/, ""),
			headers: { "x-oa-session-secret": parsed.value["secret"] },
			hostsPath: "/local/desktop/hosts",
			execPath: "/local/desktop/exec"
		};
	}
	const fileVars = parseEnvFile(opts.envFile ?? node_path.default.join(node_os.default.homedir(), ".openagents", "desktop-bridge", "bridge.env"));
	const origin = (env["OA_DESKTOP_ORIGIN"] || env["OA_CONTROL_PLANE_ORIGIN"] || fileVars["OA_DESKTOP_ORIGIN"] || fileVars["OA_CONTROL_PLANE_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, "");
	const desktopToken = (env["OA_DESKTOP_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim();
	const bridgeToken = (env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim();
	const accountId = (env["OA_ACCOUNT_ID"] || fileVars["OA_ACCOUNT_ID"] || "").trim();
	const convexUrl = (env["CONVEX_URL"] || env["OA_CONVEX_URL"] || fileVars["CONVEX_URL"] || fileVars["OA_CONVEX_URL"] || "").trim().replace(/\/+$/, "");
	const adminKey = (env["CONVEX_DEPLOY_KEY"] || fileVars["CONVEX_DEPLOY_KEY"] || "").trim();
	const syncToken = (env["OA_SYNC_TOKEN"] || fileVars["OA_SYNC_TOKEN"] || "").trim();
	const httpFallback = desktopToken || bridgeToken ? {
		mode: "direct",
		baseUrl: origin,
		headers: desktopToken ? { authorization: `Bearer ${desktopToken}` } : { "x-oa-sandbox-token": bridgeToken },
		hostsPath: desktopToken ? "/api/desktop/hosts" : `/api/internal/desktop/hosts?accountId=${encodeURIComponent(accountId)}`,
		execPath: "/api/internal/desktop/exec",
		accountId
	} : null;
	if (!httpOnly && convexUrl && (syncToken || adminKey && accountId)) return {
		mode: "convex",
		convexUrl,
		adminKey,
		syncToken,
		accountId,
		httpFallback
	};
	if (httpFallback) return httpFallback;
	throw new Error("No OpenAgents desktop credentials found. Set CONVEX_URL + OA_SYNC_TOKEN (or CONVEX_DEPLOY_KEY + OA_ACCOUNT_ID), OA_DESKTOP_TOKEN, or create ~/.openagents/desktop-bridge/bridge.env (or run inside an OpenAgents Cloud Sandbox).");
};
var requestJson = async (transport, method, pathname, body, fetchImpl = fetch) => {
	const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
		method,
		headers: {
			accept: "application/json",
			...transport.headers,
			...body !== void 0 ? { "content-type": "application/json" } : {}
		},
		...body !== void 0 ? { body: JSON.stringify(body) } : {}
	});
	const text = await res.text();
	const parsed = parseJsonSafe(text);
	const decoded = parsed.ok && isRecord(parsed.value) ? parsed.value : { error: text || `HTTP ${res.status}` };
	return {
		status: res.status,
		ok: res.ok,
		body: decoded
	};
};
var convexHttpCall = async (transport, endpoint, fnPath, args = {}, fetchImpl = fetch) => {
	const authHeader = buildConvexAuthHeader(transport);
	const cleanArgs = {};
	for (const [k, v] of Object.entries(args ?? {})) if (v !== void 0) cleanArgs[k] = v;
	const res = await fetchImpl(`${transport.convexUrl}/api/${endpoint}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json",
			...authHeader ? { authorization: authHeader } : {}
		},
		body: JSON.stringify({
			path: fnPath,
			args: cleanArgs,
			format: "json"
		})
	});
	const text = await res.text();
	const parsed = parseJsonSafe(text);
	const doc = parsed.ok && isRecord(parsed.value) ? parsed.value : null;
	if (res.ok && doc && doc["status"] === "success") return {
		ok: true,
		status: 200,
		value: doc["value"]
	};
	const errorData = doc && isRecord(doc["errorData"]) ? doc["errorData"] : null;
	const code = errorData && typeof errorData["code"] === "string" ? errorData["code"] : void 0;
	const errorMessage = errorData && typeof errorData["reason"] === "string" && errorData["reason"] || doc && typeof doc["errorMessage"] === "string" && doc["errorMessage"] || text || `HTTP ${res.status}`;
	return {
		ok: false,
		status: code === "not_found" ? 404 : code === "offline" ? 503 : code ? 403 : res.status,
		code,
		error: errorMessage
	};
};
var mapConvexSummariesToCliHosts = (summaries) => (Array.isArray(summaries) ? summaries : []).filter(isRecord).map((s) => {
	const host = isRecord(s["host"]) ? s["host"] : {};
	const grantsRaw = Array.isArray(s["activeGrants"]) ? s["activeGrants"] : [];
	return {
		id: String(host["hostId"] ?? ""),
		label: String(host["label"] ?? ""),
		hostname: String(host["hostname"] ?? ""),
		platform: String(host["platform"] ?? ""),
		arch: String(host["arch"] ?? ""),
		generation: typeof host["generation"] === "number" ? host["generation"] : 0,
		epoch: typeof host["epoch"] === "number" ? host["epoch"] : 0,
		online: Boolean(s["online"]),
		lastSeenMs: typeof host["lastSeenMs"] === "number" ? host["lastSeenMs"] : 0,
		workspaceRoots: Array.isArray(host["workspaceRoots"]) ? host["workspaceRoots"].map(String) : [],
		capabilities: Array.isArray(host["capabilities"]) ? host["capabilities"].map(String) : [],
		activeGrants: grantsRaw.filter(isRecord).map((g) => ({
			id: String(g["grantId"] ?? ""),
			hostId: String(g["hostId"] ?? ""),
			epoch: typeof g["epoch"] === "number" ? g["epoch"] : 0,
			rights: Array.isArray(g["rights"]) ? g["rights"].map(String) : [],
			workspaceRoots: Array.isArray(g["workspaceRoots"]) ? g["workspaceRoots"].map(String) : [],
			issuedAtMs: typeof g["issuedMs"] === "number" ? g["issuedMs"] : 0,
			expiresAtMs: typeof g["expiresMs"] === "number" ? g["expiresMs"] : 0
		}))
	};
});
var selectHost = (hosts, selectorRaw) => {
	const selector = String(selectorRaw ?? "").trim();
	if (!selector) {
		const preferred = hosts.find((h) => h.online && h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate")));
		if (preferred) return {
			ok: true,
			host: preferred
		};
		const anyOnline = hosts.find((h) => h.online);
		if (anyOnline) return {
			ok: true,
			host: anyOnline
		};
		return {
			ok: false,
			status: 503,
			code: "offline",
			error: "No online desktop hosts found."
		};
	}
	const lower = selector.toLowerCase();
	const exactId = hosts.find((h) => h.id === selector);
	if (exactId) return {
		ok: true,
		host: exactId
	};
	const exactName = hosts.filter((h) => String(h.label || "").toLowerCase() === lower || String(h.hostname || "").toLowerCase() === lower);
	if (exactName.length === 1 && exactName[0]) return {
		ok: true,
		host: exactName[0]
	};
	const prefix = hosts.filter((h) => String(h.id || "").toLowerCase().startsWith(lower));
	if (prefix.length === 1 && prefix[0]) return {
		ok: true,
		host: prefix[0]
	};
	const sub = hosts.filter((h) => String(h.label || "").toLowerCase().includes(lower) || String(h.hostname || "").toLowerCase().includes(lower));
	if (sub.length === 1 && sub[0]) return {
		ok: true,
		host: sub[0]
	};
	if (exactName.length > 1 || prefix.length > 1 || sub.length > 1) return {
		ok: false,
		status: 400,
		code: "malformed",
		error: `Ambiguous desktop host selector "${selector}".`
	};
	return {
		ok: false,
		status: 404,
		code: "not_found",
		error: `Desktop host "${selector}" not found.`
	};
};
var tryLoadConvexBrowser = () => {
	const anchors = [node_path.default.join(process.cwd(), "__oa_resolver__.cjs"), process.argv[1] ? node_path.default.resolve(process.argv[1]) : ""].filter(Boolean);
	const modulePairs = [["convex/browser", "convex/server"], ["/opt/openagents-bridge/node_modules/convex/dist/cjs/browser/index-node.js", "/opt/openagents-bridge/node_modules/convex/dist/cjs/server/index.js"]];
	for (const anchor of anchors) {
		let req;
		try {
			req = (0, node_module.createRequire)(anchor);
		} catch {
			continue;
		}
		const loadDyn = req;
		for (const [browserSpec, serverSpec] of modulePairs) try {
			const browserMod = loadDyn(browserSpec);
			const serverMod = loadDyn(serverSpec);
			if (isRecord(browserMod) && typeof browserMod["ConvexClient"] === "function" && isRecord(serverMod) && typeof serverMod["makeFunctionReference"] === "function") return {
				ConvexClient: browserMod["ConvexClient"],
				makeFunctionReference: serverMod["makeFunctionReference"]
			};
		} catch {}
	}
	return null;
};
var watchExecReactive = async ({ transport, execId, timeoutMs, fetchImpl = fetch, createWsClientImpl = null, makeFunctionRefImpl = null }) => {
	let ConvexClientCtor = null;
	let makeFnRef = makeFunctionRefImpl;
	if (!createWsClientImpl || !makeFnRef) {
		const loaded = tryLoadConvexBrowser();
		if (!loaded) return {
			ok: false,
			unavailable: true,
			error: "convex/browser runtime not installed"
		};
		ConvexClientCtor = loaded.ConvexClient;
		makeFnRef = makeFnRef ?? loaded.makeFunctionReference;
	}
	const wsCtor = typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : void 0;
	const clientOptions = {
		skipConvexDeploymentUrlCheck: true,
		unsavedChangesWarning: false,
		logger: false,
		...wsCtor ? { webSocketConstructor: wsCtor } : {}
	};
	const wsClient = createWsClientImpl ? createWsClientImpl(transport.convexUrl, clientOptions) : new ConvexClientCtor(transport.convexUrl, clientOptions);
	if (transport.adminKey && typeof wsClient.setAdminAuth === "function") wsClient.setAdminAuth(transport.adminKey, transport.accountId ? buildActingAsIdentity(transport.accountId) : void 0);
	else if (transport.syncToken) wsClient.setAuth(async () => transport.syncToken);
	const cleanupHolder = {
		unsub: null,
		timer: null
	};
	try {
		const doc = await new Promise((resolve, reject) => {
			let settled = false;
			const finish = (fn) => {
				if (settled) return;
				settled = true;
				if (cleanupHolder.timer) clearTimeout(cleanupHolder.timer);
				fn();
			};
			cleanupHolder.timer = setTimeout(() => {
				finish(() => reject(/* @__PURE__ */ new Error(`Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`)));
			}, Math.max(100, timeoutMs));
			const rawUnsub = wsClient.onUpdate(makeFnRef("desktop:watchExec"), { execId }, (result) => {
				if (isRecord(result) && typeof result["status"] === "string" && TERMINAL_EXEC_STATUSES.has(result["status"])) finish(() => resolve(result));
			}, (err) => {
				finish(() => reject(err instanceof Error ? err : new Error(String(err))));
			});
			cleanupHolder.unsub = typeof rawUnsub === "function" ? rawUnsub : () => rawUnsub.unsubscribe();
		});
		let stdout = typeof doc["stdout"] === "string" ? doc["stdout"] : "";
		let stderr = typeof doc["stderr"] === "string" ? doc["stderr"] : "";
		const stdoutStorageId = doc["stdoutStorageId"];
		if (typeof stdoutStorageId === "string" && stdoutStorageId.length > 0) {
			const urlRes = await convexHttpCall(transport, "query", "events:getBlobUrl", { storageId: stdoutStorageId }, fetchImpl);
			if (urlRes.ok && typeof urlRes.value === "string" && urlRes.value.length > 0) {
				const blobRes = await fetchImpl(urlRes.value.startsWith("http://") || urlRes.value.startsWith("https://") ? urlRes.value : `${transport.convexUrl}${urlRes.value.startsWith("/") ? "" : "/"}${urlRes.value}`);
				if (blobRes.ok) {
					const text = await blobRes.text();
					const parsed = parseJsonSafe(text);
					if (parsed.ok && isRecord(parsed.value) && (typeof parsed.value["stdout"] === "string" || typeof parsed.value["stderr"] === "string")) {
						stdout = typeof parsed.value["stdout"] === "string" ? parsed.value["stdout"] : stdout;
						stderr = typeof parsed.value["stderr"] === "string" ? parsed.value["stderr"] : stderr;
					} else stdout = text;
				}
			}
		}
		const statusStr = String(doc["status"] ?? "failed");
		return {
			ok: statusStr === "completed",
			status: statusStr === "refused" ? 403 : statusStr === "timeout" ? 504 : 200,
			body: {
				ok: statusStr === "completed",
				requestId: doc["execId"],
				hostId: doc["hostId"],
				status: statusStr,
				exitCode: doc["exitCode"],
				signal: doc["signal"],
				stdout,
				stderr,
				truncated: Boolean(doc["truncated"]),
				durationMs: typeof doc["durationMs"] === "number" ? doc["durationMs"] : 0,
				...typeof doc["refusalCode"] === "string" && doc["refusalCode"] ? { code: doc["refusalCode"] } : {},
				...typeof doc["error"] === "string" && doc["error"] ? { error: doc["error"] } : {}
			}
		};
	} finally {
		if (cleanupHolder.timer) clearTimeout(cleanupHolder.timer);
		try {
			if (cleanupHolder.unsub) cleanupHolder.unsub();
		} catch {}
		await wsClient.close().catch(() => void 0);
	}
};
var listHostsConvex = async (transport, fetchImpl = fetch) => {
	const res = await convexHttpCall(transport, "query", "desktop:listHosts", {}, fetchImpl);
	if (!res.ok) return {
		ok: false,
		status: res.status,
		body: {
			error: res.error,
			...res.code ? { code: res.code } : {}
		}
	};
	return {
		ok: true,
		status: 200,
		body: { hosts: mapConvexSummariesToCliHosts(res.value) }
	};
};
var execConvex = async (transport, payload, deps = {}) => {
	const fetchImpl = deps.fetchImpl ?? fetch;
	const hostsRes = await listHostsConvex(transport, fetchImpl);
	if (!hostsRes.ok) return hostsRes;
	const picked = selectHost(Array.isArray(hostsRes.body["hosts"]) ? hostsRes.body["hosts"] : [], payload.hostId);
	if (!picked.ok) return {
		ok: false,
		status: picked.status,
		body: {
			code: picked.code,
			error: picked.error
		}
	};
	const host = picked.host;
	if (!host.online) return {
		ok: false,
		status: 503,
		body: {
			code: "offline",
			error: `Desktop host "${host.label || host.id}" is offline.`
		}
	};
	const grant = payload.grantId ? host.activeGrants.find((g) => g.id === payload.grantId) : host.activeGrants.find((g) => g.rights.includes("terminal") || g.rights.includes("operate"));
	if (!grant) return {
		ok: false,
		status: 403,
		body: {
			code: "revoked",
			error: `No active terminal grant found on host "${host.label || host.id}".`
		}
	};
	const timeoutMs = typeof payload.timeoutMs === "number" && Number.isFinite(payload.timeoutMs) ? Math.max(1e3, Math.min(18e4, Math.floor(payload.timeoutMs))) : 6e4;
	const enqueued = await convexHttpCall(transport, "mutation", "desktop:enqueueExec", {
		hostId: host.id,
		grantId: grant.id,
		epoch: typeof payload.epoch === "number" && Number.isFinite(payload.epoch) ? payload.epoch : grant.epoch,
		command: payload.command,
		...payload.cwd ? { cwd: payload.cwd } : {},
		timeoutMs
	}, fetchImpl);
	if (!enqueued.ok) return {
		ok: false,
		status: enqueued.status,
		body: {
			error: enqueued.error,
			...enqueued.code ? { code: enqueued.code } : {}
		}
	};
	const watched = await watchExecReactive({
		transport,
		execId: isRecord(enqueued.value) && typeof enqueued.value["execId"] === "string" ? enqueued.value["execId"] : "",
		timeoutMs: timeoutMs + 1e4,
		fetchImpl,
		createWsClientImpl: deps.createWsClientImpl ?? null,
		makeFunctionRefImpl: deps.makeFunctionRefImpl ?? null
	});
	if (watched.unavailable && transport.httpFallback) return requestJson(transport.httpFallback, "POST", transport.httpFallback.execPath, transport.httpFallback.accountId ? {
		...payload,
		accountId: transport.httpFallback.accountId
	} : payload, fetchImpl);
	if (watched.unavailable) return {
		ok: false,
		status: 502,
		body: { error: watched.error }
	};
	return {
		ok: watched.ok,
		status: watched.status,
		body: watched.body
	};
};
var listHostsAnyTransport = async (transport, deps = {}) => {
	const fetchImpl = deps.fetchImpl ?? fetch;
	if (transport.mode === "convex") {
		let res = await listHostsConvex(transport, fetchImpl);
		if (!res.ok && transport.httpFallback) res = await requestJson(transport.httpFallback, "GET", transport.httpFallback.hostsPath, void 0, fetchImpl);
		return res;
	}
	return requestJson(transport, "GET", transport.hostsPath, void 0, fetchImpl);
};
// src/standalone/oa-desktop/agent-q.ts
/**
* Local Programmatic Agent Q Control Subcommands for `oa-desktop` (`oa-desktop agent-q ...`).
*
* Zero cloud credentials required: auto-discovers the running OpenAgents Desktop
* loopback control server via `~/.openagents/desktop-control.json` (or
* `OPENAGENTS_DESKTOP_CONTROL_FILE` / `OA_USER_DATA_DIR` / `--control-file` / `--url` + `--token`).
*/
var isPidAlive = (pid) => {
	if (!Number.isInteger(pid) || pid <= 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return typeof err === "object" && err !== null && err.code === "EPERM";
	}
};
var resolveLocalDesktopControlEndpoint = (opts) => {
	const env = opts?.env ?? process.env;
	const explicitUrl = (opts?.url ?? env["OA_AGENT_Q_URL"] ?? "").trim().replace(/\/+$/, "");
	const explicitToken = (opts?.token ?? env["OA_AGENT_Q_TOKEN"] ?? "").trim();
	if (explicitUrl && explicitToken) return {
		baseUrl: explicitUrl,
		bearerToken: explicitToken,
		source: opts?.url ? "cli-flag" : "env"
	};
	const candidates = [];
	const push = (p) => {
		const clean = p?.trim();
		if (clean) candidates.push(node_path.default.resolve(clean));
	};
	push(opts?.controlFile);
	push(env["OPENAGENTS_DESKTOP_CONTROL_FILE"]);
	if (env["OA_USER_DATA_DIR"]?.trim()) push(node_path.default.join(env["OA_USER_DATA_DIR"].trim(), "desktop-control.json"));
	const home = env["HOME"]?.trim() || node_os.default.homedir();
	if (home) push(node_path.default.join(home, ".openagents", "desktop-control.json"));
	for (const filePath of candidates) try {
		if (!node_fs.default.existsSync(filePath)) continue;
		const parsed = parseJsonOrNull(node_fs.default.readFileSync(filePath, "utf8"));
		if (!isRecord(parsed)) continue;
		const baseUrl = typeof parsed["baseUrl"] === "string" ? parsed["baseUrl"].trim().replace(/\/+$/, "") : "";
		const bearerToken = typeof parsed["bearerToken"] === "string" ? parsed["bearerToken"].trim() : "";
		const pid = typeof parsed["pid"] === "number" ? parsed["pid"] : 0;
		if (!baseUrl || !bearerToken) continue;
		if (pid > 0 && !opts?.skipPidCheck && !isPidAlive(pid)) continue;
		return {
			baseUrl,
			bearerToken,
			source: filePath,
			...pid > 0 ? { pid } : {}
		};
	} catch {
		continue;
	}
	return null;
};
async function callControlJson(endpoint, method, route, body, timeoutMs = 18e4, fetchImpl = globalThis.fetch) {
	const resp = await fetchImpl(`${endpoint.baseUrl}${route}`, {
		method,
		headers: {
			authorization: `Bearer ${endpoint.bearerToken}`,
			"content-type": "application/json"
		},
		...body !== void 0 ? { body: JSON.stringify(body) } : {},
		signal: AbortSignal.timeout(timeoutMs)
	});
	const raw = await resp.text();
	const parsed = parseJsonOrNull(raw);
	return {
		ok: resp.ok,
		status: resp.status,
		body: isRecord(parsed) ? parsed : { raw }
	};
}
var agentQCliUsageText = () => "  oa-desktop agent-q status [--control-file PATH] [--url URL --token TOK] [--json]\n  oa-desktop agent-q hosts [--infer] [--refresh] [--qualify [HOST]] [--json]\n  oa-desktop agent-q sessions [--control-file PATH] [--url URL --token TOK] [--json]\n  oa-desktop agent-q run <prompt> [--session ID] [--cwd PATH] [--inference-host HOST] [--exec-host HOST] [--exec-cwd PATH] [--infer-invite-stdin] [--stream] [--headless|--sync-ui] [--timeout MS] [--json]\n  oa-desktop agent-q infer <connect|disconnect|status> [--infer-invite-stdin] [--session ID] [--json]\n  oa-desktop agent-q steer <message> [--session ID] [--headless|--sync-ui] [--json]\n  oa-desktop agent-q interrupt [--session ID] [--json]\n  oa-desktop agent-q ledger [--session ID] [--json]\n  oa-desktop agent-q delegates [--json]\n  oa-desktop agent-q delegate <antigravity|agy|claude> <prompt> [--session ID] [--mode read_only|worktree_patch|in_place] [--verify CMD] [--model ID] [--effort low|medium|high|max] [--cwd PATH] [--json]\n  oa-desktop agent-q tbench [task|random|list|verify|status|reset|stop] [--session ID] [--stream] [--headless|--sync-ui] [--json]\n  oa-desktop agent-q ui <select-model|select-conversation|set-cwd|set-routing|new-chat|focus> [VALUE] [--inference-host HOST] [--exec-host HOST] [--cwd PATH] [--json]\n";
var readProcessStdin = async () => {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
	return Buffer.concat(chunks).toString("utf8");
};
async function runAgentQSubcommand(argv, deps) {
	const writeOut = deps?.stdout ?? ((s) => process.stdout.write(s));
	const writeErr = deps?.stderr ?? ((s) => process.stderr.write(s));
	const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
	const action = argv[0] ?? "";
	if (!action || action === "-h" || action === "--help") {
		writeErr(`Usage:\n${agentQCliUsageText()}`);
		return 0;
	}
	let asJson = false;
	let stream = false;
	let inferInviteStdin = false;
	let syncUi = void 0;
	let sessionId = void 0;
	let cwd = void 0;
	let timeoutMs = void 0;
	let controlFile = void 0;
	let url = void 0;
	let token = void 0;
	let inferenceHost = void 0;
	let execHost = void 0;
	let execCwd = void 0;
	let refreshHosts = false;
	let qualifyFlag = false;
	let inferOnlyFilter = false;
	let delegateMode = void 0;
	let verifyCommand = void 0;
	let delegateModel = void 0;
	let delegateEffort = void 0;
	let fastPathRuleFile = void 0;
	let fastPathShadowFlag = false;
	let fastPathExpectFallthrough = false;
	const positionals = [];
	for (let i = 1; i < argv.length; i += 1) {
		const tok = argv[i];
		if (tok === void 0) continue;
		if (tok === "--json") {
			asJson = true;
			continue;
		}
		if (tok === "--stream") {
			stream = true;
			continue;
		}
		if (tok === "--infer-invite-stdin") {
			inferInviteStdin = true;
			continue;
		}
		if (tok === "--headless" || tok === "--no-sync-ui") {
			syncUi = false;
			continue;
		}
		if (tok === "--sync-ui") {
			syncUi = true;
			continue;
		}
		if (tok === "--session" && i + 1 < argv.length) {
			sessionId = argv[++i];
			continue;
		}
		if (tok === "--cwd" && i + 1 < argv.length) {
			cwd = argv[++i];
			continue;
		}
		if (tok === "--timeout" && i + 1 < argv.length) {
			timeoutMs = Number(argv[++i]);
			continue;
		}
		if (tok === "--control-file" && i + 1 < argv.length) {
			controlFile = argv[++i];
			continue;
		}
		if (tok === "--url" && i + 1 < argv.length) {
			url = argv[++i];
			continue;
		}
		if (tok === "--token" && i + 1 < argv.length) {
			token = argv[++i];
			continue;
		}
		if ((tok === "--inference-host" || tok === "--inference") && i + 1 < argv.length) {
			inferenceHost = argv[++i];
			continue;
		}
		if ((tok === "--exec-host" || tok === "--exec") && i + 1 < argv.length) {
			execHost = argv[++i];
			continue;
		}
		if (tok === "--exec-cwd" && i + 1 < argv.length) {
			execCwd = argv[++i];
			continue;
		}
		if (tok === "--refresh") {
			refreshHosts = true;
			continue;
		}
		if (tok === "--qualify") {
			qualifyFlag = true;
			continue;
		}
		if (tok === "--infer") {
			inferOnlyFilter = true;
			continue;
		}
		if (tok === "--mode" && i + 1 < argv.length) {
			delegateMode = argv[++i];
			continue;
		}
		if (tok === "--verify" && i + 1 < argv.length) {
			verifyCommand = argv[++i];
			continue;
		}
		if (tok === "--model" && i + 1 < argv.length) {
			delegateModel = argv[++i];
			continue;
		}
		if (tok === "--effort" && i + 1 < argv.length) {
			delegateEffort = argv[++i];
			continue;
		}
		if (tok === "--file" && i + 1 < argv.length) {
			fastPathRuleFile = argv[++i];
			continue;
		}
		if (tok === "--shadow") {
			fastPathShadowFlag = true;
			continue;
		}
		if (tok === "--expect-fallthrough") {
			fastPathExpectFallthrough = true;
			continue;
		}
		if (tok === "--") {
			positionals.push(...argv.slice(i + 1));
			break;
		}
		positionals.push(tok);
	}
	const endpoint = resolveLocalDesktopControlEndpoint({
		url,
		token,
		controlFile,
		env: deps?.env,
		skipPidCheck: deps?.skipPidCheck
	});
	if (!endpoint) {
		const errMsg = "No running OpenAgents Desktop control endpoint found (~/.openagents/desktop-control.json). Launch OpenAgents Desktop or pass --url and --token.";
		if (asJson) writeOut(`${JSON.stringify({
			ok: false,
			error: errMsg
		}, null, 2)}\n`);
		else writeErr(`oa-desktop agent-q error: ${errMsg}\n`);
		return 1;
	}
	if (action === "status") {
		const res = await callControlJson(endpoint, "GET", "/v1/status", void 0, 1e4, fetchImpl);
		if (asJson) {
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (!res.ok) {
			writeErr(`oa-desktop agent-q status failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return 1;
		}
		writeOut(`ONLINE  pid=${String(res.body["pid"] ?? "")}  mode=${String(res.body["hostMode"] ?? "")}  model=${String(res.body["selectedModel"] ?? "")}  sessions=${String(res.body["sessionCount"] ?? 0)}\n  cwd:      ${String(res.body["activeCwd"] ?? "")}\n  endpoint: ${endpoint.baseUrl} (${endpoint.source})\n`);
		return 0;
	}
	if (action === "hosts") {
		if (qualifyFlag) {
			const target = positionals[0] ?? inferenceHost;
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/hosts/qualify", target ? { host: target } : {}, 6e4, fetchImpl);
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		const res = await callControlJson(endpoint, "GET", `/v1/agent-q/hosts${refreshHosts ? "?refresh=1" : ""}`, void 0, 15e3, fetchImpl);
		if (asJson) {
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (!res.ok) {
			writeErr(`oa-desktop agent-q hosts failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return 1;
		}
		const rawHosts = Array.isArray(res.body["hosts"]) ? res.body["hosts"] : [];
		const hosts = inferOnlyFilter ? rawHosts.filter((h) => isRecord(h) && (h["backend"] === "cuda" || h["backend"] === "metal" || h["online"] === true)) : rawHosts;
		const routing = isRecord(res.body["routing"]) ? res.body["routing"] : null;
		if (routing) writeOut(`ROUTING  brain=${String(routing["inferenceTarget"] ?? "local")}  tools=${String(routing["executionTarget"] ?? "local")} (${String(routing["executionCwd"] ?? "")})  cost=$0.00\n`);
		if (hosts.length === 0) {
			writeOut("No connected Tailscale inference hosts found.\n");
			return 0;
		}
		for (const h of hosts) {
			if (!isRecord(h)) continue;
			writeOut(`  ${String(h["hostLabel"] ?? h["hostId"] ?? "host")}  state=${String(h["state"] ?? "")}  backend=${String(h["backend"] ?? "")}  gpu=${String(h["gpuName"] ?? "-")}  rtt=${String(h["rttMs"] ?? "-")}ms  url=${String(h["baseUrl"] ?? "")}\n`);
		}
		return 0;
	}
	if (action === "sessions") {
		const res = await callControlJson(endpoint, "GET", "/v1/agent-q/sessions", void 0, 1e4, fetchImpl);
		if (asJson) {
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (!res.ok) {
			writeErr(`oa-desktop agent-q sessions failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return 1;
		}
		const list = Array.isArray(res.body["sessions"]) ? res.body["sessions"] : [];
		if (list.length === 0) {
			writeOut("No Agent Q sessions recorded yet.\n");
			return 0;
		}
		for (const s of list) {
			if (!isRecord(s)) continue;
			writeOut(`${String(s["status"] ?? "idle").padEnd(9)} id=${String(s["id"] ?? "")}  origin=${String(s["origin"] ?? "")}  msgs=${String(s["messageCount"] ?? 0)}  title="${String(s["title"] ?? "")}"\n`);
		}
		return 0;
	}
	if (action === "ledger") {
		const res = await callControlJson(endpoint, "GET", sessionId ? `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/ledger` : "/v1/agent-q/ledger", void 0, 1e4, fetchImpl);
		if (asJson) {
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (!res.ok) {
			writeErr(`oa-desktop agent-q ledger failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return 1;
		}
		const xml = typeof res.body["epochLedgerXml"] === "string" ? res.body["epochLedgerXml"] : "";
		writeOut(xml ? `${xml}\n` : `${JSON.stringify(res.body, null, 2)}\n`);
		return 0;
	}
	if (action === "infer") {
		const sub = (positionals[0] ?? "status").toLowerCase();
		if (sub === "status") {
			const res = await callControlJson(endpoint, "GET", sessionId ? `/v1/agent-q/infer/status?sessionId=${encodeURIComponent(sessionId)}` : "/v1/agent-q/infer/status", void 0, 1e4, fetchImpl);
			if (asJson) {
				writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
				return res.ok ? 0 : 1;
			}
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (sub === "disconnect" || sub === "local") {
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/infer/disconnect", sessionId ? { sessionId } : {}, 1e4, fetchImpl);
			if (asJson) {
				writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
				return res.ok ? 0 : 1;
			}
			writeOut(res.body["disconnected"] === true ? "Disconnected Cloud GPU E2EE tunnel.\n" : "No active Cloud GPU tunnel.\n");
			return res.ok ? 0 : 1;
		}
		if (sub === "connect") {
			const envInvite = (deps?.env ?? process.env)["OA_INFER_INVITE"]?.trim() ?? "";
			const invite = inferInviteStdin ? (await (deps?.readStdin ?? readProcessStdin)()).trim() : envInvite || positionals[1]?.trim() || "";
			if (!invite) {
				writeErr("oa-desktop agent-q infer connect requires --infer-invite-stdin or OA_INFER_INVITE.\n");
				return 2;
			}
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/infer/connect", {
				invite,
				...sessionId ? { sessionId } : {}
			}, 15e3, fetchImpl);
			if (asJson) {
				writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
				return res.ok ? 0 : 1;
			}
			if (!res.ok) {
				writeErr(`oa-desktop agent-q infer connect failed: ${String(res.body["error"] ?? res.status)}\n`);
				return 1;
			}
			writeOut("Connected Cloud GPU E2EE tunnel (invite burned & redacted).\n");
			return 0;
		}
		writeErr(`Unknown infer subcommand: ${sub} (expected connect | disconnect | status)\n`);
		return 2;
	}
	if (action === "run" || action === "tbench") {
		const rawPrompt = positionals.join(" ").trim();
		const prompt = action === "tbench" ? rawPrompt.length > 0 ? `/tbench ${rawPrompt}` : "/tbench list" : rawPrompt;
		if (!prompt) {
			writeErr("oa-desktop agent-q run requires a prompt.\n");
			return 2;
		}
		const envInvite = (deps?.env ?? process.env)["OA_INFER_INVITE"]?.trim() ?? "";
		const cloudInvite = inferInviteStdin ? (await (deps?.readStdin ?? readProcessStdin)()).trim() : envInvite;
		let targetSessionId = sessionId?.trim() ?? "";
		if (!targetSessionId) {
			const created = await callControlJson(endpoint, "POST", "/v1/agent-q/sessions", {
				model: "agent-q/agent-q",
				...cwd ? { cwd } : {},
				...syncUi !== void 0 ? { syncUi } : {}
			}, 15e3, fetchImpl);
			if (!created.ok || !isRecord(created.body["session"])) {
				writeErr(`oa-desktop agent-q run failed creating session (${created.status})\n`);
				return 1;
			}
			targetSessionId = String(created.body["session"]["id"] ?? "");
		}
		if (cloudInvite.length > 0) {
			const connRes = await callControlJson(endpoint, "POST", "/v1/agent-q/infer/connect", {
				invite: cloudInvite,
				sessionId: targetSessionId
			}, 15e3, fetchImpl);
			if (!connRes.ok) {
				writeErr(`oa-desktop agent-q run failed claiming cloud GPU invite: ${String(connRes.body["error"] ?? connRes.status)}\n`);
				return 1;
			}
		}
		if (stream) {
			const effectiveTimeout = timeoutMs ?? 18e4;
			const resp = await fetchImpl(`${endpoint.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/turns`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${endpoint.bearerToken}`,
					"content-type": "application/json",
					accept: "text/event-stream"
				},
				body: JSON.stringify({
					prompt,
					model: "agent-q/agent-q",
					...cwd ? { cwd } : {},
					...inferenceHost ? { inferenceHost } : {},
					...execHost ? { executionHost: execHost } : {},
					...execCwd ? { executionCwd: execCwd } : {},
					...syncUi !== void 0 ? { syncUi } : {},
					...timeoutMs !== void 0 ? { timeoutMs } : {},
					stream: true
				}),
				signal: AbortSignal.timeout(effectiveTimeout + 5e3)
			});
			if (!resp.ok || !resp.body) {
				writeErr(`oa-desktop agent-q run stream failed (${resp.status})\n`);
				return 1;
			}
			const reader = resp.body.getReader();
			const decoder = new TextDecoder();
			let buf = "";
			let finalResult = null;
			try {
				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					buf += decoder.decode(value, { stream: true });
					while (true) {
						const idx = buf.indexOf("\n\n");
						if (idx < 0) break;
						const frame = buf.slice(0, idx);
						buf = buf.slice(idx + 2);
						for (const line of frame.split(/\r?\n/)) {
							if (!line.startsWith("data:")) continue;
							const data = line.slice(5).trim();
							if (!data || data === "[DONE]") continue;
							const ev = parseJsonOrNull(data);
							if (!isRecord(ev)) continue;
							if (asJson) writeOut(`${JSON.stringify(ev)}\n`);
							else if (ev["type"] === "engine_event" && isRecord(ev["event"])) {
								const inner = ev["event"];
								if (inner["kind"] === "reply" && typeof inner["text"] === "string") writeOut(inner["text"]);
								else if (inner["kind"] === "command" && typeof inner["command"] === "string") writeErr(`\n[tool:bash] ${inner["command"]} (exit ${String(inner["exit"] ?? 0)})\n`);
								else if (inner["kind"] === "view" && typeof inner["path"] === "string") writeErr(`\n[tool:read] ${inner["path"]}\n`);
							}
							if (ev["type"] === "turn_completed" && isRecord(ev["result"])) finalResult = ev["result"];
						}
					}
				}
			} finally {
				await reader.cancel().catch(() => void 0);
			}
			if (!asJson) writeOut("\n");
			return finalResult && finalResult["ok"] === false ? 1 : 0;
		}
		const res = await callControlJson(endpoint, "POST", `/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/turns`, {
			prompt,
			model: "agent-q/agent-q",
			...cwd ? { cwd } : {},
			...inferenceHost ? { inferenceHost } : {},
			...execHost ? { executionHost: execHost } : {},
			...execCwd ? { executionCwd: execCwd } : {},
			...syncUi !== void 0 ? { syncUi } : {},
			...timeoutMs !== void 0 ? { timeoutMs } : {},
			stream: false
		}, (timeoutMs ?? 18e4) + 5e3, fetchImpl);
		if (asJson) {
			writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok && res.body["ok"] !== false ? 0 : 1;
		}
		if (!res.ok || res.body["ok"] === false) {
			writeErr(`oa-desktop agent-q run failed: ${String(res.body["errorText"] || res.body["error"] || res.status)}\n`);
			return 1;
		}
		writeOut(`${String(res.body["reply"] ?? "")}\n`);
		return 0;
	}
	if (action === "steer") {
		const message = positionals.join(" ").trim();
		if (!message) {
			writeErr("oa-desktop agent-q steer requires a message.\n");
			return 2;
		}
		let targetSessionId = sessionId?.trim() ?? "";
		if (!targetSessionId) {
			const st = await callControlJson(endpoint, "GET", "/v1/status", void 0, 5e3, fetchImpl);
			targetSessionId = String(st.body["activeConversationId"] ?? "").trim();
		}
		if (!targetSessionId) {
			writeErr("oa-desktop agent-q steer requires --session ID when no active conversation is set.\n");
			return 2;
		}
		const res = await callControlJson(endpoint, "POST", `/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/steer`, {
			message,
			...syncUi !== void 0 ? { syncUi } : {}
		}, 15e3, fetchImpl);
		if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
		else if (res.ok) writeOut(`Steered session ${targetSessionId}.\n`);
		else writeErr(`oa-desktop agent-q steer failed (${res.status})\n`);
		return res.ok ? 0 : 1;
	}
	if (action === "interrupt") {
		let targetSessionId = sessionId?.trim() ?? "";
		if (!targetSessionId) {
			const st = await callControlJson(endpoint, "GET", "/v1/status", void 0, 5e3, fetchImpl);
			targetSessionId = String(st.body["activeConversationId"] ?? "").trim();
		}
		if (!targetSessionId) {
			writeErr("oa-desktop agent-q interrupt requires --session ID when no active conversation is set.\n");
			return 2;
		}
		const res = await callControlJson(endpoint, "POST", `/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/interrupt`, {}, 1e4, fetchImpl);
		if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
		else if (res.ok) writeOut(`Interrupted session ${targetSessionId}.\n`);
		else writeErr(`oa-desktop agent-q interrupt failed (${res.status})\n`);
		return res.ok ? 0 : 1;
	}
	if (action === "delegates") {
		const res = await callControlJson(endpoint, "GET", "/v1/agent-q/delegates", void 0, 25e3, fetchImpl);
		if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
		else if (res.ok) {
			const enabled = Array.isArray(res.body["enabledTargets"]) ? res.body["enabledTargets"].join(", ") : "(none)";
			const agy = isRecord(res.body["antigravity"]) ? res.body["antigravity"] : null;
			const claude = isRecord(res.body["claude"]) ? res.body["claude"] : null;
			writeOut([
				`Enabled targets: ${enabled || "(none)"}`,
				`Antigravity: ${agy ? `ready=${String(agy["ready"])} version=${String(agy["detectedVersion"] ?? "n/a")} auth=${String(agy["authMode"] ?? "n/a")}` : "unmounted"}`,
				`Claude SDK:  ${claude ? `ready=${String(claude["ready"])} version=${String(claude["detectedVersion"] ?? "n/a")} auth=${String(claude["authMode"] ?? "n/a")}` : "unmounted"}`
			].join("\n") + "\n");
		} else writeErr(`oa-desktop agent-q delegates failed (${res.status})\n`);
		return res.ok ? 0 : 1;
	}
	if (action === "delegate") {
		const rawTarget = (positionals[0] ?? "").trim().toLowerCase();
		const target = rawTarget === "antigravity" || rawTarget === "agy" ? "antigravity" : rawTarget === "claude" ? "claude" : "";
		const promptText = positionals.slice(1).join(" ").trim();
		if (!target || !promptText) {
			writeErr(`oa-desktop agent-q delegate requires <antigravity|agy|claude> <prompt>.\n${agentQCliUsageText()}`);
			return 2;
		}
		const res = await callControlJson(endpoint, "POST", sessionId ? `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/delegate` : "/v1/agent-q/delegate", {
			target,
			prompt: promptText,
			...delegateMode ? { mode: delegateMode } : {},
			...verifyCommand ? { verifyCommand } : {},
			...delegateModel ? { model: delegateModel } : {},
			...delegateEffort ? { effort: delegateEffort } : {},
			...cwd ? { cwd } : {},
			...syncUi !== void 0 ? { syncUi } : {}
		}, timeoutMs ?? 3e5, fetchImpl);
		if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
		else {
			const receipt = isRecord(res.body["receipt"]) ? res.body["receipt"] : {};
			const handle = String(receipt["handle"] ?? "sub-01");
			const landing = String(receipt["patchLandingStatus"] ?? "unknown");
			const costNum = typeof receipt["costUsd"] === "number" ? receipt["costUsd"] : 0;
			const files = Array.isArray(receipt["changedFiles"]) ? receipt["changedFiles"].join(", ") : "";
			writeOut([
				`[${handle} · ${target} · ${landing} · $${costNum.toFixed(2)}]`,
				...files ? [`Changed files: ${files}`] : [],
				String(res.body["summaryText"] ?? "")
			].join("\n") + "\n");
		}
		return res.ok && res.body["ok"] !== false ? 0 : 1;
	}
	if (action === "fastpath") {
		const fpSub = (positionals[0] ?? "list").toLowerCase();
		const fpRest = positionals.slice(1);
		if (fpSub === "list") {
			const res = await callControlJson(endpoint, "GET", "/v1/agent-q/fastpath/rules", void 0, 15e3, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) {
				const rules = Array.isArray(res.body["rules"]) ? res.body["rules"] : [];
				writeOut(`Agent Q Fast-Path rules (${rules.length}, enabled=${String(res.body["enabled"])}):\n`);
				for (const r of rules) writeOut(`  - ${String(r["id"])} [${String(r["tier"])} · ${String(r["mode"])} · p=${String(r["priority"])}]\n`);
			} else writeErr(`oa-desktop agent-q fastpath list failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return res.ok ? 0 : 1;
		}
		if (fpSub === "test") {
			const promptText = fpRest.join(" ").trim();
			if (!promptText) {
				writeErr("Usage: oa-desktop agent-q fastpath test <prompt> [--expect-fallthrough] [--json]\n");
				return 2;
			}
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/test", {
				prompt: promptText,
				...cwd ? { cwd } : {},
				...sessionId ? { conversationId: sessionId } : {}
			}, 15e3, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) {
				writeOut(`verdict=${String(res.body["verdict"])} rule=${String(res.body["ruleId"] ?? "none")} tier=${String(res.body["tier"] ?? "none")} elapsed=${String(res.body["elapsedMs"])}ms\n`);
				if (typeof res.body["predictedReply"] === "string") writeOut(`reply: ${res.body["predictedReply"]}\n`);
			} else writeErr(`oa-desktop agent-q fastpath test failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			if (!res.ok) return 1;
			if (fastPathExpectFallthrough && res.body["verdict"] !== "fallthrough") {
				writeErr(`Expected fallthrough, got verdict=${String(res.body["verdict"])} (${String(res.body["ruleId"])})\n`);
				return 1;
			}
			return 0;
		}
		if (fpSub === "add") {
			const filePath = (fastPathRuleFile ?? fpRest[0] ?? "").trim();
			if (!filePath) {
				writeErr("Usage: oa-desktop agent-q fastpath add --file <rule.json> [--shadow] [--json]\n");
				return 2;
			}
			const parsed = JSON.parse(node_fs.default.readFileSync(node_path.default.resolve(filePath), "utf8"));
			if (fastPathShadowFlag) parsed["mode"] = "shadow";
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/rules", { rule: parsed }, 15e3, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) writeOut(`registered fastpath rule\n`);
			else writeErr(`oa-desktop agent-q fastpath add failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return res.ok ? 0 : 1;
		}
		if (fpSub === "enable" || fpSub === "disable" || fpSub === "shadow") {
			const ruleId = (fpRest[0] ?? "").trim();
			if (!ruleId) {
				writeErr(`Usage: oa-desktop agent-q fastpath ${fpSub} <rule-id>\n`);
				return 2;
			}
			const mode = fpSub === "enable" ? "active" : fpSub === "disable" ? "disabled" : "shadow";
			const res = await callControlJson(endpoint, "PATCH", `/v1/agent-q/fastpath/rules/${encodeURIComponent(ruleId)}`, { mode }, 15e3, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) writeOut(`ok (${ruleId} -> ${mode})\n`);
			else writeErr(`oa-desktop agent-q fastpath ${fpSub} failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return res.ok ? 0 : 1;
		}
		if (fpSub === "remove") {
			const ruleId = (fpRest[0] ?? "").trim();
			if (!ruleId) {
				writeErr("Usage: oa-desktop agent-q fastpath remove <rule-id>\n");
				return 2;
			}
			const res = await callControlJson(endpoint, "DELETE", `/v1/agent-q/fastpath/rules/${encodeURIComponent(ruleId)}`, void 0, 15e3, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) writeOut(`removed ${ruleId}: ${String(res.body["removed"])}\n`);
			else writeErr(`oa-desktop agent-q fastpath remove failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return res.ok ? 0 : 1;
		}
		if (fpSub === "stats") {
			const res = await callControlJson(endpoint, "GET", "/v1/agent-q/fastpath/telemetry", void 0, 15e3, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) writeOut(`Fast-Path telemetry: hits=${String(res.body["totalHits"])} shadow=${String(res.body["totalShadowHits"])} savedMs=${String(res.body["totalEstimatedSavedMs"])} escalations=${String(res.body["totalExplicitEscalations"])}\n`);
			else writeErr(`oa-desktop agent-q fastpath stats failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return res.ok ? 0 : 1;
		}
		if (fpSub === "verify") {
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/verify", {}, 3e4, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok && res.body["ok"] === true) writeOut(`Fast-Path anti-hijack verification PASSED (${String(res.body["checkedRules"])} rules, ${String(res.body["antiHijackCasesChecked"])} adversarial cases, 0 false positives)\n`);
			else writeErr(`Fast-Path verification FAILED: ${JSON.stringify(res.body)}\n`);
			return res.ok && res.body["ok"] === true ? 0 : 1;
		}
		if (fpSub === "mine") {
			const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/mine", {}, 3e4, fetchImpl);
			if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
			else if (res.ok) writeOut(`Mined ${String(res.body["count"] ?? 0)} fast-path candidates from ${String(res.body["scannedTurns"] ?? 0)} turns.\n`);
			else writeErr(`oa-desktop agent-q fastpath mine failed (${res.status}): ${JSON.stringify(res.body)}\n`);
			return res.ok ? 0 : 1;
		}
		writeErr(`Unknown fastpath subcommand: ${fpSub}\n`);
		return 2;
	}
	if (action === "ui") {
		const uiVerb = positionals[0] ?? "";
		const uiVal = positionals.slice(1).join(" ").trim();
		let payload = null;
		if (uiVerb === "select-model") payload = {
			action: "select_model",
			model: uiVal || "agent-q/agent-q"
		};
		else if (uiVerb === "select-conversation") payload = {
			action: "select_conversation",
			conversationId: uiVal
		};
		else if (uiVerb === "set-cwd") payload = {
			action: "set_cwd",
			cwd: uiVal
		};
		else if (uiVerb === "set-routing") {
			const results = { ok: true };
			if (inferenceHost) {
				const r1 = await callControlJson(endpoint, "POST", "/v1/ui/control", {
					action: "set_inference_target",
					target: inferenceHost,
					...sessionId ? { conversationId: sessionId } : {}
				}, 15e3, fetchImpl);
				results["inference"] = r1.body;
				if (!r1.ok) results["ok"] = false;
			}
			if (execHost) {
				const r2 = await callControlJson(endpoint, "POST", "/v1/ui/control", {
					action: "set_execution_target",
					target: execHost,
					...execCwd ?? cwd ? { cwd: execCwd ?? cwd } : {},
					...sessionId ? { conversationId: sessionId } : {}
				}, 15e3, fetchImpl);
				results["execution"] = r2.body;
				if (!r2.ok) results["ok"] = false;
			}
			if (asJson) writeOut(`${JSON.stringify(results, null, 2)}\n`);
			else writeOut(`ok (set-routing)\n`);
			return results["ok"] === true ? 0 : 1;
		} else if (uiVerb === "new-chat") payload = { action: "new_chat" };
		else if (uiVerb === "focus") payload = { action: "focus_window" };
		if (!payload) {
			writeErr(`Unknown ui command: ${uiVerb}\n${agentQCliUsageText()}`);
			return 2;
		}
		const res = await callControlJson(endpoint, "POST", "/v1/ui/control", payload, 15e3, fetchImpl);
		if (asJson) writeOut(`${JSON.stringify(res.body, null, 2)}\n`);
		else if (res.ok) writeOut(`ok (${uiVerb})\n`);
		else writeErr(`oa-desktop agent-q ui failed (${res.status}): ${JSON.stringify(res.body)}\n`);
		return res.ok ? 0 : 1;
	}
	writeErr(`Unknown agent-q subcommand: ${action}\n${agentQCliUsageText()}`);
	return 2;
}
// src/standalone/oa-desktop/doctor.ts
/**
* Single-shot read-only health & topology probe (`oa-desktop doctor --json`).
*
* Designed for external agents following `https://openagents.com/AGENTS.md`:
*  - Discovers `~/.openagents/desktop-control.json` (or `--control-file` / `--url` + `--token`).
*  - Probes `/v1/status`, `/v1/agent-q/infer/status`, `/v1/agent-q/hosts`, and `/v1/agent-q/delegates`.
*  - NEVER prints or serializes `bearerToken` or any `oat1_` invite secret.
*  - Returns deterministic JSON even when OpenAgents Desktop is not running.
*/
var strOrNull = (value) => typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
var numOrNull = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
var boolOrNull = (value) => typeof value === "boolean" ? value : null;
async function probeGetJson(endpoint, route, fetchImpl, timeoutMs = 5e3) {
	try {
		const resp = await fetchImpl(`${endpoint.baseUrl}${route}`, {
			method: "GET",
			headers: {
				authorization: `Bearer ${endpoint.bearerToken}`,
				accept: "application/json"
			},
			signal: AbortSignal.timeout(timeoutMs)
		});
		const parsed = parseJsonOrNull(await resp.text());
		return {
			ok: resp.ok,
			body: isRecord(parsed) ? parsed : null
		};
	} catch {
		return {
			ok: false,
			body: null
		};
	}
}
var readControlMetadataUrls = (endpoint) => {
	const fallback = {
		mcpUrl: `${endpoint.baseUrl}/mcp/openagents`,
		openAiBaseUrl: `${endpoint.baseUrl}/v1`
	};
	if (!endpoint.source.endsWith(".json")) return fallback;
	try {
		const parsed = parseJsonOrNull(node_fs.default.readFileSync(endpoint.source, "utf8"));
		if (!isRecord(parsed)) return fallback;
		return {
			mcpUrl: strOrNull(parsed["mcpUrl"]) ?? fallback.mcpUrl,
			openAiBaseUrl: strOrNull(parsed["openAiBaseUrl"]) ?? fallback.openAiBaseUrl
		};
	} catch {
		return fallback;
	}
};
var parseDelegateAvailability = (body, keys) => {
	if (!body) return {
		available: false,
		version: null
	};
	const list = Array.isArray(body["delegates"]) ? body["delegates"] : Array.isArray(body["providers"]) ? body["providers"] : [];
	for (const entry of list) {
		if (!isRecord(entry)) continue;
		const id = (strOrNull(entry["id"]) ?? strOrNull(entry["provider"]) ?? "").toLowerCase();
		if (!keys.includes(id)) continue;
		return {
			available: entry["available"] === true || entry["installed"] === true || entry["ready"] === true || entry["status"] === "ready" || entry["status"] === "available",
			version: strOrNull(entry["version"])
		};
	}
	for (const key of keys) {
		const direct = body[key];
		if (isRecord(direct)) return {
			available: direct["available"] === true || direct["installed"] === true || direct["ready"] === true,
			version: strOrNull(direct["version"])
		};
	}
	return {
		available: false,
		version: null
	};
};
var collectDesktopDoctorReport = async (opts, deps) => {
	const env = deps?.env ?? process.env;
	const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
	const endpoint = resolveLocalDesktopControlEndpoint({
		controlFile: opts.controlFile,
		url: opts.url,
		token: opts.token,
		env,
		skipPidCheck: Boolean(opts.url)
	});
	if (!endpoint) {
		const macHint = node_os.default.platform() === "darwin" ? "open -a OpenAgents" : "Launch OpenAgents Desktop, then re-run `oa-desktop doctor --json`";
		const defaultControlPath = node_path.default.join(env["HOME"]?.trim() || node_os.default.homedir(), ".openagents", "desktop-control.json");
		return {
			ok: false,
			desktopRunning: false,
			platform: `${node_os.default.platform()}/${node_os.default.arch()}`,
			mode: {
				track: "local",
				egressPolicy: "local_with_byo",
				localReady: false,
				proReady: false
			},
			control: {
				found: false,
				source: node_fs.default.existsSync(defaultControlPath) ? defaultControlPath : null,
				baseUrl: null,
				mcpUrl: null,
				openAiBaseUrl: null,
				pid: null,
				tokenPresent: false
			},
			agentQ: {
				reachable: false,
				selectedModel: null,
				activeCwd: null,
				appVersion: null,
				sidecarReady: null,
				maxSlots: null,
				mtpReady: null
			},
			routing: {
				inferenceTarget: null,
				executionTarget: null,
				executionCwd: null,
				remoteInferenceActive: false,
				tailnetHostsCount: 0
			},
			delegates: {
				antigravity: {
					available: false,
					version: null
				},
				claude: {
					available: false,
					version: null
				}
			},
			nextSteps: [{
				code: "launch_desktop",
				command: macHint,
				summary: "OpenAgents Desktop loopback control manifest not active; start OpenAgents Desktop."
			}]
		};
	}
	const urls = readControlMetadataUrls(endpoint);
	const [statusRes, inferRes, hostsRes, delegatesRes] = await Promise.all([
		probeGetJson(endpoint, "/v1/status", fetchImpl),
		probeGetJson(endpoint, "/v1/agent-q/infer/status", fetchImpl),
		probeGetJson(endpoint, "/v1/agent-q/hosts", fetchImpl),
		probeGetJson(endpoint, "/v1/agent-q/delegates", fetchImpl)
	]);
	const statusBody = statusRes.body;
	const sidecar = isRecord(statusBody?.["sidecar"]) ? statusBody["sidecar"] : isRecord(statusBody?.["qwen4"]) ? statusBody["qwen4"] : null;
	const routingFromStatus = isRecord(statusBody?.["routing"]) ? statusBody["routing"] : null;
	const routingFromInfer = isRecord(inferRes.body?.["routing"]) ? inferRes.body["routing"] : inferRes.body;
	const hostsList = Array.isArray(hostsRes.body?.["hosts"]) ? hostsRes.body["hosts"] : [];
	const inferenceTarget = strOrNull(routingFromInfer?.["inferenceTarget"]) ?? strOrNull(routingFromStatus?.["inferenceTarget"]) ?? "local";
	const executionTarget = strOrNull(routingFromInfer?.["executionTarget"]) ?? strOrNull(routingFromStatus?.["executionTarget"]) ?? "local";
	const executionCwd = strOrNull(routingFromInfer?.["executionCwd"]) ?? strOrNull(routingFromStatus?.["executionCwd"]) ?? strOrNull(statusBody?.["activeCwd"]);
	const sidecarReady = boolOrNull(sidecar?.["ready"]) ?? boolOrNull(sidecar?.["running"]) ?? boolOrNull(statusBody?.["sidecarReady"]);
	const nextSteps = [];
	if (!statusRes.ok) nextSteps.push({
		code: "desktop_unreachable",
		command: "oa-desktop doctor --json",
		summary: "Found control manifest but GET /v1/status failed; verify OpenAgents Desktop is responsive."
	});
	else if (sidecarReady === false && inferenceTarget === "local") nextSteps.push({
		code: "local_sidecar_not_ready",
		command: "oa-desktop agent-q infer status --json",
		summary: "Local psionic-qwen4-serve is not ready yet; wait for warmup or connect a remote GPU."
	});
	const track = strOrNull(statusBody?.["runtimeTrack"] ?? statusBody?.["track"]) === "pro" ? "pro" : "local";
	const rawEgress = strOrNull(statusBody?.["egressPolicy"]);
	const egressPolicy = rawEgress === "strict_local" ? "strict_local" : rawEgress === "pro_cloud" && track === "pro" ? "pro_cloud" : track === "pro" ? "pro_cloud" : "local_with_byo";
	return {
		ok: statusRes.ok,
		desktopRunning: statusRes.ok,
		platform: `${node_os.default.platform()}/${node_os.default.arch()}`,
		mode: {
			track,
			egressPolicy,
			localReady: statusRes.ok,
			proReady: statusRes.ok && track === "pro"
		},
		control: {
			found: true,
			source: endpoint.source,
			baseUrl: endpoint.baseUrl,
			mcpUrl: urls.mcpUrl,
			openAiBaseUrl: urls.openAiBaseUrl,
			pid: endpoint.pid ?? null,
			tokenPresent: endpoint.bearerToken.length > 0
		},
		agentQ: {
			reachable: statusRes.ok,
			selectedModel: strOrNull(statusBody?.["selectedModel"]),
			activeCwd: strOrNull(statusBody?.["activeCwd"]),
			appVersion: strOrNull(statusBody?.["appVersion"]),
			sidecarReady,
			maxSlots: numOrNull(sidecar?.["maxSlots"] ?? sidecar?.["max_slots"]),
			mtpReady: boolOrNull(sidecar?.["mtpReady"] ?? sidecar?.["mtp_ready"])
		},
		routing: {
			inferenceTarget,
			executionTarget,
			executionCwd,
			remoteInferenceActive: inferenceTarget !== "local",
			tailnetHostsCount: hostsList.length
		},
		delegates: {
			antigravity: parseDelegateAvailability(delegatesRes.body, ["antigravity", "agy"]),
			claude: parseDelegateAvailability(delegatesRes.body, ["claude", "claude-sdk"])
		},
		nextSteps
	};
};
var doctorCliUsageText = () => "  oa-desktop doctor [--control-file PATH] [--url URL --token TOK] [--json]\n";
var runDoctorSubcommand = async (argv, deps) => {
	const writeOut = deps?.stdout ?? ((s) => process.stdout.write(s));
	const writeErr = deps?.stderr ?? ((s) => process.stderr.write(s));
	let controlFile = void 0;
	let url = void 0;
	let token = void 0;
	let asJson = false;
	for (let i = 0; i < argv.length; i += 1) {
		const tok = argv[i] ?? "";
		if (tok === "-h" || tok === "--help") {
			writeErr(`Usage:\n${doctorCliUsageText()}`);
			return 0;
		}
		if (tok === "--json") {
			asJson = true;
			continue;
		}
		if (tok === "--control-file" && i + 1 < argv.length) {
			controlFile = argv[++i];
			continue;
		}
		if (tok === "--url" && i + 1 < argv.length) {
			url = argv[++i];
			continue;
		}
		if (tok === "--token" && i + 1 < argv.length) {
			token = argv[++i];
			continue;
		}
	}
	const report = await collectDesktopDoctorReport({
		controlFile,
		url,
		token
	}, deps);
	if (asJson) {
		writeOut(`${JSON.stringify(report, null, 2)}\n`);
		return 0;
	}
	writeOut(`DESKTOP   running=${report.desktopRunning}  platform=${report.platform}  control=${report.control.baseUrl ?? "none"}\nAGENT-Q   model=${report.agentQ.selectedModel ?? "n/a"}  cwd=${report.agentQ.activeCwd ?? "n/a"}  sidecar=${String(report.agentQ.sidecarReady ?? "n/a")}\nROUTING   brain=${report.routing.inferenceTarget ?? "n/a"}  tools=${report.routing.executionTarget ?? "n/a"}  tailnet_hosts=${report.routing.tailnetHostsCount}\nDELEGATES agy=${report.delegates.antigravity.available}${report.delegates.antigravity.version ? `(${report.delegates.antigravity.version})` : ""}  claude=${report.delegates.claude.available}${report.delegates.claude.version ? `(${report.delegates.claude.version})` : ""}\n`);
	for (const step of report.nextSteps) writeOut(`NEXT      [${step.code}] ${step.summary}${step.command ? ` -> ${step.command}` : ""}\n`);
	return report.ok ? 0 : 1;
};
// src/standalone/oa-desktop/qr.ts
var VERSION_EC_L = [
	[
		0,
		0,
		0,
		0,
		0,
		0
	],
	[
		26,
		7,
		1,
		19,
		0,
		0
	],
	[
		44,
		10,
		1,
		34,
		0,
		0
	],
	[
		70,
		15,
		1,
		55,
		0,
		0
	],
	[
		100,
		20,
		1,
		80,
		0,
		0
	],
	[
		134,
		26,
		1,
		108,
		0,
		0
	],
	[
		172,
		18,
		2,
		68,
		0,
		0
	],
	[
		196,
		20,
		2,
		78,
		0,
		0
	],
	[
		242,
		24,
		2,
		97,
		0,
		0
	],
	[
		292,
		30,
		2,
		116,
		0,
		0
	],
	[
		346,
		18,
		2,
		68,
		2,
		69
	]
];
var ALIGNMENT_POSITIONS = [
	[],
	[],
	[6, 18],
	[6, 22],
	[6, 26],
	[6, 30],
	[6, 34],
	[
		6,
		22,
		38
	],
	[
		6,
		24,
		42
	],
	[
		6,
		26,
		46
	],
	[
		6,
		28,
		50
	]
];
var FORMAT_INFO_L = [
	30660,
	29427,
	32170,
	30877,
	26159,
	25368,
	27713,
	26998
];
var VERSION_INFO = {
	7: 31892,
	8: 34236,
	9: 39577,
	10: 42195
};
var gfMul = (a, b) => {
	let x = a;
	let y = b;
	let res = 0;
	while (y > 0) {
		if ((y & 1) !== 0) res ^= x;
		x <<= 1;
		if ((x & 256) !== 0) x ^= 285;
		y >>= 1;
	}
	return res;
};
var rsGenerator = (degree) => {
	let poly = new Uint8Array([1]);
	let root = 1;
	for (let i = 0; i < degree; i++) {
		const next = new Uint8Array(poly.length + 1);
		for (let j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], root);
		}
		poly = next;
		root = gfMul(root, 2);
	}
	return poly;
};
var rsRemainder = (data, ecCount) => {
	const gen = rsGenerator(ecCount);
	const buf = new Uint8Array(data.length + ecCount);
	buf.set(data, 0);
	for (let i = 0; i < data.length; i++) {
		const factor = buf[i];
		if (factor !== 0) for (let j = 0; j < gen.length; j++) buf[i + j] ^= gfMul(gen[j], factor);
	}
	return buf.subarray(data.length);
};
var chooseVersion = (byteLen) => {
	for (let v = 1; v <= 10; v++) {
		const spec = VERSION_EC_L[v];
		const totalData = spec[2] * spec[3] + spec[4] * spec[5];
		const overheadBits = 4 + (v <= 9 ? 8 : 16);
		if (byteLen <= Math.floor((totalData * 8 - overheadBits) / 8)) return v;
	}
	throw new Error(`QR payload too long (${byteLen} bytes; max 271 bytes)`);
};
var encodeCodewords = (bytes, version) => {
	const [, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = VERSION_EC_L[version];
	const totalData = g1Blocks * g1Data + g2Blocks * g2Data;
	const bits = [];
	const pushBits = (val, len) => {
		for (let i = len - 1; i >= 0; i--) bits.push(val >> i & 1);
	};
	pushBits(4, 4);
	pushBits(bytes.length, version <= 9 ? 8 : 16);
	for (const b of bytes) pushBits(b, 8);
	const maxBits = totalData * 8;
	const term = Math.min(4, maxBits - bits.length);
	for (let i = 0; i < term; i++) bits.push(0);
	while (bits.length % 8 !== 0) bits.push(0);
	const data = new Uint8Array(totalData);
	let byteIdx = 0;
	for (let i = 0; i < bits.length; i += 8) {
		let b = 0;
		for (let j = 0; j < 8; j++) b = b << 1 | bits[i + j];
		data[byteIdx++] = b;
	}
	let padToggle = 0;
	while (byteIdx < totalData) {
		data[byteIdx++] = padToggle === 0 ? 236 : 17;
		padToggle ^= 1;
	}
	const dataBlocks = [];
	const ecBlocks = [];
	let offset = 0;
	for (let i = 0; i < g1Blocks; i++) {
		const blk = data.subarray(offset, offset + g1Data);
		offset += g1Data;
		dataBlocks.push(blk);
		ecBlocks.push(rsRemainder(blk, ecPerBlock));
	}
	for (let i = 0; i < g2Blocks; i++) {
		const blk = data.subarray(offset, offset + g2Data);
		offset += g2Data;
		dataBlocks.push(blk);
		ecBlocks.push(rsRemainder(blk, ecPerBlock));
	}
	const out = [];
	const maxDataLen = Math.max(g1Data, g2Data);
	for (let i = 0; i < maxDataLen; i++) for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
	for (let i = 0; i < ecPerBlock; i++) for (const ec of ecBlocks) out.push(ec[i]);
	return Uint8Array.from(out);
};
var maskBit = (mask, r, c) => {
	switch (mask) {
		case 0: return (r + c) % 2 === 0;
		case 1: return r % 2 === 0;
		case 2: return c % 3 === 0;
		case 3: return (r + c) % 3 === 0;
		case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
		case 5: return r * c % 2 + r * c % 3 === 0;
		case 6: return (r * c % 2 + r * c % 3) % 2 === 0;
		default: return ((r + c) % 2 + r * c % 3) % 2 === 0;
	}
};
var penaltyScore = (grid) => {
	const n = grid.length;
	let score = 0;
	for (let r = 0; r < n; r++) {
		let runH = 1;
		let runV = 1;
		for (let c = 1; c < n; c++) {
			if (grid[r][c] === grid[r][c - 1]) {
				runH++;
				if (runH === 5) score += 3;
				else if (runH > 5) score += 1;
			} else runH = 1;
			if (grid[c][r] === grid[c - 1][r]) {
				runV++;
				if (runV === 5) score += 3;
				else if (runV > 5) score += 1;
			} else runV = 1;
		}
	}
	for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
		const v = grid[r][c];
		if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
	}
	return score;
};
var encodeQrMatrix = (text) => {
	const bytes = new TextEncoder().encode(text);
	const version = chooseVersion(bytes.length);
	const size = 17 + version * 4;
	const codewords = encodeCodewords(bytes, version);
	const isFunc = Array.from({ length: size }, () => Array(size).fill(false));
	const base = Array.from({ length: size }, () => Array(size).fill(false));
	const setFunc = (r, c, dark) => {
		if (r >= 0 && r < size && c >= 0 && c < size) {
			isFunc[r][c] = true;
			base[r][c] = dark;
		}
	};
	const drawFinder = (top, left) => {
		for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
			const r = top + dr;
			const c = left + dc;
			if (r < 0 || r >= size || c < 0 || c >= size) continue;
			setFunc(r, c, dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
		}
	};
	drawFinder(0, 0);
	drawFinder(0, size - 7);
	drawFinder(size - 7, 0);
	for (let i = 8; i < size - 8; i++) {
		setFunc(6, i, i % 2 === 0);
		setFunc(i, 6, i % 2 === 0);
	}
	const align = ALIGNMENT_POSITIONS[version];
	for (const r of align) for (const c of align) {
		if (isFunc[r][c]) continue;
		for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
			const dist = Math.max(Math.abs(dr), Math.abs(dc));
			setFunc(r + dr, c + dc, dist === 0 || dist === 2);
		}
	}
	for (let i = 0; i <= 8; i++) if (i !== 6) {
		setFunc(8, i, false);
		setFunc(i, 8, false);
	}
	for (let i = 0; i < 8; i++) {
		setFunc(8, size - 1 - i, false);
		setFunc(size - 1 - i, 8, false);
	}
	setFunc(size - 8, 8, true);
	const vInfo = VERSION_INFO[version];
	if (vInfo !== void 0) for (let i = 0; i < 18; i++) {
		const bit = (vInfo >> i & 1) === 1;
		const a = Math.floor(i / 3);
		const b = size - 11 + i % 3;
		setFunc(a, b, bit);
		setFunc(b, a, bit);
	}
	const dataGrid = base.map((row) => row.slice());
	let bitIndex = 0;
	const totalBits = codewords.length * 8;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		const upward = (size - 1 - right) / 2 % 2 === 0;
		for (let vert = 0; vert < size; vert++) {
			const r = upward ? size - 1 - vert : vert;
			for (let dx = 0; dx < 2; dx++) {
				const c = right - dx;
				if (isFunc[r][c]) continue;
				let dark = false;
				if (bitIndex < totalBits) {
					dark = (codewords[bitIndex >> 3] >> 7 - (bitIndex & 7) & 1) === 1;
					bitIndex++;
				}
				dataGrid[r][c] = dark;
			}
		}
	}
	const writeFormat = (grid, mask) => {
		const bits = FORMAT_INFO_L[mask];
		for (let i = 0; i <= 5; i++) grid[8][i] = (bits >> 14 - i & 1) === 1;
		grid[8][7] = (bits >> 8 & 1) === 1;
		grid[8][8] = (bits >> 7 & 1) === 1;
		grid[7][8] = (bits >> 6 & 1) === 1;
		for (let i = 0; i <= 5; i++) grid[5 - i][8] = (bits >> 5 - i & 1) === 1;
		for (let i = 0; i <= 7; i++) grid[8][size - 1 - i] = (bits >> i & 1) === 1;
		for (let i = 0; i <= 6; i++) grid[size - 7 + i][8] = (bits >> 14 - i & 1) === 1;
	};
	let bestGrid = dataGrid;
	let bestScore = Number.POSITIVE_INFINITY;
	for (let mask = 0; mask < 8; mask++) {
		const candidate = dataGrid.map((row, r) => row.map((val, c) => isFunc[r][c] ? val : maskBit(mask, r, c) ? !val : val));
		writeFormat(candidate, mask);
		const sc = penaltyScore(candidate);
		if (sc < bestScore) {
			bestScore = sc;
			bestGrid = candidate;
		}
	}
	return {
		version,
		size,
		modules: bestGrid
	};
};
/**
* Renders a QR matrix as compact Unicode half-blocks (`▀`, `▄`, `█`, ` `) with a 2-module quiet zone.
* Uses inverted polarity (light blocks on dark terminal background) so phone cameras scan reliably.
*/
var renderTerminalQr = (text, quietZone = 2) => {
	const { size, modules } = encodeQrMatrix(text);
	const total = size + quietZone * 2;
	const isDark = (r, c) => {
		const mr = r - quietZone;
		const mc = c - quietZone;
		if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false;
		return modules[mr][mc];
	};
	const lines = [];
	for (let r = 0; r < total; r += 2) {
		let line = "";
		for (let c = 0; c < total; c++) {
			const topLight = !isDark(r, c);
			const botLight = r + 1 < total ? !isDark(r + 1, c) : true;
			if (topLight && botLight) line += "█";
			else if (topLight) line += "▀";
			else if (botLight) line += "▄";
			else line += " ";
		}
		lines.push(line);
	}
	return lines.join("\n");
};
// src/standalone/oa-desktop/pair.ts
var pairCliUsageText = () => "  oa-desktop pair [--origin URL] [--local-origin URL] [--p2p-endpoint ID] [--workspace PATH] [--timeout-sec N] [--no-poll] [--json]\n";
var parsePairArgs = (argv, env = process.env) => {
	let origin = (env["OA_ORIGIN"] || env["OPENAGENTS_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, "");
	let localOrigin = (env["OA_LOCAL_PAIR_ORIGIN"] || "").trim() || null;
	let p2pEndpointId = (env["OA_P2P_ENDPOINT_ID"] || "").trim() || null;
	let workspace = process.cwd();
	let timeoutSec = 300;
	let pollIntervalMs = 2e3;
	let noPoll = false;
	let json = false;
	let envFile = node_path.default.join(node_os.default.homedir(), ".openagents", "desktop-bridge", "bridge.env");
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--origin" && argv[i + 1]) origin = argv[++i].trim().replace(/\/+$/, "");
		else if (arg === "--local-origin" && argv[i + 1]) localOrigin = argv[++i].trim().replace(/\/+$/, "") || null;
		else if (arg === "--p2p-endpoint" && argv[i + 1]) p2pEndpointId = argv[++i].trim() || null;
		else if (arg === "--workspace" && argv[i + 1]) workspace = node_path.default.resolve(argv[++i]);
		else if (arg === "--timeout-sec" && argv[i + 1]) {
			const parsed = Number.parseInt(argv[++i], 10);
			if (Number.isFinite(parsed) && parsed > 0) timeoutSec = Math.min(600, parsed);
		} else if (arg === "--poll-ms" && argv[i + 1]) {
			const parsed = Number.parseInt(argv[++i], 10);
			if (Number.isFinite(parsed) && parsed >= 100) pollIntervalMs = parsed;
		} else if (arg === "--env-file" && argv[i + 1]) envFile = node_path.default.resolve(argv[++i]);
		else if (arg === "--no-poll") noPoll = true;
		else if (arg === "--json") json = true;
	}
	return {
		origin,
		localOrigin,
		p2pEndpointId,
		workspace,
		timeoutSec,
		pollIntervalMs,
		noPoll,
		json,
		envFile
	};
};
var writePairedBridgeEnvFile = (envFile, creds) => {
	node_fs.default.mkdirSync(node_path.default.dirname(envFile), { recursive: true });
	const lines = [
		`OA_ORIGIN=${JSON.stringify(creds.origin)}`,
		`OA_DESKTOP_TOKEN=${JSON.stringify(creds.token)}`,
		`OA_WORKSPACE=${JSON.stringify(creds.workspace)}`
	];
	node_fs.default.writeFileSync(envFile, `${lines.join("\n")}\n`, { mode: 384 });
};
var runPairSubcommand = async (argv, deps) => {
	const writeOut = deps?.stdout ?? ((t) => process.stdout.write(t));
	const writeErr = deps?.stderr ?? ((t) => process.stderr.write(t));
	if (argv.includes("-h") || argv.includes("--help")) {
		writeErr(`Usage:\n${pairCliUsageText()}`);
		return 0;
	}
	const opts = parsePairArgs(argv);
	const fetchFn = deps?.fetchImpl ?? globalThis.fetch;
	const sleepFn = deps?.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
	const initResp = await fetchFn(`${opts.origin}/api/desktop/pair/init`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json"
		},
		body: JSON.stringify({
			hostname: node_os.default.hostname(),
			platform: process.platform,
			arch: process.arch,
			workspaceRoots: [opts.workspace],
			...opts.localOrigin ? { localOrigin: opts.localOrigin } : {},
			...opts.p2pEndpointId ? { p2pEndpointId: opts.p2pEndpointId } : {}
		})
	});
	if (!initResp.ok) {
		writeErr(`pair: failed to start pairing session (HTTP ${initResp.status})\n`);
		return 1;
	}
	const init = await initResp.json();
	const qrBlock = (() => {
		try {
			return `${renderTerminalQr(init.qrPayload)}\n`;
		} catch {
			return "";
		}
	})();
	if (opts.noPoll) {
		if (opts.json) writeOut(`${JSON.stringify({
			ok: true,
			...init
		}, null, 2)}\n`);
		else writeOut(`${qrBlock}Pair code: ${init.formattedCode}\nQR / deep link: ${init.qrPayload}\n` + (opts.localOrigin ? `Local Direct: ${opts.localOrigin}\n` : "") + (opts.p2pEndpointId ? `P2P EndpointId: ${opts.p2pEndpointId}\n` : "") + `Open OpenAgents on your phone -> Environments -> + -> Pair -> Scan QR or enter code.\n`);
		return 0;
	}
	if (!opts.json) writeOut(`${qrBlock}Pair code: ${init.formattedCode}\nQR / deep link: ${init.qrPayload}\n` + (opts.localOrigin ? `Local Direct: ${opts.localOrigin}\n` : "") + (opts.p2pEndpointId ? `P2P EndpointId: ${opts.p2pEndpointId}\n` : "") + `Waiting for approval on your phone (expires in ${opts.timeoutSec}s)...\n`);
	const deadlineMs = Date.now() + opts.timeoutSec * 1e3;
	while (Date.now() < deadlineMs) {
		const claimResp = await fetchFn(`${opts.origin}/api/desktop/pair/claim`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json"
			},
			body: JSON.stringify({ pollToken: init.pollToken })
		});
		if (claimResp.status === 404 || claimResp.status === 410) {
			writeErr("pair: pairing code expired.\n");
			return 1;
		}
		if (claimResp.ok) {
			const claim = await claimResp.json();
			if (claim.status === "approved") {
				writePairedBridgeEnvFile(opts.envFile, {
					origin: claim.origin || opts.origin,
					token: claim.token,
					workspace: opts.workspace
				});
				if (opts.json) writeOut(`${JSON.stringify({
					ok: true,
					status: "approved",
					origin: claim.origin || opts.origin,
					envFile: opts.envFile,
					expiresAtMs: claim.expiresAtMs
				}, null, 2)}\n`);
				else writeOut(`Paired! Credentials saved to ${opts.envFile}.\nStart the bridge with: node ~/.openagents/bin/desktop-host-bridge.mjs --workspace "${opts.workspace}"\n`);
				return 0;
			}
		}
		await sleepFn(opts.pollIntervalMs);
	}
	writeErr("pair: timed out waiting for mobile approval.\n");
	return 1;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Pipeable.js
/**
* The `Pipeable` module defines the shared interface and implementation helpers
* for values that support Effect-style method chaining with `.pipe(...)`.
*
* A `Pipeable` value can pass itself through a sequence of unary functions from
* left to right, so code can be written as `value.pipe(f, g, h)` instead of
* deeply nesting calls. This is the method form used by many Effect data types
* to compose transformations, validations, and effectful operations while
* keeping the original value as the starting point of the pipeline.
*
* @stability stable
* @since 2.0.0
*/
/**
* Applies a `pipe` method's variadic arguments to an initial value from left
* to right.
*
* **When to use**
*
* Use to implement a custom `.pipe(...)` method from JavaScript's `arguments`
* object.
*
* **Details**
*
* This helper is intended for implementing `Pipeable.pipe` methods that
* receive JavaScript's `arguments` object. With no functions it returns the
* original value; otherwise it feeds each result into the next function.
*
* **Example** (Implementing a pipe method)
*
* ```ts import.meta.vitest
* import { Pipeable } from "effect"
*
* class NumberBox {
*   constructor(readonly value: number) {}
*
*   pipe(..._fns: ReadonlyArray<(value: number) => number>): number {
*     return Pipeable.pipeArguments(this.value, arguments) as number
*   }
* }
*
* const result = new NumberBox(5).pipe(
*   (n) => n + 2,
*   (n) => n * 3
* )
* result // => 21
* ```
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
var pipeArguments = (self, args) => {
	let ret = self;
	for (let i = 0; i < args.length; i++) ret = args[i](ret);
	return ret;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Function.js
/**
* Creates a function that can be called in data-first style or data-last
* (`pipe`-friendly) style.
*
* **When to use**
*
* Use to expose one implementation through both direct and `pipe`-friendly
* call styles.
*
* **Details**
*
* Pass either the arity of the uncurried function or a predicate that decides
* whether the current call is data-first. Arity is the common case. Use a
* predicate when optional arguments make arity ambiguous.
*
* **Example** (Selecting data-first or data-last style by arity)
*
* ```ts import.meta.vitest
* import { Function, pipe } from "effect"
*
* const sum = Function.dual<
*   (that: number) => (self: number) => number,
*   (self: number, that: number) => number
* >(2, (self, that) => self + that)
*
* sum(2, 3) // => 5
* pipe(2, sum(3)) // => 5
* ```
*
* **Example** (Defining overloads with call signatures)
*
* ```ts import.meta.vitest
* import { Function, pipe } from "effect"
*
* const sum: {
*   (that: number): (self: number) => number
*   (self: number, that: number): number
* } = Function.dual(2, (self: number, that: number): number => self + that)
*
* sum(2, 3) // => 5
* pipe(2, sum(3)) // => 5
* ```
*
* **Example** (Selecting data-first or data-last style with a predicate)
*
* ```ts import.meta.vitest
* import { Function, pipe } from "effect"
*
* const sum = Function.dual<
*   (that: number) => (self: number) => number,
*   (self: number, that: number) => number
* >(
*   (args) => args.length === 2,
*   (self, that) => self + that
* )
*
* sum(2, 3) // => 5
* pipe(2, sum(3)) // => 5
* ```
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
var dual = function(arity, body) {
	switch (arity) {
		case 0:
		case 1: throw new RangeError(`Invalid arity ${arity}`);
		case 2: return function(a, b) {
			if (arguments.length >= 2) return body(a, b);
			return function(self) {
				return body(self, a);
			};
		};
		case 3: return function(a, b, c) {
			if (arguments.length >= 3) return body(a, b, c);
			return function(self) {
				return body(self, a, b);
			};
		};
	}
	return function() {
		if (typeof arity === "function" ? arity(arguments) : arguments.length >= arity) return body.apply(this, arguments);
		const args = Array.prototype.slice.call(arguments);
		return (self) => body(self, ...args);
	};
};
/**
* Returns its input argument unchanged.
*
* **When to use**
*
* Use to return a value unchanged where a function is required.
*
* **Example** (Returning the same value)
*
* ```ts import.meta.vitest
* import { identity } from "effect"
*
* identity(5) // => 5
* ```
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
var identity = (a) => a;
/**
* Creates a zero-argument function that always returns the provided value.
*
* **When to use**
*
* Use when you need a thunk or callback that returns the same value on every
* invocation.
*
* **Example** (Creating a constant thunk)
*
* ```ts import.meta.vitest
* import { Function } from "effect"
*
* const constNull = Function.constant(null)
*
* constNull() // => null
* constNull() // => null
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var constant = (value) => () => value;
/**
* Returns no meaningful value when called.
*
* **When to use**
*
* Use when you need a thunk that is called only for its effect and has no
* meaningful return value.
*
* **Example** (Returning void from a thunk)
*
* ```ts import.meta.vitest
* import { Function } from "effect"
*
* Function.constVoid() // => undefined
* ```
*
* @stability stable
* @category constants
* @since 2.0.0
*/
var constVoid = /* @__PURE__ */ constant(void 0);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/equal.js
var errorSiteKeys = [
	"line",
	"column",
	"sourceURL",
	"originalLine",
	"originalColumn"
];
var ownKeys = (obj) => {
	const names = Object.getOwnPropertyNames(obj);
	const syms = Object.getOwnPropertySymbols(obj);
	return syms.length > 0 ? [...names, ...syms] : names;
};
/** @internal */
var getAllObjectKeys = (obj) => {
	const own = ownKeys(obj);
	const proto = Object.getPrototypeOf(obj);
	if (proto === Object.prototype || proto === null) return own;
	const keys = new Set(own);
	if (obj instanceof Error) {
		keys.delete("stack");
		for (const key of errorSiteKeys) if (!Object.prototype.propertyIsEnumerable.call(obj, key)) keys.delete(key);
	}
	let current = proto;
	while (current !== null && current !== Object.prototype) {
		for (const key of ownKeys(current)) keys.add(key);
		current = Object.getPrototypeOf(current);
	}
	if (typeof obj.constructor === "function" && proto === obj.constructor.prototype) keys.delete("constructor");
	return keys;
};
/** @internal */
var byReferenceInstances = /*#__PURE__*/ new WeakSet();
/** @internal */
var objectKind = (u) => Array.isArray(u) ? 5 : ArrayBuffer.isView(u) ? u instanceof DataView ? 7 : 6 : Object.getPrototypeOf(u) === Object.prototype ? 0 : u instanceof Date ? 1 : u instanceof RegExp ? 2 : u instanceof Map ? 3 : u instanceof Set ? 4 : u instanceof ArrayBuffer ? 8 : typeof SharedArrayBuffer !== "undefined" && u instanceof SharedArrayBuffer ? 9 : 0;
/**
* Returns `undefined` for detached buffers, which can no longer be read.
*
* @internal
*/
var toBytes = (u, kind) => {
	try {
		return kind === 7 ? new Uint8Array(u.buffer, u.byteOffset, u.byteLength) : new Uint8Array(u);
	} catch {
		return;
	}
};
/**
* Back-edge count used to avoid caching entry-point-dependent hashes and
* comparisons.
*
* @internal
*/
var backEdges = 0;
/** @internal */
var addBackEdge = () => {
	backEdges++;
};
/** @internal */
var hashCache = /*#__PURE__*/ new WeakMap();
/** @internal */
var mix = (h) => {
	h ^= h >>> 16;
	h = Math.imul(h, 2246822507);
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909);
	return h ^ h >>> 16;
};
/**
* Data-first `Hash.combine` used by `Hash.ts` and runtime data types so
* hashing does not pull in `Function.dual`.
*
* @internal
*/
var combine$1 = (self, b) => mix(Math.imul(self, 2654435761) + Math.imul(b, 2246822507));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/predicate.js
/**
* Data-first `Predicate.hasProperty`.
*
* The guards of the runtime data types call this directly, so bundles that only
* run an effect do not carry `Function.dual` for the curried form.
*
* @internal
*/
var hasProperty$1 = (self, property) => (typeof self === "object" && self !== null || typeof self === "function") && property in self;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Hash.js
/**
* Computes Effect hash values and defines the interface for objects that want
* to provide their own hash implementation. Hashes are small numeric
* fingerprints used by Effect data structures to bucket values quickly; they
* are not cryptographic digests and they are not proof that two values are
* equal. The module also includes helpers for primitive, structure, array, and
* reference-based hashes, plus functions for combining and optimizing numeric
* hash values.
*
* @stability stable
* @since 2.0.0
*/
/**
* Defines the unique identifier used to identify objects that implement the Hash interface.
*
* **When to use**
*
* Use as the computed property key for the method that supplies a custom hash
* value on a `Hash` implementor.
*
* @see {@link Hash} for the interface implemented with this symbol
* @see {@link isHash} for checking whether a value implements `Hash`
* @see {@link hash} for computing hash values
*
* @stability stable
* @category symbols
* @since 2.0.0
*/
var symbol$1 = "~effect/Hash";
/**
* Computes a hash value for any given value.
*
* **When to use**
*
* Use to compute an Effect hash for primitives, collections, and hashable
* objects.
*
* **Details**
*
* This function can hash primitives (numbers, strings, booleans, etc.) as well as
* objects, arrays, and other complex data structures. It automatically handles
* different types and provides a consistent hash value for equivalent inputs.
*
* **Gotchas**
*
* Objects being hashed must be treated as immutable after their first hash
* computation. Hash results are cached, so mutating an object after hashing will
* lead to stale cached values and broken hash-based operations. For mutable
* objects, implement a custom `Hash` interface that hashes the object reference
* rather than its content.
*
* **Example** (Hashing different values)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* Hash.hash(42) === Hash.hash(42) // => true
* Hash.hash("hello") === Hash.hash("hello") // => true
* Hash.hash([1, 2, 3]) === Hash.hash([1, 2, 3]) // => true
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var hash = (self) => {
	switch (typeof self) {
		case "number": return number(self);
		case "bigint": return string(self.toString(10));
		case "string": return string(self);
		case "function":
		case "object": {
			if (self === null) break;
			const kind = objectKind(self);
			if (kind === 1) {
				if (Number.isNaN(self.getTime())) return string("Invalid Date");
				return string(self.toISOString());
			} else if (kind === 2) return string(self.toString());
			else {
				if (byReferenceInstances.has(self)) return random(self);
				const cached = hashCache.get(self);
				if (cached !== void 0) return cached;
				if (visitedObjects.has(self)) {
					addBackEdge();
					return string("[Circular]");
				}
				visitedObjects.add(self);
				const seen = backEdges;
				let h;
				try {
					if (isHash(self)) h = self[symbol$1]();
					else if (typeof self === "function") h = random(self);
					else if (kind >= 7) {
						const bytes = toBytes(self, kind);
						h = bytes === void 0 ? random(self) : hashIndexed(bytes);
					} else if (kind >= 5) h = hashIndexed(self);
					else if (kind === 3) h = hashUnordered(mapSeed, self, hashMapEntry);
					else if (kind === 4) h = hashUnordered(setSeed, self, hashSetElement);
					else h = structure(self);
				} finally {
					visitedObjects.delete(self);
				}
				if (seen === backEdges) hashCache.set(self, h);
				return h;
			}
		}
	}
	return optimize(mix(string(String(self))));
};
/**
* Generates a random hash value for an object and caches it.
*
* **When to use**
*
* Use to hash an object by reference identity instead of structural content.
*
* **Details**
*
* This function creates a random hash value for objects that don't have their own
* hash implementation. The hash value is cached using a WeakMap, so the same object
* will always return the same hash value during its lifetime.
*
* **Example** (Hashing objects by reference)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* const obj1 = { a: 1 }
* const obj2 = { a: 1 }
*
* Hash.random(obj1) === Hash.random(obj1) // => true
*
* typeof Hash.random(obj2) // => "number"
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var random = (self) => {
	let h = randomHashCache.get(self);
	if (h === void 0) randomHashCache.set(self, h = optimize(Math.random() * 4294967296 | 0));
	return h;
};
/**
* Combines two hash values into a single hash value.
*
* **When to use**
*
* Use to build a hash for a composite value by folding together hash values for
* its parts.
*
* **Details**
*
* Supports direct and pipeable usage. Argument order affects the result.
*
* **Example** (Combining hash values)
*
* ```ts import.meta.vitest
* import { Hash, pipe } from "effect"
*
* const hash1 = Hash.hash("hello")
* const hash2 = Hash.hash("world")
*
* const combined = Hash.combine(hash2)(hash1)
* combined === pipe(hash1, Hash.combine(hash2)) // => true
* ```
*
* @see {@link hash} for computing hash values from arbitrary inputs
* @see {@link structureKeys} for hashing selected object fields without manual combination
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var combine = /*#__PURE__*/ dual(2, combine$1);
/**
* Applies bit manipulation techniques to optimize a hash value.
*
* **When to use**
*
* Use to improve the bit distribution of a raw numeric hash value.
*
* **Details**
*
* This function takes a hash value and applies bitwise operations to improve
* the distribution of hash values, reducing the likelihood of collisions.
*
* **Example** (Optimizing a hash value)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* Hash.optimize(1234567890) // => 160826066
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var optimize = (n) => n & 3221225471 | n >>> 1 & 1073741824;
/**
* Checks whether a value implements the Hash interface.
*
* **When to use**
*
* Use to detect whether an unknown value provides a custom hash implementation.
*
* **Details**
*
* This function determines whether a given value has a function under the Hash
* symbol, indicating that it can provide its own hash value implementation.
* Data that merely carries the key, such as parsed JSON, is hashed as data.
*
* **Example** (Checking for Hash support)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* class MyHashable implements Hash.Hash {
*   [Hash.symbol]() {
*     return 42
*   }
* }
*
* Hash.isHash(new MyHashable()) // => true
* Hash.isHash({}) // => false
* Hash.isHash("string") // => false
* ```
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isHash = (u) => hasProperty$1(u, "~effect/Hash") && typeof u["~effect/Hash"] === "function";
var float64 = /*#__PURE__*/ new DataView(/*#__PURE__*/ new ArrayBuffer(8));
/**
* Computes a hash value for a number.
*
* **When to use**
*
* Use to hash a JavaScript number with Effect's numeric hash semantics.
*
* **Details**
*
* Int32 values hash to themselves. Other numbers hash from their IEEE-754 bits,
* with a canonical representation for `NaN`.
*
* **Example** (Hashing numbers)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* Number.isInteger(Hash.number(42)) // => true
* Number.isInteger(Hash.number(3.14)) // => true
* Hash.number(NaN) === Hash.number(NaN) // => true
* Hash.number(Infinity) === Hash.number(Infinity) // => true
* Hash.number(100) === Hash.number(100) // => true
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var number = (n) => {
	const h = n | 0;
	if (h === n) return optimize(h);
	float64.setFloat64(0, n !== n ? NaN : n);
	return optimize(combine$1(float64.getInt32(0), float64.getInt32(4)));
};
/**
* Computes a hash value for a string using the djb2 algorithm.
*
* **When to use**
*
* Use when you need a string field to contribute to a custom structural hash
* implementation.
*
* **Details**
*
* This function implements a variation of the djb2 hash algorithm, which is
* known for its good distribution properties and speed. It processes each
* character of the string to produce a consistent hash value.
*
* **Example** (Hashing strings)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* Hash.string("hello") // => 181380007
* Hash.string("world") // => 164394279
* Hash.string("") // => 5381
* Hash.string("test") === Hash.string("test") // => true
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var string = (str) => {
	let h = 5381, i = str.length;
	while (i) h = h * 33 ^ str.charCodeAt(--i);
	return optimize(h);
};
/**
* Computes a hash value for an object using only the specified keys.
*
* **When to use**
*
* Use to hash an object by a selected set of property keys.
*
* **Details**
*
* This function allows you to hash an object by considering only specific keys,
* which is useful when you want to create a hash based on a subset of an object's
* properties.
*
* **Example** (Hashing selected object keys)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* const person = { name: "John", age: 30, city: "New York" }
*
* const hash1 = Hash.structureKeys(person, ["name", "age"])
* const hash2 = Hash.structureKeys(person, ["name", "city"])
*
* hash1 // => -731887653
* hash2 // => 148523102
*
* const person2 = { name: "John", age: 30, city: "Boston" }
* const hash3 = Hash.structureKeys(person2, ["name", "age"])
* hash1 === hash3 // => true
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var structureKeys = (o, keys) => hashUnordered(12289, keys, (key) => combine$1(hash(key), hash(o[key])));
/**
* Computes a structural hash for an object using Effect's object key collection.
*
* **When to use**
*
* Use to hash an object from all structural keys collected by Effect.
*
* **Details**
*
* The hash is based on the object's structural keys and their values, including
* symbol keys and relevant prototype keys for non-plain objects.
*
* **Example** (Hashing object structures)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* const obj1 = { name: "John", age: 30 }
* const obj2 = { name: "Jane", age: 25 }
* const obj3 = { name: "John", age: 30 }
*
* Hash.structure(obj1) // => -731887653
* Hash.structure(obj2) // => -222100417
* Hash.structure(obj3) // => -731887653
* Hash.structure(obj1) === Hash.structure(obj3) // => true
* ```
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var structure = (o) => structureKeys(o, getAllObjectKeys(o));
var hashUnordered = (seed, iter, f) => {
	let h = seed;
	for (const element of iter) h ^= f(element);
	return optimize(h);
};
/**
* Computes a hash value for an iterable by hashing all of its elements.
*
* **When to use**
*
* Use to hash the values yielded by an iterable with Effect hash semantics.
*
* **Details**
*
* Folds element hashes with {@link combine}, so order and length affect the
* result.
*
* **Gotchas**
*
* A hash is not an equality proof. Distinct inputs can still share a hash.
*
* **Example** (Hashing arrays)
*
* ```ts import.meta.vitest
* import { Hash } from "effect"
*
* const arr1 = [1, 2, 3]
* const arr2 = [1, 2, 3]
* const arr3 = [3, 2, 1]
*
* Hash.array(arr1) === Hash.array(arr2) // => true
* Hash.array(arr1) === Hash.array(arr3) // => false
* ```
*
* @see {@link hash} for the general-purpose hash dispatcher
*
* @stability stable
* @category hashing
* @since 2.0.0
*/
var array = (arr) => {
	let h = 6151;
	for (const element of arr) h = combine$1(h, hash(element));
	return optimize(h);
};
var hashIndexed = (arr) => {
	let h = 6151;
	for (let i = 0; i < arr.length; i++) h = combine$1(h, hash(arr[i]));
	return optimize(h);
};
var mapSeed = /*#__PURE__*/ string("Map");
var setSeed = /*#__PURE__*/ string("Set");
var hashMapEntry = ([k, v]) => combine$1(hash(k), hash(v));
var hashSetElement = (element) => combine$1(setSeed, hash(element));
var randomHashCache = /*#__PURE__*/ new WeakMap();
var visitedObjects = /*#__PURE__*/ new WeakSet();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Equal.js
/**
* Defines the unique string identifier for the `Equal` interface.
*
* **When to use**
*
* Use when you implement custom equality and need the computed property key for
* the equality method.
*
* **Details**
*
* This is a pure constant with no allocation or side effects.
*
* **Example** (Implementing Equal on a class)
*
* ```ts import.meta.vitest
* import { Equal, Hash } from "effect"
*
* class UserId implements Equal.Equal {
*   constructor(readonly id: string) {}
*
*   [Equal.symbol](that: Equal.Equal): boolean {
*     return that instanceof UserId && this.id === that.id
*   }
*
*   [Hash.symbol](): number {
*     return Hash.string(this.id)
*   }
* }
*
* Equal.equals(new UserId("1"), new UserId("1")) // => true
* Equal.equals(new UserId("1"), new UserId("2")) // => false
* ```
*
* @see {@link Equal} — the interface that uses this symbol
* @see {@link isEqual} — type guard for `Equal` implementors
* @stability stable
* @category symbols
* @since 2.0.0
*/
var symbol = "~effect/Equal";
function equals() {
	if (arguments.length === 1) return (self) => compareBoth(self, arguments[0]);
	return compareBoth(arguments[0], arguments[1]);
}
function compareBoth(self, that) {
	if (self == null || that == null) return self === that;
	const selfType = typeof self;
	if (selfType !== "object" && selfType !== "function") return self === that || self !== self && that !== that;
	if (self === that) {
		if (pathLeft.length > 0 && !hashCache.has(self)) hash(self);
		return true;
	}
	if (selfType !== typeof that || byReferenceInstances.has(self) || byReferenceInstances.has(that)) return false;
	return compareObjects(self, that);
}
function compareObjects(self, that) {
	const depth = pathLeft.length;
	const prev = seen.get(self);
	if (prev === that) return true;
	let known;
	if (!depth || prev !== void 0) {
		known = results.get(self);
		const cached = known?.get(that);
		if (cached !== void 0) return cached;
	}
	let revisited = false;
	for (let i = depth; i-- > 0;) {
		const sameLeft = pathLeft[i] === self;
		if (sameLeft || pathRight[i] === that) {
			addBackEdge();
			if (sameLeft && pathRight[i] === that) return true;
			revisited = true;
		}
	}
	if (revisited && hash(self) !== hash(that)) return false;
	const seenBack = backEdges;
	pathLeft.push(self);
	pathRight.push(that);
	let result;
	try {
		result = compareStructure(self, that);
	} finally {
		pathLeft.pop();
		pathRight.pop();
		if (!depth) seen.clear();
	}
	if (seenBack !== backEdges) return result && hash(self) === hash(that);
	if (depth && prev === void 0) {
		if (result) seen.set(self, that);
	} else {
		if (!known) results.set(self, known = /* @__PURE__ */ new WeakMap());
		known.set(that, result);
	}
	return result;
}
var pathLeft = [];
var pathRight = [];
var seen = /*#__PURE__*/ new Map();
var results = /*#__PURE__*/ new WeakMap();
function compareStructure(self, that) {
	const selfHash = hashCache.get(self);
	if (selfHash !== void 0 && selfHash !== (hashCache.get(that) ?? selfHash)) return false;
	const kind = objectKind(self);
	if (kind === 1 || kind === 2) {
		if (objectKind(that) !== kind) return false;
		if (kind === 2) return self.toString() === that.toString();
		if (hash(self) !== hash(that)) return false;
		const a = self.getTime();
		const b = that.getTime();
		return a === b || a !== a && b !== b;
	}
	const bothEquals = isEqual(self);
	if (bothEquals !== isEqual(that) || typeof self === "function" && !bothEquals) return false;
	if ((bothEquals || isHash(self) || isHash(that)) && hash(self) !== hash(that)) return false;
	if (bothEquals) return self[symbol](that);
	if (kind !== objectKind(that)) return false;
	if (kind >= 7) {
		const selfBytes = toBytes(self, kind);
		const thatBytes = toBytes(that, kind);
		return selfBytes !== void 0 && thatBytes !== void 0 && compareTypedArrays(selfBytes, thatBytes);
	} else if (kind === 5) return compareArrays(self, that);
	else if (kind === 6) return self.byteLength === that.byteLength && compareTypedArrays(self, that);
	else if (kind === 3) return self.size === that.size && compareHashed(self, that, entryHash, equalEntries);
	else if (kind === 4) return self.size === that.size && compareHashed(self, that, hash, compareBoth);
	return compareRecords(self, that);
}
function compareArrays(self, that) {
	if (self.length !== that.length) return false;
	for (let i = 0; i < self.length; i++) if (!compareBoth(self[i], that[i])) return false;
	return true;
}
function compareTypedArrays(self, that) {
	if (self.length !== that.length) return false;
	for (let i = 0; i < self.length; i++) if (self[i] !== that[i]) return false;
	return true;
}
function compareRecords(self, that) {
	const selfKeys = getAllObjectKeys(self);
	const thatKeys = getAllObjectKeys(that);
	const thatIsSet = thatKeys instanceof Set;
	if ((selfKeys instanceof Set ? selfKeys.size : selfKeys.length) !== (thatIsSet ? thatKeys.size : thatKeys.length)) return false;
	for (const key of selfKeys) if (!(thatIsSet ? thatKeys.has(key) : Object.hasOwn(that, key)) || !compareBoth(self[key], that[key])) return false;
	return true;
}
function compareHashed(self, that, hashOf, equivalent) {
	const groups = /* @__PURE__ */ new Map();
	let remaining = 0;
	for (const item of that) {
		const h = hashOf(item);
		const group = groups.get(h);
		if (group) group.push(item);
		else groups.set(h, [item]);
		remaining++;
	}
	outer: for (const item of self) {
		const group = groups.get(hashOf(item));
		if (group) {
			for (let i = 0; i < group.length; i++) if (equivalent(item, group[i])) {
				group[i] = group[group.length - 1];
				group.pop();
				remaining--;
				continue outer;
			}
		}
		return false;
	}
	return remaining === 0;
}
var entryHash = (entry) => hash(entry[0]);
var equalEntries = (self, that) => compareBoth(self[0], that[0]) && compareBoth(self[1], that[1]);
/**
* Checks whether a value implements the {@link Equal} interface.
*
* **When to use**
*
* Use when you need generic utility code to distinguish `Equal` implementors
* from plain values before calling `[Equal.symbol]` directly.
*
* **Details**
*
* - Pure function, no side effects.
* - Returns `true` if and only if `u` has a function keyed by {@link symbol}.
*   Data that merely carries the key, such as parsed JSON, is not `Equal`.
* - Acts as a TypeScript type guard, narrowing the input to {@link Equal}.
*
* **Example** (Checking Equal values)
*
* ```ts import.meta.vitest
* import { Equal, Hash } from "effect"
*
* class Token implements Equal.Equal {
*   constructor(readonly value: string) {}
*   [Equal.symbol](that: Equal.Equal): boolean {
*     return that instanceof Token && this.value === that.value
*   }
*   [Hash.symbol](): number {
*     return Hash.string(this.value)
*   }
* }
*
* Equal.isEqual(new Token("abc")) // => true
* Equal.isEqual({ x: 1 }) // => false
* Equal.isEqual(42) // => false
* ```
*
* @see {@link Equal} — the interface being checked
* @see {@link symbol} — the property key that signals `Equal` support
* @stability stable
* @category guards
* @since 2.0.0
*/
var isEqual = (u) => hasProperty$1(u, "~effect/Equal") && typeof u["~effect/Equal"] === "function";
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/record.js
/**
* Lists own enumerable string and symbol keys without reading property values.
* Use this when discovering struct fields; explicitly selected fields are read
* independently of their enumerability.
*
* @internal
*/
function ownEnumerableKeys(self) {
	const keys = Object.keys(self);
	for (const key of Object.getOwnPropertySymbols(self)) if (Object.prototype.propertyIsEnumerable.call(self, key)) keys.push(key);
	return keys;
}
/** @internal */
function assignProperty(self, key, value) {
	if (key === "__proto__") Object.defineProperty(self, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else self[key] = value;
}
/** @internal */
function assignProperties(self, source) {
	if (!Object.hasOwn(source, "__proto__")) {
		Object.assign(self, source);
		return;
	}
	for (const key of ownEnumerableKeys(source)) assignProperty(self, key, source[key]);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Predicate.js
/**
* Defines runtime checks for values.
*
* A `Predicate<A>` returns `true` or `false` for an `A`. A
* `Refinement<A, B>` is a predicate that also narrows the TypeScript type when
* it succeeds. This module includes guards for common JavaScript values,
* property and tag checks, tuple and struct checks, boolean combinators, and
* helpers for composing predicates and refinements.
*
* @stability stable
* @since 2.0.0
*/
/**
* Checks whether a value is a `function`.
*
* **When to use**
*
* Use when you need a `Predicate` guard to narrow an `unknown` value to a
* callable function.
*
* **Details**
*
* Uses `typeof input === "function"`.
*
* **Example** (Guarding functions)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* const data: unknown = () => 1
*
* if (Predicate.isFunction(data)) {
*   data() // => 1
* }
* ```
*
* @see {@link isObjectKeyword}
* @stability stable
* @category guards
* @since 2.0.0
*/
function isFunction(input) {
	return typeof input === "function";
}
/**
* Checks whether a value has a given property key.
*
* **When to use**
*
* Use when you need a `Predicate` guard for property access on `unknown`
* values with a simple structural object check.
*
* **Details**
*
* Uses the `in` operator and `isObjectKeyword`. This does not check property
* value types.
*
* **Example** (Guarding object properties)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* const hasName = Predicate.hasProperty("name")
* const data: unknown = { name: "Ada" }
*
* if (hasName(data)) {
*   data.name // => "Ada"
* }
* ```
*
* @see {@link isTagged}
* @see {@link isObjectKeyword}
* @stability stable
* @category guards
* @since 2.0.0
*/
var hasProperty = /*#__PURE__*/ dual(2, hasProperty$1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Redactable.js
/**
* Defines the symbol used to identify objects that implement the {@link Redactable}
* protocol.
*
* **When to use**
*
* Use as the property key when implementing the `Redactable` protocol.
*
* **Details**
*
* Add a method under this key to make an object redactable. The method receives
* the current `Context` and must return the replacement value. The symbol is
* registered globally via `Symbol.for("~effect/Redactable")`, so it is
* identical across multiple copies of the library at runtime.
*
* **Example** (Masking an API key)
*
* ```ts import.meta.vitest
* import { Context, Redactable } from "effect"
*
* class ApiKey {
*   constructor(readonly raw: string) {}
*
*   [Redactable.symbolRedactable](_ctx: Context.Context<never>) {
*     return this.raw.slice(0, 4) + "..."
*   }
* }
*
* Redactable.redact(new ApiKey("secret-key")) // => "secr..."
* ```
*
* @see {@link Redactable} for the interface this symbol belongs to
* @see {@link isRedactable} to check whether a value has this symbol
* @stability stable
* @category symbols
* @since 3.10.0
*/
var symbolRedactable = /*#__PURE__*/ Symbol.for("~effect/Redactable");
/**
* Type guard that checks whether a value implements the {@link Redactable}
* interface.
*
* **When to use**
*
* Use to narrow an unknown value before calling redaction-specific helpers.
*
* @see {@link Redactable} for the interface being checked
* @see {@link redact} to apply redaction if the value is redactable
* @stability stable
* @category guards
* @since 3.10.0
*/
var isRedactable = (u) => hasProperty(u, symbolRedactable);
/**
* Returns a redacted value if it implements {@link Redactable}, otherwise returns it
* unchanged.
*
* **When to use**
*
* Use as the general-purpose entry point for redaction when the input may
* or may not implement the redaction protocol.
*
* **Details**
*
* This function calls {@link isRedactable} and, when it returns `true`,
* delegates to {@link getRedacted}.
*
* **Gotchas**
*
* Redaction is not recursive. Nested redactable values inside the returned
* object are not automatically redacted.
*
* @see {@link isRedactable} to check before redacting
* @see {@link getRedacted} for the lower-level variant for known redactables
* @stability stable
* @category destructors
* @since 3.10.0
*/
function redact(u) {
	if (isRedactable(u)) return getRedacted(u);
	return u;
}
/**
* Returns the result of calling `[symbolRedactable]` on a value that is
* already known to be {@link Redactable}.
*
* **When to use**
*
* Use when you need to read the redacted representation from a value already
* verified as `Redactable`.
*
* **Details**
*
* This function reads the current fiber's `Context` from the global fiber
* reference and passes it to the redaction method.
*
* **Gotchas**
*
* If no fiber is active, an empty `Context` is passed to the redaction method.
*
* @see {@link redact} for the higher-level variant that handles non-redactable values
* @see {@link isRedactable} for the type guard to verify before calling this
* @stability stable
* @category destructors
* @since 4.0.0
*/
function getRedacted(redactable) {
	return redactable[symbolRedactable](globalThis["~effect/Fiber/currentFiber"]?.context ?? emptyContext$1);
}
/** @internal */
var currentFiberTypeId = "~effect/Fiber/currentFiber";
var emptyMap = /*#__PURE__*/ new Map();
var emptyContext$1 = {
	"~effect/Context": {},
	base: emptyMap,
	depth: 0,
	mapUnsafe: emptyMap,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Formatter.js
/**
* Formats JavaScript values into readable strings.
*
* `format` is intended for logs, diagnostics, and error messages. It handles
* primitives, objects, arrays, dates, regular expressions, maps, sets, class
* instances, errors, circular references, and redactable values. `formatJson`
* wraps JSON formatting with redaction and circular-reference handling, and the
* module also includes helpers for property keys, paths, and dates.
*
* @stability stable
* @since 4.0.0
*/
/**
* Converts any JavaScript value into a human-readable string.
*
* **When to use**
*
* Use when you need to format arbitrary JavaScript values for debugging,
* logging, or error messages.
*
* **Details**
*
* - Output is **not** valid JSON; use {@link formatJson} when you need
*   parseable JSON.
* - Handles `BigInt`, `Symbol`, `Set`, `Map`, `Date`, `RegExp`, and class
*   instances that `JSON.stringify` cannot represent.
* - Circular references are shown as `"[Circular]"` instead of throwing.
* - Failures while inspecting a value are rendered as diagnostic placeholders instead of throwing.
* - Primitives: stringified naturally (`null`, `undefined`, `123`, `true`).
*   Strings are JSON-quoted.
* - Objects with a custom `toString` (not `Object.prototype.toString`):
*   `toString()` is called unless `ignoreToString` is `true`.
* - Errors with a `cause`: formatted as `"<message> (cause: <cause>)"`.
* - Iterables (`Set`, `Map`, etc.): formatted as
*   `ClassName([...elements])`.
* - Class instances: wrapped as `ClassName({...})`.
* - When listing object properties, includes own string and symbol keys,
*   including non-enumerable ones. Inherited properties are not listed.
* - `Redactable` values are automatically redacted.
* - Arrays/objects with 0–1 entries are inline; larger ones are
*   pretty-printed when `space` is set.
* - `space` — indentation unit (number of spaces, or a string like
*   `"\t"`). Defaults to `0` (compact).
* - `ignoreToString` — skip calling `toString()`. Defaults to `false`.
*
* **Example** (Formatting compact output)
*
* ```ts import.meta.vitest
* import { Formatter } from "effect"
*
* Formatter.format({ a: 1, b: [2, 3] }) // => "{\"a\":1,\"b\":[2,3]}"
* ```
*
* **Example** (Pretty-printed output)
*
* ```ts import.meta.vitest
* import { Formatter } from "effect"
*
* const output = Formatter.format({ a: 1, b: [2, 3] }, { space: 2 })
* output // => "{\n  \"a\": 1,\n  \"b\": [\n    2,\n    3\n  ]\n}"
* ```
*
* **Example** (Handling circular references)
*
* ```ts import.meta.vitest
* import { Formatter } from "effect"
*
* const obj: any = { name: "loop" }
* obj.self = obj
* Formatter.format(obj) // => "{\"name\":\"loop\",\"self\":[Circular]}"
* ```
*
* @see {@link formatJson}
* @see {@link Formatter}
* @stability stable
* @category formatting
* @since 2.0.0
*/
function format(input, options) {
	const space = options?.space ?? 0;
	const ancestors = /* @__PURE__ */ new WeakSet();
	const gap = !space ? "" : typeof space === "number" ? " ".repeat(space) : space;
	const ind = (d) => gap.repeat(d);
	const wrap = (v, body) => {
		const ctor = v?.constructor;
		return ctor && ctor !== Object.prototype.constructor && ctor.name ? `${ctor.name}(${body})` : body;
	};
	const ownKeys = (o) => {
		try {
			return Reflect.ownKeys(o);
		} catch {
			return ["[ownKeys threw]"];
		}
	};
	function recur(v, d = 0) {
		try {
			return recurUnsafe(v, d);
		} catch {
			if (typeof v === "object" && v !== null || typeof v === "function") ancestors.delete(v);
			return "[inspection threw]";
		}
	}
	function recurUnsafe(v, d = 0) {
		if (typeof v === "string") return JSON.stringify(v);
		if (typeof v === "number" || v == null || typeof v === "boolean" || typeof v === "symbol") return String(v);
		if (typeof v === "bigint") return String(v) + "n";
		if (typeof v === "object" || typeof v === "function") {
			if (ancestors.has(v)) return CIRCULAR;
			ancestors.add(v);
			let output;
			if (symbolRedactable in v) output = recur(getRedacted(v), d);
			else if (Array.isArray(v)) output = !gap || v.length <= 1 ? `[${v.map((x) => recur(x, d)).join(",")}]` : `[\n${ind(d + 1)}${v.map((x) => recur(x, d + 1)).join(",\n" + ind(d + 1))}\n${ind(d)}]`;
			else if (v instanceof Date) output = formatDate(v);
			else if (!options?.ignoreToString && hasProperty$1(v, "toString") && typeof v["toString"] === "function" && v["toString"] !== Object.prototype.toString && v["toString"] !== Array.prototype.toString) {
				const s = safeToString(v);
				output = v instanceof Error && v.cause !== void 0 ? `${s} (cause: ${recur(v.cause, d)})` : s;
			} else if (Symbol.iterator in v) output = `${v.constructor.name}(${recur(Array.from(v), d)})`;
			else {
				const keys = ownKeys(v);
				if (!gap || keys.length <= 1) {
					const body = `{${keys.map((k) => `${formatPropertyKey(k)}:${recur(safeGet(v, k), d)}`).join(",")}}`;
					output = wrap(v, body);
				} else {
					const body = `{\n${keys.map((k) => `${ind(d + 1)}${formatPropertyKey(k)}: ${recur(safeGet(v, k), d + 1)}`).join(",\n")}\n${ind(d)}}`;
					output = wrap(v, body);
				}
			}
			ancestors.delete(v);
			return output;
		}
		return String(v);
	}
	return recur(input, 0);
}
var CIRCULAR = "[Circular]";
/**
* @internal
*/
function formatPropertyKey(name) {
	return typeof name === "string" ? JSON.stringify(name) : String(name);
}
/**
* Formats a `Date` as an ISO 8601 string, returning `"Invalid Date"` for
* invalid dates instead of throwing.
*
* @internal
*/
function formatDate(date) {
	try {
		return date.toISOString();
	} catch {
		return "Invalid Date";
	}
}
function safeToString(input) {
	try {
		const s = input.toString();
		return typeof s === "string" ? s : String(s);
	} catch {
		return "[toString threw]";
	}
}
function safeGet(input, key) {
	try {
		return input[key];
	} catch {
		return "[property access threw]";
	}
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Inspectable.js
/**
* Defines the symbol used by Node.js for custom object inspection.
*
* **When to use**
*
* Use to implement Node.js custom inspection for a value.
*
* **Details**
*
* This symbol is recognized by Node.js's `util.inspect()` function and the REPL
* for custom object representation. When an object has a method with this symbol,
* it will be called to determine how the object should be displayed.
*
* **Example** (Defining custom Node inspection)
*
* ```ts import.meta.vitest
* import { Inspectable } from "effect"
*
* class CustomObject {
*   constructor(private value: string) {}
*
*   [Inspectable.NodeInspectSymbol]() {
*     return `CustomObject(${this.value})`
*   }
* }
*
* const obj = new CustomObject("hello")
* obj[Inspectable.NodeInspectSymbol]() // => "CustomObject(hello)"
* ```
*
* @stability stable
* @category symbols
* @since 2.0.0
*/
var NodeInspectSymbol = /*#__PURE__*/ Symbol.for("nodejs.util.inspect.custom");
/**
* Converts a value to its structured inspection representation.
*
* **When to use**
*
* Use when you need the structured representation of an inspectable value
* without risking unhandled errors.
*
* **Details**
*
* This function applies redaction before extracting data from objects that
* implement `toJSON`, recursively processes arrays, and handles errors
* gracefully. Plain objects are returned unchanged, so the result is not
* guaranteed to be accepted by `JSON.stringify`; it may still contain values
* such as `BigInt`, functions, or circular references.
*
* @see {@link toStringUnknown} for converting unknown values to strings
*
* @stability stable
* @category converting
* @since 4.0.0
*/
var toJson = (input) => {
	try {
		input = redact(input);
		if (hasProperty(input, "toJSON") && isFunction(input["toJSON"]) && input["toJSON"].length === 0) return input.toJSON();
		else if (Array.isArray(input)) return input.map(toJson);
		return input;
	} catch {
		return "[toJSON threw]";
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/stackTraceLimit.js
/**
* Check if `Error.stackTraceLimit` is writable.
* Returns `false` if the property is frozen, non-writable, or `Error` is non-extensible.
*
* @internal
*/
var isStackTraceLimitWritable = () => {
	const desc = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit");
	if (desc === void 0) return Object.isExtensible(Error);
	return Object.hasOwn(desc, "writable") ? desc.writable === true : desc.set !== void 0;
};
var canWriteStackTraceLimit = /*#__PURE__*/ isStackTraceLimitWritable();
/**
* Get the current `Error.stackTraceLimit` value.
* Returns `undefined` if the property doesn't exist.
*
* @internal
*/
var getStackTraceLimit = () => Error.stackTraceLimit;
/**
* Safely set `Error.stackTraceLimit` if possible, otherwise no-op.
*
* Accepts `undefined` so a value read via {@link getStackTraceLimit} can be
* restored faithfully.
*
* @internal
*/
var setStackTraceLimit = (value) => {
	if (canWriteStackTraceLimit) Error.stackTraceLimit = value;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Utils.js
/**
* Yields its wrapped value exactly once, then completes with the value sent
* back in.
*
* **When to use**
*
* Use to implement `[Symbol.iterator]()` on Effect-like types so they can be
* `yield*`-ed inside generator functions, such as `Effect.gen` and
* `Option.gen`.
*
* **Details**
*
* The first call to `next()` returns a fresh `{ value: self, done: false }`.
* Every subsequent call returns `{ value: a, done: true }` where `a` is the
* argument passed to `next()`. To keep `yield*` cheap, the completion result
* is the iterator itself rather than a new object, so only the iterator and
* the single yielded result are allocated per `yield*`.
*
* **Example** (Yielding a wrapped value in a generator)
*
* ```ts import.meta.vitest
* import { Utils } from "effect"
*
* const gen = new Utils.SingleShotGen<string, number>("hello")
*
* gen.next(0).value // => "hello"
*
* gen.next(42).value // => 42
* ```
*
* @see {@link Gen} for the type-level signature that relies on `SingleShotGen`
* @stability stable
* @category constructors
* @since 2.0.0
*/
var SingleShotGen = class {
	constructor(self) {
		this.value = self;
		this.done = false;
	}
	/**
	* Yields the stored value once, then completes with the value sent back in.
	*
	* **When to use**
	*
	* Use to advance a `SingleShotGen` through its single yield and completion
	* step.
	*
	* @since 2.0.0
	*/
	next(a) {
		if (this.done) {
			this.value = a;
			return this;
		}
		this.done = true;
		return {
			value: this.value,
			done: false
		};
	}
};
var pickInternalCall = () => {
	const InternalTypeId = "~effect/Utils/internal";
	const standard = { [InternalTypeId]: (body) => {
		return body();
	} };
	const forced = { [InternalTypeId]: (body) => {
		try {
			return body();
		} finally {}
	} };
	const limit = getStackTraceLimit();
	if (limit === 0) return forced[InternalTypeId];
	setStackTraceLimit(2);
	const error = standard[InternalTypeId](() => /* @__PURE__ */ new Error());
	setStackTraceLimit(limit);
	return error.stack?.includes(InternalTypeId) === true ? standard[InternalTypeId] : forced[InternalTypeId];
};
/** @internal */
var internalCall = /*#__PURE__*/ pickInternalCall();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/core.js
/** @internal */
var EffectTypeId = `~effect/Effect`;
/** @internal */
var ExitTypeId = `~effect/Exit`;
var effectVariance = {
	_A: identity,
	_E: identity,
	_R: identity
};
/** @internal */
var identifier = `${EffectTypeId}/identifier`;
/** @internal */
var args = `${EffectTypeId}/args`;
/** @internal */
var evaluate = `${EffectTypeId}/evaluate`;
/** @internal */
var contA = `${EffectTypeId}/successCont`;
/** @internal */
var contE = `${EffectTypeId}/failureCont`;
/** @internal */
var contAll = `${EffectTypeId}/ensureCont`;
/** @internal */
var Yield = /*#__PURE__*/ Symbol.for("effect/Effect/Yield");
/** @internal */
var PipeInspectableProto = {
	pipe() {
		return pipeArguments(this, arguments);
	},
	toJSON() {
		return { ...this };
	},
	toString() {
		return format(this.toJSON(), {
			ignoreToString: true,
			space: 2
		});
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
};
/** @internal */
var EffectProto = {
	[EffectTypeId]: effectVariance,
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
/** @internal */
var isExit = (u) => hasProperty$1(u, ExitTypeId);
/** @internal */
var CauseTypeId = "~effect/Cause";
/** @internal */
var CauseReasonTypeId = "~effect/Cause/Reason";
/** @internal */
var isCause = (self) => hasProperty$1(self, CauseTypeId);
/** @internal */
var CauseImpl = class {
	constructor(failures) {
		this[CauseTypeId] = CauseTypeId;
		this.reasons = failures;
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	toJSON() {
		return {
			_id: "Cause",
			reasons: this.reasons.map((f) => f.toJSON())
		};
	}
	toString() {
		return `Cause(${format(this.reasons)})`;
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	[symbol](that) {
		return isCause(that) && this.reasons.length === that.reasons.length && this.reasons.every((e, i) => equals(e, that.reasons[i]));
	}
	[symbol$1]() {
		return array(this.reasons);
	}
};
var annotationsMap = /*#__PURE__*/ new WeakMap();
var annotateReasonMap = (reason, annotations, options) => {
	if (annotations.size === 0) return reason;
	const overwrite = options?.overwrite === true;
	const newAnnotations = new Map(reason.annotations);
	for (const [key, value] of annotations) if (overwrite || !newAnnotations.has(key)) newAnnotations.set(key, value);
	if (!overwrite && newAnnotations.size === reason.annotations.size) return reason;
	const self = Object.assign(Object.create(Object.getPrototypeOf(reason)), reason);
	self.annotations = newAnnotations;
	return self;
};
/** @internal */
var ReasonBase = class {
	constructor(_tag, annotations, originalError) {
		if (annotations !== constEmptyAnnotations && typeof originalError === "object" && originalError !== null && annotations.size > 0) {
			const prevAnnotations = annotationsMap.get(originalError);
			if (prevAnnotations) annotations = new Map([...prevAnnotations, ...annotations]);
			annotationsMap.set(originalError, annotations);
		}
		this[CauseReasonTypeId] = CauseReasonTypeId;
		this.annotations = annotations;
		this._tag = _tag;
	}
	annotate(annotations, options) {
		return annotateReasonMap(this, annotations.mapUnsafe, options);
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	[NodeInspectSymbol]() {
		return this.toString();
	}
};
/** @internal */
var constEmptyAnnotations = /*#__PURE__*/ new Map();
/** @internal */
var Fail = class extends ReasonBase {
	constructor(error, annotations = constEmptyAnnotations) {
		super("Fail", annotations, error);
		this.error = error;
	}
	toString() {
		return `Fail(${format(this.error)})`;
	}
	toJSON() {
		return {
			_tag: "Fail",
			error: this.error
		};
	}
	[symbol](that) {
		return isFailReason(that) && equals(this.error, that.error) && equals(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const error = hash(this.error);
		return combine$1(combine$1(hash(this.annotations), error), string(this._tag));
	}
};
/** @internal */
var causeFromReasons = (reasons) => new CauseImpl(reasons);
var dedupeReasons = (self, that) => {
	const buckets = /* @__PURE__ */ new Map();
	const out = [];
	for (const reason of self.concat(that)) {
		const hash$2 = hash(reason);
		const bucket = buckets.get(hash$2);
		if (bucket === void 0) buckets.set(hash$2, [reason]);
		else if (bucket.some((previous) => equals(previous, reason))) continue;
		else bucket.push(reason);
		out.push(reason);
	}
	return out;
};
/** @internal */
var causeCombine = /*#__PURE__*/ dual(2, (self, that) => {
	if (self.reasons.length === 0) return that;
	else if (that.reasons.length === 0) return self;
	const reasons = dedupeReasons(self.reasons, that.reasons);
	return reasons.length === self.reasons.length && reasons.every((reason, i) => reason === self.reasons[i]) ? self : new CauseImpl(reasons);
});
/**
* Appends the interrupts from `interrupts` that `self` does not contain yet.
* Unlike `causeCombine`, it never calls hash or equality methods, which can be
* user-defined, random, or throwing.
*
* @internal
*/
var causeAddInterrupts = (self, interrupts) => {
	const reasons = self.reasons.slice();
	for (const reason of interrupts.reasons) if (isInterruptReason(reason) && !reasons.some((r) => isInterruptReason(r) && r.fiberId === reason.fiberId && r.annotations === reason.annotations)) reasons.push(reason);
	return reasons.length === self.reasons.length ? self : new CauseImpl(reasons);
};
/** @internal */
var causeFail = (error) => new CauseImpl([new Fail(error)]);
/** @internal */
var Die = class extends ReasonBase {
	constructor(defect, annotations = constEmptyAnnotations) {
		super("Die", annotations, defect);
		this.defect = defect;
	}
	toString() {
		return `Die(${format(this.defect)})`;
	}
	toJSON() {
		return {
			_tag: "Die",
			defect: this.defect
		};
	}
	[symbol](that) {
		return isDieReason(that) && equals(this.defect, that.defect) && equals(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const defect = hash(this.defect);
		return combine$1(combine$1(hash(this.annotations), defect), string(this._tag));
	}
};
/** @internal */
var causeDie = (defect) => new CauseImpl([new Die(defect)]);
/**
* Data-first `causeAnnotate` taking a plain annotation map, so the fiber
* runtime does not pull in `Function.dual` or wrap maps in a `Context`.
*
* @internal
*/
var causeAnnotateMap = (self, annotations, options) => {
	if (annotations.size === 0) return self;
	return new CauseImpl(self.reasons.map((f) => annotateReasonMap(f, annotations, options)));
};
/** @internal */
var isFailReason = (self) => self._tag === "Fail";
/** @internal */
var isDieReason = (self) => self._tag === "Die";
/** @internal */
var isInterruptReason = (self) => self._tag === "Interrupt";
function defaultEvaluate(_fiber) {
	return exitDie(`Effect.evaluate: Not implemented`);
}
/** @internal */
var makePrimitiveProto = (options) => ({
	...EffectProto,
	toJSON() {
		return {
			_id: "Effect",
			op: this[identifier],
			..."~effect/Effect/args" in this ? { args: this[args] } : void 0
		};
	},
	[identifier]: options.op,
	[evaluate]: options["~effect/Effect/evaluate"] ?? defaultEvaluate,
	[contA]: options[contA],
	[contE]: options[contE],
	[contAll]: options[contAll]
});
/** @internal */
var makePrimitive = (options) => {
	const Proto = makePrimitiveProto(options);
	const PrimitiveImpl = function(value) {
		this[args] = value;
	};
	PrimitiveImpl.prototype = Proto;
	return function(value) {
		return new PrimitiveImpl(value);
	};
};
/** @internal */
var makeExit = (options) => {
	const opHash = string(options.op);
	const Proto = {
		[ExitTypeId]: ExitTypeId,
		_tag: options.op,
		get [options.prop]() {
			return this[args];
		},
		...EffectProto,
		[identifier]: options.op,
		[evaluate]: options[evaluate],
		toString() {
			return `${options.op}(${format(this[args])})`;
		},
		toJSON() {
			return {
				_id: "Exit",
				_tag: options.op,
				[options.prop]: this[args]
			};
		},
		[symbol](that) {
			return isExit(that) && that._tag === this._tag && equals(this["~effect/Effect/args"], that["~effect/Effect/args"]);
		},
		[symbol$1]() {
			return combine$1(opHash, hash(this[args]));
		}
	};
	const ExitPrimitive = function(value) {
		this[args] = value;
	};
	ExitPrimitive.prototype = Proto;
	return function(value) {
		return new ExitPrimitive(value);
	};
};
/** @internal */
var exitSucceed = /*#__PURE__*/ makeExit({
	op: "Success",
	prop: "value",
	[evaluate](fiber) {
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](this[args], fiber, this) : fiber.yieldWith(this);
	}
});
/** @internal */
var StackTraceKey = "effect/Cause/StackTrace";
/** @internal */
var InterruptorStackTrace = { key: "effect/Cause/InterruptorStackTrace" };
var needsStackFrame = (cause) => {
	for (let i = 0; i < cause.reasons.length; i++) if (!cause.reasons[i].annotations.has("effect/Cause/StackTrace")) return true;
	return false;
};
/** @internal */
var exitFailCause = /*#__PURE__*/ makeExit({
	op: "Failure",
	prop: "cause",
	[evaluate](fiber) {
		let cause = this[args];
		let annotated = false;
		if (fiber.cache.stackFrame && needsStackFrame(cause)) {
			cause = causeAnnotateMap(cause, /* @__PURE__ */ new Map([[StackTraceKey, fiber.cache.stackFrame]]));
			annotated = true;
		}
		let cont = fiber.getCont(contE);
		const interruptedCause = fiber._interruptedCause;
		if (interruptedCause && fiber.interruptible) {
			let skippedHandler = false;
			while (cont && fiber.interruptible) {
				skippedHandler ||= identifier in cont;
				cont = fiber.getCont(contE);
			}
			if (skippedHandler) cause = causeFromReasons(cause.reasons.filter((reason) => reason._tag !== "Fail"));
			cause = causeAddInterrupts(cause, interruptedCause);
			annotated = true;
		}
		return cont ? cont[contE](cause, fiber, annotated ? void 0 : this) : fiber.yieldWith(annotated ? exitFailCause(cause) : this);
	}
});
/** @internal */
var exitFail = (e) => exitFailCause(causeFail(e));
/** @internal */
var exitDie = (defect) => exitFailCause(causeDie(defect));
/** @internal */
var withFiber = /*#__PURE__*/ makePrimitive({
	op: "WithFiber",
	[evaluate](fiber) {
		return this[args](fiber);
	}
});
/** @internal */
var YieldableError = /*#__PURE__*/ function() {
	class YieldableError extends globalThis.Error {}
	const proto = /*#__PURE__*/ makePrimitiveProto({
		op: "YieldableError",
		[evaluate]() {
			return exitFail(this);
		}
	});
	delete proto.toString;
	Object.assign(YieldableError.prototype, proto);
	return YieldableError;
}();
/** @internal */
var Error$2 = /*#__PURE__*/ function() {
	const plainArgsSymbol = /*#__PURE__*/ Symbol.for("effect/Data/Error/plainArgs");
	return class Base extends YieldableError {
		constructor(args) {
			super(args?.message, args?.cause ? { cause: args.cause } : void 0);
			if (args) {
				assignProperties(this, args);
				Object.defineProperty(this, plainArgsSymbol, {
					value: args,
					enumerable: false
				});
			}
		}
		toJSON() {
			return {
				...this[plainArgsSymbol],
				...this
			};
		}
	};
}();
/** @internal */
var TaggedError$1 = (tag) => {
	class Base extends Error$2 {
		_tag = tag;
	}
	Base.prototype.name = tag;
	return Base;
};
/** @internal */
var DoneTypeId = "~effect/Cause/Done";
/** @internal */
var isDone = (u) => hasProperty$1(u, DoneTypeId);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effectable.js
/**
* Create a low-level `Effect` prototype.
*
* **When to use**
*
* Use when you need to create a custom Effect-like value without extending a
* class, by providing a label and an evaluate function that receives the
* current fiber.
*
* **Details**
*
* When the effect is evaluated, it calls `evaluate` with the current fiber.
*
* @see {@link Class} for a class-based approach to defining custom Effect values
* @see {@link Mixin} for wrapping an existing class constructor
*
* @stability stable
* @category prototypes
* @since 4.0.0
*/
var Prototype = (options) => makePrimitiveProto({
	op: options.label,
	[evaluate]: options.evaluate
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/fiberCachedKeys.js
/**
* Reading cached services by key lets bundlers drop unused service constructors.
*/
/** @internal */
var SchedulerKey = "effect/Scheduler";
/** @internal */
var MaxOpsBeforeYieldKey = "effect/Scheduler/MaxOpsBeforeYield";
/** @internal */
var PreventSchedulerYieldKey = "effect/Scheduler/PreventSchedulerYield";
/** @internal */
var TracerKey = "effect/Tracer";
/** @internal */
var ParentSpanKey = "effect/Tracer/ParentSpan";
/** @internal */
var TracerEnabledKey = "effect/References/TracerEnabled";
/** @internal */
var CurrentStackFrameKey = "effect/References/CurrentStackFrame";
/** @internal */
var CurrentLogLevelKey = "effect/References/CurrentLogLevel";
/** @internal */
var MinimumLogLevelKey = "effect/References/MinimumLogLevel";
/** @internal */
var FiberRuntimeMetricsKey = "effect/Metric/FiberRuntimeMetrics";
/** @internal */
var SupervisorKey = "effect/Supervisor";
/**
* Pre-register runtime keys so cache invalidation survives tree-shaking of
* their service constructors. `fiberCached: true` registers additional keys.
*
* @internal
*/
var fiberCachedKeys = /*#__PURE__*/ new Set([
	SchedulerKey,
	TracerKey,
	TracerEnabledKey,
	ParentSpanKey,
	CurrentLogLevelKey,
	MinimumLogLevelKey,
	CurrentStackFrameKey,
	FiberRuntimeMetricsKey,
	SupervisorKey,
	MaxOpsBeforeYieldKey,
	PreventSchedulerYieldKey
]);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/option.js
/**
* @since 2.0.0
*/
var TypeId$8 = "~effect/Option";
var CommonProto = {
	[TypeId$8]: { _A: (_) => _ },
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SomeProto = /*#__PURE__*/ Object.defineProperty(/*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto), {
	_tag: "Some",
	_op: "Some",
	[symbol](that) {
		return isOption(that) && isSome(that) && equals(this.value, that.value);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.value));
	},
	toString() {
		return `some(${format(this.value)})`;
	},
	toJSON() {
		return {
			_id: "Option",
			_tag: this._tag,
			value: toJson(this.value)
		};
	}
}), "valueOrUndefined", { get() {
	return this.value;
} });
var NoneHash = /*#__PURE__*/ hash("None");
var NoneProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto), {
	_tag: "None",
	_op: "None",
	valueOrUndefined: void 0,
	[symbol](that) {
		return isOption(that) && isNone(that);
	},
	[symbol$1]() {
		return NoneHash;
	},
	toString() {
		return `none()`;
	},
	toJSON() {
		return {
			_id: "Option",
			_tag: this._tag
		};
	}
});
/** @internal */
var isOption = (input) => hasProperty(input, TypeId$8);
/** @internal */
var isNone = (fa) => fa._tag === "None";
/** @internal */
var isSome = (fa) => fa._tag === "Some";
/** @internal */
var none$1 = /*#__PURE__*/ Object.create(NoneProto);
/** @internal */
var SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
/** @internal */
var some$1 = (value) => new SomeImpl(value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Option.js
/**
* Creates an `Option` representing the absence of a value.
*
* **When to use**
*
* Use to represent a missing or uninitialized value, such as returning "no
* result" from a function.
*
* **Details**
*
* - Returns `Option<never>`, which is a subtype of `Option<A>` for any `A`
* - Always returns the same singleton instance
*
* **Example** (Creating an empty Option)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* //      ┌─── Option<never>
* //      ▼
* const noValue = Option.none() // => Option.none()
* ```
*
* @see {@link some} for the opposite operation.
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var none = () => none$1;
/**
* Wraps the given value into an `Option` to represent its presence.
*
* **When to use**
*
* Use to wrap a known present value as `Option`
* - Returning a successful result from a partial function
*
* **Details**
*
* - Always returns `Some<A>`
* - Does not filter `null` or `undefined`; use {@link fromNullishOr} for that
*
* **Example** (Wrapping a value)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* //      ┌─── Option<number>
* //      ▼
* const value = Option.some(1) // => Option.some(1)
* ```
*
* @see {@link none} for the opposite operation.
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var some = some$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Context.js
/**
* Runtime type identifier attached to `Context` service keys and used by
* `isKey` to recognize them.
*
* @stability stable
* @category type IDs
* @since 4.0.0
*/
var ServiceTypeId = "~effect/Context/Service";
/**
* Creates a `Context` service key.
*
* **When to use**
*
* Use when you need to define a context service key for a dependency that must
* be provided by the surrounding context.
*
* **Details**
*
* Call `Context.Service("Key")` for a function-style key, or use the two-stage
* form `Context.Service<Self, Shape>()("Key")` for class-style service
* declarations. The returned key can be yielded as an Effect and passed to
* `Context.make`, `Context.add`, and the Context getter functions.
*
* **Gotchas**
*
* The string key is the runtime identity of the service. Reusing the same key
* string for unrelated services makes them occupy the same slot in a
* `Context`.
*
* **Example** (Creating service keys)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* // Create a simple service
* const Database = Context.Service<{
*   query: (sql: string) => string
* }>("Database")
*
* // Create a service class
* class Config extends Context.Service<Config, {
*   port: number
* }>()("Config") {}
*
* // Use the services to create contexts
* const db = Context.make(Database, {
*   query: (sql) => `Result: ${sql}`
* })
* const config = Context.make(Config, { port: 8080 })
* Context.get(db, Database).query("SELECT 1") // => "Result: SELECT 1"
* Context.get(config, Config).port // => 8080
* ```
*
* @see {@link Reference} for service keys with default values
*
* @stability stable
* @category services
* @since 4.0.0
*/
var Service = function() {
	function KeyClass() {}
	const self = KeyClass;
	Object.setPrototypeOf(self, ServiceProto);
	const init = (key, options) => {
		self.key = key;
		if (options?.defaultValue) {
			self[ReferenceTypeId] = ReferenceTypeId;
			self.defaultValue = options.defaultValue;
		}
		if (options?.make) self.make = options.make;
		if (options?.fiberCached) fiberCachedKeys.add(key);
		return self;
	};
	return arguments.length > 0 ? init(arguments[0], arguments[1]) : init;
};
var ServiceProto = /*#__PURE__*/ Object.assign({ [ServiceTypeId]: ServiceTypeId }, /*#__PURE__*/ Prototype({
	label: "Service",
	evaluate(fiber) {
		return exitSucceed(get(fiber.context, this));
	}
}), {
	toJSON() {
		return {
			_id: "Service",
			key: this.key
		};
	},
	of(self) {
		return self;
	},
	context(self) {
		return make$2(this, self);
	},
	use(f) {
		return withFiber((fiber) => f(get(fiber.context, this)));
	},
	useSync(f) {
		return withFiber((fiber) => exitSucceed(f(get(fiber.context, this))));
	}
});
var ReferenceTypeId = "~effect/Context/Reference";
var TypeId$7 = "~effect/Context";
var FlattenAfterBaseHits = 8;
var makeFlat = (cacheRoot, base, maxDepth) => {
	const self = Object.create(Proto);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.depth = 0;
	self.maxDepth = maxDepth;
	return self;
};
var notFound$1 = /*#__PURE__*/ Symbol();
var lookup = (self, key) => {
	const impl = self;
	if (impl.overlay !== void 0) return overlayLookup(impl, key);
	const value = impl.base.get(key);
	return value === void 0 && !impl.base.has(key) ? notFound$1 : value;
};
var overlayLookup = (self, key) => {
	for (let overlay = self.overlay; overlay; overlay = overlay.parent) if (overlay.key === key) return overlay.value;
	const value = self.base.get(key);
	if (value === void 0 && !self.base.has(key)) return notFound$1;
	if (++self.baseHits >= self.base.size && self.baseHits >= FlattenAfterBaseHits) {
		self.base = self.mapUnsafe;
		self.overlay = void 0;
		self.depth = 0;
	}
	return value;
};
/**
* Creates a `Context` from an existing service map.
*
* **When to use**
*
* Use when constructing a low-level `Context` from a trusted map whose lifecycle
* you control.
*
* **Details**
*
* `options.maxDepth` sets how many distinct services `add` or `merge` keep as
* overlays before the context is rebased into a flat map (default `8`).
* Re-adding an overlaid service replaces it and does not count toward the
* limit. Lower values make lookups cheaper, higher values make additions to a
* large base cheaper. Invalid values fall back to the default.
*
* Contexts derived with `add`, `pick`, `omit`, and `merge` keep the setting
* (`merge` from its first non-empty argument). `make`, `empty`, and `mergeAll`
* use the default. Layers are combined with `mergeAll`, so apply it to the
* final context rather than inside a layer.
*
* **Gotchas**
*
* Excessively large `maxDepth` values can cause stack overflow when overlays
* are materialized or rebased. Choose a modest value.
*
* The provided map is retained without copying and must not be mutated after
* construction. Prefer `empty`, `make`, `add`, or `merge` for normal Context
* construction.
*
* **Example** (Creating a context from a map)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* // Create a context from a Map (unsafe)
* const map = new Map([
*   ["Logger", { log: (_msg: string) => {} }]
* ])
*
* const context = Context.makeUnsafe(map)
* context.mapUnsafe.size // => 1
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var makeUnsafe = (mapUnsafe, options) => {
	const maxDepth = options?.maxDepth;
	return makeFlat(void 0, mapUnsafe, Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8);
};
var Proto = {
	get mapUnsafe() {
		return this.base;
	},
	...PipeInspectableProto,
	[TypeId$7]: { _Services: identity },
	toJSON() {
		return {
			_id: "Context",
			services: Array.from(this.mapUnsafe, ([key, value]) => ({
				key,
				value
			}))
		};
	},
	[symbol](that) {
		if (!isContext(that)) return false;
		const self = this.mapUnsafe;
		const other = that.mapUnsafe;
		if (self.size !== other.size) return false;
		for (const [key, value] of self) if (!other.has(key) || !equals(value, other.get(key))) return false;
		return true;
	},
	[symbol$1]() {
		return number(this.mapUnsafe.size);
	}
};
/** @internal */
var hasSameCache = (self, that) => self.cacheRoot === that.cacheRoot;
/**
* Checks whether the provided argument is a `Context`.
*
* **When to use**
*
* Use to narrow an unknown value before passing it to APIs that require a
* `Context`.
*
* **Details**
*
* This checks the runtime `Context` marker and does not inspect which services
* the context contains.
*
* **Gotchas**
*
* This guard only proves that the value is a `Context`; it does not prove that
* any specific service is present.
*
* **Example** (Checking for contexts)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
* Context.isContext(Context.empty()) // => true
* ```
*
* @see {@link isKey} for checking service keys
* @see {@link isReference} for checking references with defaults
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isContext = (u) => hasProperty$1(u, TypeId$7);
/**
* Checks whether the provided argument is a `Reference`.
*
* **Example** (Checking for references)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* const LoggerRef = Context.Reference("Logger", {
*   defaultValue: () => ({ log: (_msg: string) => {} })
* })
*
* Context.isReference(LoggerRef) // => true
* Context.isReference(Context.Service("Key")) // => false
* ```
*
* @stability stable
* @category guards
* @since 3.11.0
*/
var isReference = (u) => !!u[ReferenceTypeId];
/**
* Returns an empty `Context`.
*
* **Example** (Creating an empty context)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
* Context.empty().mapUnsafe.size // => 0
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var empty$1 = () => emptyContext;
var emptyContext = /*#__PURE__*/ makeUnsafe(/*#__PURE__*/ new Map());
/**
* Creates a new `Context` with a single service associated to the key.
*
* **Example** (Creating a context with one service)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* const Port = Context.Service<{ PORT: number }>("Port")
*
* const context = Context.make(Port, { PORT: 8080 })
*
* Context.get(context, Port).PORT // => 8080
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var make$2 = (key, service) => makeUnsafe(/* @__PURE__ */ new Map([[key.key, service]]));
/** @internal */
var getOrUndefinedUnsafe = (self, key) => {
	const value = lookup(self, key);
	return value === notFound$1 ? void 0 : value;
};
/**
* Gets a service from the context that corresponds to the given key.
*
* **When to use**
*
* Use when you need type-checked access to a service already included in the
* context type.
*
* **Example** (Getting a service from a context)
*
* ```ts import.meta.vitest
* import { Context, pipe } from "effect"
*
* const Port = Context.Service<{ PORT: number }>("Port")
* const Timeout = Context.Service<{ TIMEOUT: number }>("Timeout")
*
* const context = pipe(
*   Context.make(Port, { PORT: 8080 }),
*   Context.add(Timeout, { TIMEOUT: 5000 })
* )
*
* Context.get(context, Timeout).TIMEOUT // => 5000
* ```
*
* @see {@link getOption} for optional service access
* @see {@link getOrElse} for fallback values
*
* @stability stable
* @category getters
* @since 2.0.0
*/
var get = /* @__PURE__ */ dual(2, (self, service) => {
	const value = lookup(self, service.key);
	if (value === notFound$1) {
		if (isReference(service)) return getDefaultValue(service);
		throw serviceNotFoundError(service);
	}
	return value;
});
var defaultValueCacheKey = "~effect/Context/defaultValue";
var getDefaultValue = (ref) => {
	if (defaultValueCacheKey in ref) return ref[defaultValueCacheKey];
	return ref[defaultValueCacheKey] = ref.defaultValue();
};
/**
* Reads a reference, falling back to its cached default.
*
* @internal
*/
var getReferenceUnsafe = (self, ref) => {
	const value = lookup(self, ref.key);
	return value === notFound$1 ? getDefaultValue(ref) : value;
};
var ServiceNotFoundErrorTypeId = "~effect/Context/ServiceNotFoundError";
var serviceNotFoundError = (service) => {
	const error = Object.assign(/* @__PURE__ */ new Error(`Service not found${service.key ? `: ${service.key}` : ""}`), { key: service.key });
	Object.defineProperty(error, ServiceNotFoundErrorTypeId, { value: ServiceNotFoundErrorTypeId });
	if (error.stack) {
		const lines = error.stack.split("\n");
		lines.splice(1, 3);
		error.stack = lines.join("\n");
	}
	return error;
};
/**
* Merges any number of `Context`s into one.
*
* **When to use**
*
* Use when you need to combine a variadic list of contexts.
*
* **Details**
*
* When multiple contexts contain the same service key, the service from the
* last context with that key is kept.
*
* **Example** (Merging multiple contexts)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* const Port = Context.Service<{ PORT: number }>("Port")
* const Timeout = Context.Service<{ TIMEOUT: number }>("Timeout")
* const Host = Context.Service<{ HOST: string }>("Host")
*
* const firstContext = Context.make(Port, { PORT: 8080 })
* const secondContext = Context.make(Timeout, { TIMEOUT: 5000 })
* const thirdContext = Context.make(Host, { HOST: "localhost" })
*
* const context = Context.mergeAll(
*   firstContext,
*   secondContext,
*   thirdContext
* )
*
* context.mapUnsafe.size // => 3
* ```
*
* @see {@link merge} for merging two contexts
*
* @stability stable
* @category combining
* @since 3.12.0
*/
var mergeAll$1 = (...ctxs) => {
	const map = /* @__PURE__ */ new Map();
	for (let i = 0; i < ctxs.length; i++) ctxs[i].mapUnsafe.forEach((value, key) => {
		map.set(key, value);
	});
	return makeUnsafe(map);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Array.js
/**
* Exposes the global array constructor.
*
* **When to use**
*
* Use to access native JavaScript array constructor methods such as `isArray`
* or `from` from the Effect module namespace.
*
* **Example** (Accessing the Array constructor)
*
* ```ts import.meta.vitest
* import { Array } from "effect"
*
* Array.Array === globalThis.Array // => true
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Array$1 = globalThis.Array;
/**
* Converts an `Iterable` to an `Array`.
*
* **When to use**
*
* Use to convert any `Iterable` (Set, Generator, etc.) into an array.
*
* **Details**
*
* If the input is already an array, this returns it by reference without
* copying. Otherwise, it creates a new array from the iterable. Use `copy` if
* you need a fresh array even when the input is already an array.
*
* **Example** (Converting a Set to an array)
*
* ```ts import.meta.vitest
* import { Array } from "effect"
*
* Array.fromIterable(new Set([1, 2, 3])) // => [1, 2, 3]
* ```
*
* @see {@link ensure} — wrap a single value or return an existing array
* @see {@link copy} — create a shallow copy of an array
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fromIterable = (collection) => Array$1.isArray(collection) ? collection : Array$1.from(collection);
Array$1.isArray;
/**
* Creates an empty array.
*
* **When to use**
*
* Use to create a typed empty array without allocating placeholder elements.
*
* **Example** (Creating an empty array)
*
* ```ts import.meta.vitest
* import { Array } from "effect"
*
* Array.empty<number>() // => []
* ```
*
* @see {@link of} — create a single-element array
* @see {@link make} — create from multiple values
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var empty = () => [];
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scheduler.js
var defaultScheduler;
/**
* The scheduler of fibers whose context provides none. `Scheduler` resolves to
* the same instance, so a fiber and `Context.get` agree on the scheduler in use.
*
* @internal
*/
var getDefaultScheduler = () => defaultScheduler ??= new MixedScheduler();
var setMicrotask = (f) => {
	let cancelled = false;
	Promise.resolve().then(() => {
		if (!cancelled) f();
	});
	return () => {
		cancelled = true;
	};
};
var postTask = (scheduler, f) => {
	let cancelled = false;
	scheduler.postTask(() => {
		if (cancelled) return;
		try {
			f();
		} catch (error) {
			setTimeout(() => {
				throw error;
			}, 0);
		}
	});
	return () => {
		cancelled = true;
	};
};
var setTimer = typeof globalThis.setImmediate === "function" ? (f) => {
	const timer = globalThis.setImmediate(f);
	return () => globalThis.clearImmediate(timer);
} : (f) => {
	const scheduler = globalThis.scheduler;
	if (typeof scheduler?.postTask === "function") return postTask(scheduler, f);
	const timer = setTimeout(f, 0);
	return () => clearTimeout(timer);
};
var setImmediate = (f) => {
	try {
		return setTimer(f);
	} catch {
		return setMicrotask(f);
	}
};
/**
* Provides a scheduler implementation that batches queued tasks and dispatches them by
* priority.
*
* **When to use**
*
* Use when you need the default runtime scheduler directly, including a
* scheduler that batches queued work by priority and preserves FIFO order within
* each priority.
*
* **Details**
*
* `MixedScheduler` supports synchronous and asynchronous execution modes, uses
* operation counts to decide when fibers should yield, and is the default
* scheduler implementation.
*
* **Gotchas**
*
* On Cloudflare Workers, request-owned scheduler timers can be discarded,
* leaving shared fibers suspended. Use `new MixedScheduler("sync")` for the
* whole application; see `HttpRouter.toWebHandler` for a recipe.
* Sync mode does not yield to the event loop: CPU-heavy work delays other
* requests, and I/O-polling loops can exhaust the CPU limit. It does not fix
* request-owned timers (such as `Effect.sleep`) or request-bound async contexts.
*
* @stability stable
* @category models
* @since 2.0.0
*/
var MixedScheduler = class {
	executionMode;
	setImmediate;
	constructor(executionMode = "async", setImmediateFn) {
		this.executionMode = executionMode;
		this.setImmediate = setImmediateFn ?? (executionMode === "sync" ? setMicrotask : setImmediate);
	}
	/**
	* Returns whether the fiber has reached its operation budget and should yield.
	*
	* **When to use**
	*
	* Use to decide whether a fiber should yield after consuming its current
	* operation budget.
	*
	* @since 2.0.0
	*/
	shouldYield(fiber) {
		return fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield;
	}
	/**
	* Creates a dispatcher that schedules work through this scheduler.
	*
	* **When to use**
	*
	* Use when you need a standalone dispatcher from a scheduler instance, for
	* example in tests that enqueue tasks and then flush them deterministically.
	*
	* @since 4.0.0
	*/
	makeDispatcher() {
		return new MixedSchedulerDispatcher(this.setImmediate);
	}
};
var MixedSchedulerDispatcher = class {
	buckets = [];
	running = void 0;
	setImmediate;
	constructor(setImmediateFn) {
		this.setImmediate = setImmediateFn;
	}
	/**
	* @since 2.0.0
	*/
	scheduleTask(task, priority) {
		const buckets = this.buckets;
		let index = 0;
		while (index < buckets.length && buckets[index][0] < priority) index++;
		if (index === buckets.length) buckets.push([priority, [task]]);
		else if (buckets[index][0] === priority) buckets[index][1].push(task);
		else buckets.splice(index, 0, [priority, [task]]);
		this.running ??= this.setImmediate(this.afterScheduled);
	}
	/**
	* @since 2.0.0
	*/
	afterScheduled = () => {
		this.running = void 0;
		this.runTasks();
	};
	/**
	* @since 2.0.0
	*/
	runTasks() {
		const buckets = this.buckets;
		this.buckets = [];
		for (let i = 0; i < buckets.length; i++) {
			const toRun = buckets[i][1];
			for (let j = 0; j < toRun.length; j++) toRun[j]();
		}
	}
	/**
	* @since 2.0.0
	*/
	flush() {
		while (this.buckets.length > 0) {
			this.running?.();
			this.running = void 0;
			this.runTasks();
		}
	}
};
/**
* Provides a base class for yieldable errors.
*
* **When to use**
*
* Use when you need yieldable errors that do **not** need tag-based
* discrimination.
*
* **Details**
*
* Extends `Cause.YieldableError`, so instances can be yielded inside
* `Effect.gen` to fail the enclosing effect. Fields are passed as a single
* object; when there are no fields the argument is optional. If a `message`
* field is provided, it becomes the error's `.message`.
*
* **Example** (Defining a yieldable error)
*
* ```ts import.meta.vitest
* import { Data, Effect, Exit } from "effect"
*
* class NetworkError extends Data.Error<{
*   readonly code: number
*   readonly message: string
* }> {}
*
* const program = Effect.gen(function*() {
*   return yield* new NetworkError({ code: 500, message: "timeout" })
* })
*
* Effect.runSync(Effect.exit(program)) // => Exit.fail(new NetworkError({ code: 500, message: "timeout" }))
* ```
*
* @see {@link TaggedError} — adds a `_tag` for `Effect.catchTag`
* @see {@link Class} — non-error data class
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var Error$1 = Error$2;
/**
* Creates a tagged error class with a `_tag` discriminator.
*
* **When to use**
*
* Use when you need domain errors with discriminated-union handling.
*
* **Details**
*
* Like {@link Error}, but instances also carry a `readonly _tag` property,
* enabling `Effect.catchTag` and `Effect.catchTags` for tag-based recovery.
* The `_tag` is excluded from the constructor argument. Yielding an instance
* inside `Effect.gen` fails the effect with this error.
*
* **Example** (Recovering by tag)
*
* ```ts import.meta.vitest
* import { Data, Effect } from "effect"
*
* class NotFound extends Data.TaggedError("NotFound")<{
*   readonly resource: string
* }> {}
*
* class Forbidden extends Data.TaggedError("Forbidden")<{
*   readonly reason: string
* }> {}
*
* const program = Effect.gen(function*() {
*   return yield* new NotFound({ resource: "/users/42" })
* })
*
* const recovered = program.pipe(
*   Effect.catchTag("NotFound", (e) =>
*     Effect.succeed(`missing: ${e.resource}`))
* )
*
* await Effect.runPromise(recovered) // => "missing: /users/42"
* ```
*
* @see {@link Error} — without a `_tag`
* @see {@link TaggedClass} — tagged class that is not an error
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var TaggedError = TaggedError$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/effect.js
/** @internal */
var Interrupt = class extends ReasonBase {
	constructor(fiberId, annotations = constEmptyAnnotations) {
		super("Interrupt", annotations, "Interrupted");
		this.fiberId = fiberId;
	}
	toString() {
		return `Interrupt(${this.fiberId})`;
	}
	toJSON() {
		return {
			_tag: "Interrupt",
			fiberId: this.fiberId
		};
	}
	[symbol](that) {
		return isInterruptReason(that) && this.fiberId === that.fiberId && this.annotations === that.annotations;
	}
	[symbol$1]() {
		return string(`${this._tag}:${this.fiberId}`);
	}
};
/** @internal */
var causeInterrupt = (fiberId) => new CauseImpl([new Interrupt(fiberId)]);
/** @internal */
var hasFails = (self) => self.reasons.some(isFailReason);
/** @internal */
var hasDies = (self) => self.reasons.some(isDieReason);
/**
* Defects take precedence over typed failures when causes are combined: if
* the cause contains a `Die`, every `Fail` becomes a `Die`. `Done` signals
* stay typed so pulls still complete.
*
* @internal
*/
var causeElectDefects = (self) => hasDies(self) && hasFails(self) ? causeFromReasons(self.reasons.map((reason) => reason._tag === "Fail" && !isDone(reason.error) ? new Die(reason.error, reason.annotations) : reason)) : self;
/** @internal */
var hasInterrupts = (self) => self.reasons.some(isInterruptReason);
/** @internal */
var FiberTypeId = "~effect/Fiber";
var fiberVariance = {
	_A: identity,
	_E: identity
};
var nextFiberId = 0;
var AsyncResource = /*#__PURE__*/ (() => {
	try {
		return globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncResource;
	} catch {
		return;
	}
})();
var captureAsyncContext = () => AsyncResource === void 0 ? void 0 : new AsyncResource("effect/Fiber");
/** @internal */
var getCurrentFiber = () => globalThis[currentFiberTypeId];
/** @internal */
var FiberImpl = class {
	constructor(context, interruptible = true, parent) {
		this.setContext(context);
		this.id = ++nextFiberId;
		this.currentOpCount = 0;
		this.interruptible = interruptible;
		this._stack = [];
		this._observers = void 0;
		this._exit = void 0;
		this._children = void 0;
		this._interruptedCause = void 0;
		this._yielded = void 0;
		this._autoYielded = false;
		this._running = false;
		this._deferredInterrupt = false;
		this._parent = void 0;
		this._asyncContext = void 0;
		this.cache.runtimeMetrics?.recordFiberStart(this.context);
		this.supervisor = this.cache.supervisor;
		this.supervisor?.onStart(this, parent);
	}
	get [FiberTypeId]() {
		return fiberVariance;
	}
	get currentDispatcher() {
		return this._dispatcher ??= this.cache.scheduler.makeDispatcher();
	}
	getRef(ref) {
		return getReferenceUnsafe(this.context, ref);
	}
	addObserver(cb) {
		if (this._exit) {
			cb(this._exit);
			return constVoid;
		}
		(this._observers ??= []).push(cb);
		return () => this.removeObserver(cb);
	}
	removeObserver(cb) {
		if (this._exit || this._observers === void 0) return;
		const index = this._observers.indexOf(cb);
		if (index >= 0) this._observers.splice(index, 1);
	}
	interruptUnsafe(fiberId, annotations) {
		if (this._exit) return;
		let cause = causeInterrupt(fiberId);
		if (this.cache.stackFrame) cause = causeAnnotateMap(cause, /* @__PURE__ */ new Map([[StackTraceKey, this.cache.stackFrame]]));
		if (annotations) cause = causeAnnotateMap(cause, annotations.mapUnsafe);
		this._interruptedCause = this._interruptedCause ? causeAddInterrupts(this._interruptedCause, cause) : cause;
		if (this.interruptible) {
			if (this._running) this._deferredInterrupt = true;
			else this.evaluate(failCause$1(this._interruptedCause));
		}
	}
	pollUnsafe() {
		return this._exit;
	}
	evaluate(effect) {
		if (this._exit) return;
		else if (this._asyncContext !== void 0) {
			const asyncContext = this._asyncContext;
			this._asyncContext = void 0;
			let entered = false;
			try {
				return asyncContext.runInAsyncScope(() => {
					entered = true;
					return this.evaluate(effect);
				});
			} catch (error) {
				if (entered) throw error;
			} finally {
				asyncContext.emitDestroy();
			}
			return this.evaluate(effect);
		} else if (this._yielded !== void 0) {
			const yielded = this._yielded;
			this._yielded = void 0;
			yielded();
		}
		const exit = this.runLoop(effect);
		if (exit === Yield) {
			this._asyncContext = captureAsyncContext();
			return;
		}
		const interruptChildren = fiberMiddleware.interruptChildren && fiberMiddleware.interruptChildren(this, exit);
		if (interruptChildren !== void 0) {
			this.interruptible = false;
			return this.evaluate(interruptChildren);
		}
		this._exit = exit;
		this.cache.runtimeMetrics?.recordFiberEnd(this.context, exit);
		if (this._parent) {
			this._parent._children?.delete(this);
			this._parent = void 0;
		}
		this.supervisor?.onEnd(this, exit);
		if (this._observers !== void 0) {
			const observers = this._observers;
			this._observers = void 0;
			for (let i = 0; i < observers.length; i++) observers[i](exit);
		}
		this._children = void 0;
		this.context = empty$1();
		const cache = this.cache;
		if (cache.span !== void 0 || cache.stackFrame !== void 0) this.cache = {
			...cache,
			span: void 0,
			stackFrame: void 0
		};
	}
	runLoop(effect) {
		const prevFiber = globalThis[currentFiberTypeId];
		globalThis[currentFiberTypeId] = this;
		const prevRunning = this._running;
		this._running = true;
		let yielding = false;
		let resuming = this._autoYielded;
		this._autoYielded = false;
		let current = effect;
		this.currentOpCount = resuming ? 1 : 0;
		try {
			while (true) try {
				if (this._deferredInterrupt) {
					this._deferredInterrupt = false;
					current = failCause$1(this._interruptedCause);
				}
				this.currentOpCount++;
				const cache = this.cache;
				if (!resuming && !yielding && !cache.preventYield && cache.scheduler.shouldYield(this)) {
					yielding = true;
					current = this.yieldNow(current, 0, true);
				} else {
					resuming = false;
					current = cache.tracerContext ? cache.tracerContext(current, this) : current[evaluate](this);
				}
				if (current === Yield) {
					const yielded = this._yielded;
					if ("~effect/Exit" in yielded) {
						this._deferredInterrupt = false;
						this._yielded = void 0;
						return yielded;
					} else if (this._deferredInterrupt) {
						this._yielded = void 0;
						yielded();
						continue;
					}
					return Yield;
				}
			} catch (error) {
				if (!hasProperty$1(current, "~effect/Effect/evaluate")) {
					this._stack.length = 0;
					return exitDie(`Fiber.runLoop: Not a valid effect: ${String(current)}`);
				}
				current = exitDie(error);
			}
		} finally {
			this._running = prevRunning;
			globalThis[currentFiberTypeId] = prevFiber;
		}
	}
	getCont(symbol) {
		if (this._deferredInterrupt) {
			this._deferredInterrupt = false;
			return deferredInterruptCont;
		}
		while (true) {
			const op = this._stack.pop();
			if (!op) return void 0;
			const all = op[contAll];
			if (all !== void 0) {
				const cont = all.call(op, this);
				if (cont) {
					cont[symbol] = cont;
					return cont;
				}
			}
			if (op[symbol]) return op;
		}
	}
	succeedWith(value) {
		if ((++this.currentOpCount & maxInlineSteps - 1) === 0) return exitSucceed(value);
		const cont = this.getCont(contA);
		return cont ? cont[contA](value, this) : this.yieldWith(exitSucceed(value));
	}
	yieldWith(value) {
		this._yielded = value;
		return Yield;
	}
	yieldNow(effect, priority = 0, automatic = false, dispatcher = this.currentDispatcher) {
		let resumed = false;
		dispatcher.scheduleTask(() => {
			if (resumed) return;
			this._autoYielded = automatic;
			this.evaluate(effect);
		}, priority);
		return this.yieldWith(() => {
			resumed = true;
		});
	}
	children() {
		return this._children ??= /* @__PURE__ */ new Set();
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
	setContext(context) {
		const previous = this.context;
		this.context = context;
		if (previous !== void 0 && hasSameCache(previous, context)) return;
		const root = context.cacheRoot;
		const cache = root._fiberCache ??= deriveFiberContextCache(previous, context) ?? makeFiberContextCache(context);
		if (this.cache?.scheduler !== cache.scheduler) this._dispatcher = void 0;
		this.cache = cache;
	}
	get currentSpanLocal() {
		const span = this.cache.span;
		return span?._tag === "Span" ? span : void 0;
	}
};
var deriveFiberContextCache = (previous, context) => {
	const overlay = context.overlay;
	const cache = previous?.cacheRoot._fiberCache;
	if (cache === void 0 || overlay === void 0 || overlay.parent !== previous.overlay || context.base !== previous.base) return;
	if (overlay.key === "effect/Tracer/ParentSpan") return {
		...cache,
		span: overlay.value
	};
	if (overlay.key === "effect/References/CurrentStackFrame") return {
		...cache,
		stackFrame: overlay.value
	};
};
var makeFiberContextCache = (context) => {
	const get = (key) => getOrUndefinedUnsafe(context, key);
	const currentTracer = get(TracerKey);
	return {
		scheduler: get("effect/Scheduler") ?? getDefaultScheduler(),
		tracer: currentTracer,
		tracerContext: currentTracer?.["context"],
		tracerEnabled: get("effect/References/TracerEnabled") ?? true,
		span: get(ParentSpanKey),
		logLevel: get("effect/References/CurrentLogLevel") ?? "Info",
		minimumLogLevel: get("effect/References/MinimumLogLevel") ?? "Info",
		stackFrame: get(CurrentStackFrameKey),
		runtimeMetrics: get(FiberRuntimeMetricsKey),
		supervisor: get(SupervisorKey),
		maxOpsBeforeYield: get("effect/Scheduler/MaxOpsBeforeYield") ?? 2048,
		preventYield: get("effect/Scheduler/PreventSchedulerYield") ?? false
	};
};
var deferredInterruptCont = {
	[contA](_value, fiber) {
		return failCause$1(fiber._interruptedCause);
	},
	[contE](_cause, fiber) {
		return failCause$1(fiber._interruptedCause);
	}
};
var maxInlineSteps = 32;
var fiberMiddleware = { interruptChildren: void 0 };
var fiberStackAnnotations = (fiber) => {
	if (!fiber.cache.stackFrame) return void 0;
	const annotations = /* @__PURE__ */ new Map();
	annotations.set(InterruptorStackTrace.key, fiber.cache.stackFrame);
	return makeUnsafe(annotations);
};
/** @internal */
var fiberAwaitAll = (self) => suspend$1(() => {
	const fibers = Array.from(self);
	return callbackNoSignal((resume) => {
		const exits = [];
		let cancel = void 0;
		function loop() {
			while (exits.length < fibers.length) {
				const fiber = fibers[exits.length];
				if (fiber._exit) {
					exits.push(fiber._exit);
					continue;
				}
				cancel = fiber.addObserver((exit) => {
					exits.push(exit);
					loop();
				});
				return;
			}
			resume(succeed$2(exits));
		}
		loop();
		return sync$1(() => cancel?.());
	}, fibers);
});
/** @internal */
var fiberInterruptAll = (fibers) => withFiber((parent) => {
	const annotations = fiberStackAnnotations(parent);
	let fiberArr = empty();
	for (const fiber of fibers) {
		fiber.interruptUnsafe(parent.id, annotations);
		fiberArr.push(fiber);
	}
	return asVoid(fiberAwaitAll(fiberArr));
});
/** @internal */
var succeed$2 = exitSucceed;
/** @internal */
var failCause$1 = exitFailCause;
/** @internal */
var fail$4 = exitFail;
/** @internal */
var sync$1 = /*#__PURE__*/ makePrimitive({
	op: "Sync",
	[evaluate](fiber) {
		const thunk = this[args];
		const value = thunk();
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
	}
});
/** @internal */
var suspend$1 = /*#__PURE__*/ makePrimitive({
	op: "Suspend",
	[evaluate](_fiber) {
		const thunk = this[args];
		return thunk();
	}
});
/** @internal */
var die$1 = (defect) => exitDie(defect);
/** @internal */
var void_$1 = /*#__PURE__*/ succeed$2(void 0);
/** @internal */
var try_$1 = (options) => {
	const evaluate = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.try") : options.catch;
	return suspend$1(() => {
		try {
			return succeed$2(evaluate());
		} catch (err) {
			return fail$4(catcher(err));
		}
	});
};
/** @internal */
var promise$1 = (evaluate) => callbackOptions(function(resume, signal) {
	evaluate(signal).then((a) => resume(succeed$2(a)), (e) => resume(die$1(e)));
}, evaluate.length !== 0);
/** @internal */
var tryPromise$1 = (options) => {
	const f = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.tryPromise") : options.catch;
	return callbackOptions(function(resume, signal) {
		const failWithCatch = (cause) => suspend$1(() => {
			try {
				return fail$4(internalCall(() => catcher(cause)));
			} catch (err) {
				return die$1(err);
			}
		});
		try {
			f(signal).then((a) => resume(succeed$2(a)), (e) => resume(failWithCatch(e)));
		} catch (err) {
			resume(failWithCatch(err));
		}
	}, f.length !== 0);
};
var callbackOptions = /*#__PURE__*/ function() {
	const Proto = /*#__PURE__*/ makePrimitiveProto({
		op: "Async",
		[evaluate](fiber) {
			let resumed = false;
			let yielded = false;
			const controller = this.withSignal ? new AbortController() : void 0;
			const onCancel = this.register.call(fiber.cache.scheduler, (effect) => {
				if (resumed) return;
				resumed = true;
				if (yielded) fiber.evaluate(effect);
				else yielded = effect;
			}, controller?.signal);
			if (yielded !== false) return yielded;
			yielded = true;
			fiber.supervisor?.onBlock(fiber, this.blockedOn);
			fiber.yieldWith(() => {
				resumed = true;
				fiber.supervisor?.onUnblock(fiber);
			});
			const cancel = controller === void 0 ? onCancel : suspend$1(() => {
				controller.abort();
				return onCancel ?? exitVoid;
			});
			if (cancel !== void 0) fiber._stack.push(asyncFinalizer(cancel));
			return Yield;
		}
	});
	const AsyncImpl = function(register, withSignal, blockedOn) {
		this.register = register;
		this.withSignal = withSignal;
		this.blockedOn = blockedOn;
	};
	AsyncImpl.prototype = Proto;
	return function(register, withSignal, blockedOn) {
		return new AsyncImpl(register, withSignal, blockedOn);
	};
}();
var asyncFinalizer = /*#__PURE__*/ makePrimitive({
	op: "AsyncFinalizer",
	[contAll](fiber) {
		if (fiber.interruptible) {
			fiber.interruptible = false;
			fiber._stack.push(setInterruptibleTrue);
		}
	},
	[contE](cause, _fiber) {
		return hasInterrupts(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$1(cause)) : failCause$1(cause);
	}
});
/**
* `callback` for a register that never reads the AbortSignal. Internal waits
* use it because reading `length` from a fresh closure, as `callback` does to
* decide whether to create a signal, is slow in JavaScriptCore.
*
* @internal
*/
var callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
var fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
/** @internal */
var fnUntraced = (bodyOrOptions, ...pipeables) => {
	const body = fnBody(bodyOrOptions, pipeables);
	const fn = pipeables.length === 0 ? function() {
		return suspend$1(() => fromIteratorUnsafe(body.apply(this, arguments)));
	} : function(...args) {
		let effect = suspend$1(() => fromIteratorUnsafe(body.apply(this, args)));
		for (let i = 0; i < pipeables.length; i++) effect = pipeables[i](effect, ...args);
		return effect;
	};
	return defineFunctionLength(body.length, fn);
};
var defineFunctionLength = (length, fn) => Object.defineProperty(fn, "length", {
	value: length,
	configurable: true
});
var fromIteratorUnsafe = /*#__PURE__*/ function() {
	const Proto = /*#__PURE__*/ makePrimitiveProto({
		op: "Iterator",
		[contA](value, fiber) {
			const iter = this.iterator;
			while (true) {
				const state = iter.next(value);
				if (state.done) return fiber.succeedWith(state.value);
				if (!effectIsExit(state.value)) {
					fiber._stack.push(this);
					return state.value;
				} else if (state.value._tag === "Failure") return state.value;
				value = state.value.value;
			}
		},
		[evaluate](fiber) {
			return this[contA](this.initial, fiber);
		}
	});
	const IteratorImpl = function(iterator, initial) {
		this.iterator = iterator;
		this.initial = initial;
	};
	IteratorImpl.prototype = Proto;
	return function(iterator, initial) {
		return new IteratorImpl(iterator, initial);
	};
}();
/** @internal */
var as = /*#__PURE__*/ dual(2, (self, value) => new ContImpl(self, returnPayload, succeed$2(value)));
var evaluateCont = function(fiber) {
	fiber._stack.push(this);
	return this[args];
};
var OnSuccessProto = /*#__PURE__*/ makePrimitiveProto({
	op: "OnSuccess",
	[evaluate]: evaluateCont
});
var ContImpl = function(self, cont, payload) {
	this[args] = self;
	this[contA] = cont;
	this.payload = payload;
};
ContImpl.prototype = OnSuccessProto;
var returnPayload = function() {
	return this.payload;
};
var continuationMarksStack = /*#__PURE__*/ (() => {
	const limit = /*#__PURE__*/ getStackTraceLimit();
	if (limit === 0) return false;
	const marker = "~effect/Effect/stackProbe";
	const probe = { [marker]: function stackProbe() {
		return /* @__PURE__ */ new Error();
	} };
	setStackTraceLimit(1);
	const error = /*#__PURE__*/ probe[marker]();
	setStackTraceLimit(limit);
	return error.stack?.includes("[as " + marker + "]") === true;
})();
var mapCont = function(value, fiber) {
	const f = this.payload;
	return fiber.succeedWith(continuationMarksStack ? f(value) : internalCall(() => f(value)));
};
var andThenCont = function(value) {
	const f = this.payload;
	return f(value);
};
/** @internal */
var asVoid = (self) => new ContImpl(self, returnPayload, exitVoid);
/** @internal */
var flatMap = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, andThenCont, f));
/** @internal */
var effectIsExit = (effect) => effect[ExitTypeId] !== void 0;
/** @internal */
var map = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, mapCont, f));
/** @internal */
var exitIsSuccess = (self) => self._tag === "Success";
/** @internal */
var exitVoid = /*#__PURE__*/ exitSucceed(void 0);
/** @internal */
var exitAsVoidAll = (exits) => {
	const failures = [];
	for (const exit of exits) if (exit._tag === "Failure") failures.push(...exit.cause.reasons);
	return failures.length === 0 ? exitVoid : exitFailCause(causeFromReasons(failures));
};
/** @internal */
var catchCause$1 = /*#__PURE__*/ dual(2, (self, f) => catchCauseUnary(self, f.length !== 1 ? (cause) => f(cause) : f));
var catchCauseUnary = (self, f) => new OnFailureImpl(self, f);
var OnFailureProto = /*#__PURE__*/ makePrimitiveProto({
	op: "OnFailure",
	[evaluate]: evaluateCont
});
var OnFailureImpl = function(self, f) {
	this[args] = self;
	this[contE] = f;
};
OnFailureImpl.prototype = OnFailureProto;
var OnSuccessAndFailureProto = /*#__PURE__*/ makePrimitiveProto({
	op: "OnSuccessAndFailure",
	[evaluate]: evaluateCont
});
var OnSuccessAndFailureImpl = function(self, onSuccess, onFailure) {
	this[args] = self;
	this[contA] = onSuccess;
	this[contE] = onFailure;
};
OnSuccessAndFailureImpl.prototype = OnSuccessAndFailureProto;
/** @internal */
var exit = (self) => effectIsExit(self) ? exitSucceed(self) : exitPrimitive(self);
var exitPrimitive = /*#__PURE__*/ makePrimitive({
	op: "Exit",
	[evaluate](fiber) {
		fiber._stack.push(this);
		return this[args];
	},
	[contA](value, fiber, exit) {
		return fiber.succeedWith(exit ?? exitSucceed(value));
	},
	[contE](cause, fiber, exit) {
		return fiber.succeedWith(exit ?? exitFailCause(cause));
	}
});
/** @internal */
var ScopeTypeId = "~effect/Scope";
/** @internal */
var ScopeCloseableTypeId = "~effect/Scope/Closeable";
/** @internal */
var scopeClose = (self, exit_) => withFiber((fiber) => {
	fiberEnterUninterruptibleUnsafe(fiber);
	return scopeCloseUnsafe(self, exit_) ?? void_$1;
});
/** @internal */
var scopeCloseUnsafe = (self, exit_) => {
	const state = self.state;
	if (state._tag === "Closed") return;
	self.state = {
		_tag: "Closed",
		exit: exit_
	};
	if (self.parent !== void 0) scopeRemoveFinalizerUnsafe(self.parent, self);
	if (state._tag === "Empty") return;
	if (state.finalizer !== void 0) return runFinalizer(state.finalizer, exit_);
	const finalizers = state.finalizers;
	if (finalizers.size === 1) return runFinalizer(finalizers.values().next().value, exit_);
	return scopeCloseFinalizers(self, finalizers, exit_);
};
var runFinalizer = (finalizer, exit_) => {
	try {
		return finalizer(exit_);
	} catch (defect) {
		return exitDie(defect);
	}
};
var combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : catchCauseUnary(finalizer, (cause) => failCause$1(causeElectDefects(causeCombine(exit_.cause, cause))));
var scopeCloseFinalizers = /*#__PURE__*/ fnUntraced(function* (self, finalizers, exit_) {
	let exits = [];
	const fibers = [];
	const arr = Array.from(finalizers);
	const parent = getCurrentFiber();
	for (let i = arr.length - 1; i >= 0; i--) {
		const [key, finalizer] = arr[i];
		if (self.strategy === "sequential") exits.push(yield* exit(runFinalizer(finalizer, exit_)));
		else if (key !== parent) fibers.push(forkUnsafe$1(parent, runFinalizer(finalizer, exit_), true, true, "inherit"));
	}
	if (fibers.length > 0) exits = yield* fiberAwaitAll(fibers);
	return yield* exitAsVoidAll(exits);
});
/** @internal */
var scopeForkUnsafe = (scope, finalizerStrategy) => {
	const child = makeScope(finalizerStrategy, scope);
	if (scope.state._tag === "Closed") {
		child.state = scope.state;
		return child;
	}
	scopeAddFinalizerUnsafe(scope, child, (exit) => scopeClose(child, exit));
	return child;
};
/** @internal */
var scopeAddFinalizerUnsafe = (scope, key, finalizer) => {
	if (scope.state._tag === "Empty") scope.state = {
		_tag: "Open",
		finalizerKey: key,
		finalizer,
		finalizers: void 0
	};
	else if (scope.state._tag === "Open") {
		const state = scope.state;
		if (state.finalizer !== void 0) {
			state.finalizers = /* @__PURE__ */ new Map([[state.finalizerKey, state.finalizer]]);
			state.finalizerKey = void 0;
			state.finalizer = void 0;
			state.finalizers.set(key, finalizer);
		} else state.finalizers.set(key, finalizer);
	}
};
/** @internal */
var scopeRemoveFinalizerUnsafe = (scope, key) => {
	if (scope.state._tag !== "Open") return;
	const state = scope.state;
	if (state.finalizerKey === key) scope.state = constScopeEmpty;
	else if (state.finalizers !== void 0) {
		state.finalizers.delete(key);
		if (state.finalizers.size === 0) scope.state = constScopeEmpty;
	}
};
var makeScope = (finalizerStrategy = "sequential", parent) => ({
	[ScopeCloseableTypeId]: ScopeCloseableTypeId,
	[ScopeTypeId]: ScopeTypeId,
	strategy: finalizerStrategy,
	parent,
	state: constScopeEmpty
});
var constScopeEmpty = { _tag: "Empty" };
var OnExitImpl = /*#__PURE__*/ function() {
	const Proto = /*#__PURE__*/ makePrimitiveProto({
		op: "OnExit",
		[evaluate](fiber) {
			fiber._stack.push(this);
			return this.effect;
		},
		[contAll](fiber) {
			if (fiber.interruptible && this.interruptible !== true) {
				fiber._stack.push(setInterruptibleTrue);
				fiber.interruptible = false;
			}
		},
		[contA](value, _, exit) {
			exit ??= exitSucceed(value);
			let eff;
			try {
				eff = this.onExit(exit);
			} catch (defect) {
				eff = exitDie(defect);
			}
			return eff ? new ContImpl(eff, returnPayload, exit) : exit;
		},
		[contE](cause, _, exit) {
			exit ??= exitFailCause(cause);
			let eff;
			try {
				eff = this.onExit(exit);
			} catch (defect) {
				eff = exitDie(defect);
			}
			return eff ? new ContImpl(combineFinalizerCause(exit, eff), returnPayload, exit) : exit;
		}
	});
	const OnExitImpl = function(effect, onExit, interruptible) {
		this.effect = effect;
		this.onExit = onExit;
		this.interruptible = interruptible;
	};
	OnExitImpl.prototype = Proto;
	return OnExitImpl;
}();
/** @internal */
var onExitPrimitive = (effect, onExit, interruptible) => new OnExitImpl(effect, onExit, interruptible);
/** @internal */
var onExit = /*#__PURE__*/ dual(2, onExitPrimitive);
/** @internal */
var uninterruptible = (self) => withFiber((fiber) => {
	if (!fiber.interruptible) return self;
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return self;
});
var setInterruptibleTrue = /*#__PURE__*/ (/* @__PURE__ */ makePrimitive({
	op: "SetInterruptible",
	[contAll](fiber) {
		fiber.interruptible = this[args];
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$1(fiber._interruptedCause);
	}
}))(true);
/**
* Makes the current fiber uninterruptible for the returned effect without an
* extra primitive. Call only within `withFiber`.
*
* @internal
*/
var fiberEnterUninterruptibleUnsafe = (fiber) => {
	const impl = fiber;
	if (!impl.interruptible) return;
	impl.interruptible = false;
	impl._stack.push(setInterruptibleTrue);
};
/** @internal */
var whileLoop = /*#__PURE__*/ makePrimitive({
	op: "While",
	[contA](value, fiber) {
		this[args].step(value);
		if (this["~effect/Effect/args"].while()) {
			fiber._stack.push(this);
			return this[args].body();
		}
		return exitVoid;
	},
	[evaluate](fiber) {
		if (this["~effect/Effect/args"].while()) {
			fiber._stack.push(this);
			return this[args].body();
		}
		return exitVoid;
	}
});
/** @internal */
var forEach = /*#__PURE__*/ dual((args) => typeof args[1] === "function", (iterable, f, options) => suspend$1(() => {
	const concurrency = resolveConcurrency(options?.concurrency);
	if (concurrency === 1) return forEachSequential(iterable, f, options);
	const items = fromIterable(iterable);
	let length = items.length;
	if (length === 0) return options?.discard ? void_$1 : succeed$2([]);
	const out = options?.discard ? void 0 : new Array(length);
	const eff = forEachConcurrent({
		f,
		out
	}, items, { concurrency });
	return eff ? as(eff, out) : succeed$2(out);
}));
var arrayValues = Array.prototype[Symbol.iterator];
var noArgs = [];
var forEachSequential = (iterable, f, options) => {
	const out = options?.discard ? void 0 : [];
	const iterate = iterable[Symbol.iterator];
	let index = 0;
	let loop;
	if (iterate === arrayValues && Array.isArray(iterable)) {
		const items = iterable;
		let length = Math.trunc(items.length);
		if (!(length > 0)) return out ? succeed$2(out) : void_$1;
		loop = whileLoop({
			while: () => index < length,
			body: () => f(items[index], index++),
			step: (b) => {
				if (out) out.push(b);
				length = Math.trunc(items.length);
			}
		});
	} else {
		const iterator = Reflect.apply(iterate, iterable, noArgs);
		let state = iterator.next();
		loop = whileLoop({
			while: () => !state.done,
			body: () => f(state.value, index++),
			step: (b) => {
				if (out) out.push(b);
				state = iterator.next();
			}
		});
	}
	return out ? as(loop, out) : loop;
};
/** @internal */
var resolveConcurrency = (concurrency) => concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency ?? 1);
var iterateConcurrentImpl = (options) => {
	const onItem = options.onItem;
	const step = options.step;
	return (state, items, opts) => {
		let index = 0;
		const end = opts.end ?? items.length;
		const concurrency = opts.concurrency;
		let done = false;
		let parentFiber;
		let fibers;
		let resume;
		let terminal;
		let effect;
		const failDefect = (error) => {
			const defect = exitDie(error);
			terminal = defect;
			done = true;
			return fibers && fibers.size > 0 ? flatMap(uninterruptible(fiberInterruptAll(Array.from(fibers))), () => terminal ?? defect) : defect;
		};
		const go = () => {
			let paused = false;
			for (; !terminal && index < end; index++) {
				const item = items[index];
				const eff = effect ?? onItem(state, item, index);
				if (effectIsExit(eff)) {
					terminal = step(state, item, eff, index);
					if (terminal) break;
				} else if (!parentFiber) {
					fibers = /* @__PURE__ */ new Set();
					return callbackNoSignal((cb) => {
						parentFiber = getCurrentFiber();
						effect = eff;
						resume = cb;
						let result;
						try {
							result = go();
						} catch (error) {
							return cb(failDefect(error));
						}
						if (result) return cb(result);
						return suspend$1(() => {
							terminal ??= exitVoid;
							return flatMap(fibers ? fiberInterruptAll(fibers) : void_$1, () => terminal?._tag === "Failure" ? terminal : void_$1);
						});
					}, fibers);
				} else {
					effect = void 0;
					const fiber = forkUnsafe$1(parentFiber, eff, true, true, "inherit");
					if (fiber._exit) {
						terminal = step(state, item, fiber._exit, index);
						if (terminal) break;
						continue;
					}
					fibers.add(fiber);
					const currentIndex = index;
					fiber.addObserver((exit) => {
						fibers.delete(fiber);
						try {
							if (terminal) {
								if (exit._tag === "Failure") {
									const reasons = exit.cause.reasons.filter((reason) => reason._tag !== "Interrupt");
									if (reasons.length > 0) {
										const cause = causeFromReasons(reasons);
										terminal = exitFailCause(terminal._tag === "Failure" ? causeElectDefects(causeCombine(terminal.cause, cause)) : cause);
									}
								}
							} else {
								const result = step(state, item, exit, currentIndex);
								if (result) {
									terminal = result;
									go();
								}
							}
							if (paused) {
								const eff = go();
								if (eff) resume(eff);
							} else if (done && fibers.size === 0) resume(terminal ?? void_$1);
						} catch (error) {
							resume(failDefect(error));
						}
					});
					if (fibers.size < concurrency) continue;
					paused = true;
					index++;
					return;
				}
			}
			done = true;
			if (terminal) {
				if (fibers && fibers.size > 0) {
					const annotations = fiberStackAnnotations(parentFiber);
					fibers.forEach((f) => f.interruptUnsafe(parentFiber.id, annotations));
					return;
				}
				if (resume || terminal._tag === "Failure") return terminal;
			} else if (resume) {
				if (!fibers) return exitVoid;
				else if (fibers.size === 0) resume(void_$1);
			}
		};
		return go();
	};
};
var forEachConcurrent = /*#__PURE__*/ iterateConcurrentImpl({
	onItem(state, item, index) {
		return state.f(item, index);
	},
	step(state, _, exit, index) {
		if (exit._tag === "Failure") return exit;
		else if (state.out) state.out[index] = exit.value;
	}
});
/** @internal */
var forkUnsafe$1 = (parent, effect, immediate = false, daemon = false, uninterruptible = false) => {
	const parentRuntime = parent;
	const interruptible = uninterruptible === "inherit" ? parentRuntime.interruptible : !uninterruptible;
	const child = new FiberImpl(parentRuntime.context, interruptible, parentRuntime);
	if (!daemon) {
		parentRuntime.children().add(child);
		child._parent = parentRuntime;
	}
	if (immediate) child.evaluate(effect);
	else {
		child._asyncContext = captureAsyncContext();
		child.yieldNow(effect, 0, false, parentRuntime.currentDispatcher);
	}
	return child;
};
/** @internal */
var UnknownErrorTypeId = "~effect/Cause/UnknownError";
/** @internal */
var UnknownError = class extends (/*#__PURE__*/ TaggedError$1("UnknownError")) {
	[UnknownErrorTypeId] = UnknownErrorTypeId;
	constructor(cause, message) {
		super({
			message,
			cause
		});
	}
};
var colors = {
	bold: "1",
	red: "31",
	green: "32",
	yellow: "33",
	blue: "34",
	cyan: "36",
	white: "37",
	gray: "90",
	black: "30",
	bgBrightRed: "101"
};
colors.gray, colors.blue, colors.green, colors.yellow, colors.red, colors.bgBrightRed, colors.black;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scope.js
/**
* Controls how long resources stay open.
*
* A scope is a lifetime boundary. Code can register cleanup effects on it, and
* closing the scope runs those cleanups with the `Exit` value that ended the
* work. Most application code uses higher-level APIs such as `Effect.scoped`
* and `Layer`, while this module is useful when code needs to create, provide,
* fork, close, or inspect scopes directly.
*
* By default, closing a scope runs finalizers one at a time, most recently
* registered first. A scope with the parallel strategy runs them concurrently.
*
* @stability stable
* @since 2.0.0
*/
/**
* Creates a closeable child scope synchronously and registers it with a parent scope.
*
* **When to use**
*
* Use when a child scope must be created synchronously and the caller controls
* both parent and child scope lifetimes.
*
* **Details**
*
* Closing the parent closes the child with the same exit value, and closing the
* child detaches it from the parent. The optional finalizer strategy configures
* the child scope and defaults to `"sequential"` when omitted.
*
* **Example** (Creating a child scope synchronously)
*
* ```ts import.meta.vitest
* import { Effect, Exit, Scope } from "effect"
*
* const cleanups: Array<string> = []
* const program = Effect.gen(function*() {
*   const parentScope = Scope.makeUnsafe("sequential")
*   const childScope = Scope.forkUnsafe(parentScope, "parallel")
*   yield* Scope.addFinalizer(parentScope, Effect.sync(() => cleanups.push("parent")))
*   yield* Scope.addFinalizer(childScope, Effect.sync(() => cleanups.push("child")))
*   yield* Scope.close(childScope, Exit.void)
*   yield* Scope.close(parentScope, Exit.void)
* })
*
* Effect.runSync(program)
* cleanups // => ["child", "parent"]
* ```
*
* @stability stable
* @category combinators
* @since 4.0.0
*/
var forkUnsafe = scopeForkUnsafe;
/**
* Closes a scope and runs its registered finalizers.
*
* **When to use**
*
* Use to close a scope manually with a specific exit value.
*
* **Details**
*
* Each finalizer receives the supplied `Exit`. A sequential scope runs them
* one at a time in reverse registration order; a parallel scope runs them
* concurrently.
*
* By default, finalizers run uninterruptibly, so interrupting the closing fiber
* waits for them to finish. A finalizer can use `Effect.interruptible` to
* allow interruption within part of its cleanup.
*
* **Gotchas**
*
* Closing a scope that is already closed returns immediately, even when the
* finalizers of an earlier close are still running.
*
* **Example** (Running scope finalizers)
*
* ```ts import.meta.vitest
* import { Effect, Exit, Scope } from "effect"
*
* const events: Array<string> = []
* const resourceManagement = Effect.gen(function*() {
*   const scope = yield* Scope.make("sequential")
*   yield* Scope.addFinalizer(scope, Effect.sync(() => events.push("database")))
*   yield* Scope.addFinalizer(scope, Effect.sync(() => events.push("file")))
*   yield* Scope.addFinalizer(scope, Effect.sync(() => events.push("memory")))
*   events.push("work")
*   yield* Scope.close(scope, Exit.succeed("Success!"))
* })
*
* Effect.runSync(resourceManagement)
* events // => ["work", "memory", "file", "database"]
* ```
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
var close = scopeClose;
var LayerProto = {
	["~effect/Layer"]: {
		_ROut: identity,
		_E: identity,
		_RIn: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var fromBuildUnsafe = (build) => {
	const self = Object.create(LayerProto);
	self.build = build;
	return self;
};
/**
* Constructs a `Layer` from a function that uses a `MemoMap` and `Scope` to
* build the layer.
*
* **Details**
*
* The function receives a `MemoMap` for memoization and a `Scope` for resource management.
* A child scope is created, and if the build fails, the child scope is closed.
*
* **Example** (Constructing a layer from a build function)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* const databaseLayer = Layer.fromBuild(() =>
*   Effect.sync(() =>
*     Context.make(Database, {
*       query: (sql: string) => Effect.succeed("result")
*     })
*   )
* )
*
* const program = Database.use((database) => database.query("SELECT 1"))
* Effect.runSync(Effect.provide(program, databaseLayer)) // => "result"
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromBuild = (build) => fromBuildUnsafe((memoMap, scope) => {
	const layerScope = forkUnsafe(scope);
	return onExit(build(memoMap, layerScope), (exit) => exit._tag === "Failure" ? close(layerScope, exit) : void_$1);
});
/**
* Constructs a `Layer` from a function that uses a `MemoMap` and `Scope` to
* build the layer, with automatic memoization.
*
* **Details**
*
* This is similar to `fromBuild` but provides automatic memoization of the layer construction.
* The layer will be memoized based on the provided `MemoMap`.
*
* **Example** (Memoizing layer construction)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* const databaseLayer = Layer.fromBuildMemo(() =>
*   Effect.sync(() =>
*     Context.make(Database, {
*       query: (sql: string) => Effect.succeed("result")
*     })
*   )
* )
*
* const program = Database.use((database) => database.query("SELECT 1"))
* Effect.runSync(Effect.provide(program, databaseLayer)) // => "result"
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromBuildMemo = (build) => {
	const self = fromBuild((memoMap, scope) => memoMap.getOrElseMemoize(self, scope, build));
	return self;
};
/**
* Constructs a layer that provides a single service from an already available
* value.
*
* **When to use**
*
* Use when you need a `Layer` that provides a service from an already
* constructed implementation without effectful acquisition.
*
* **Example** (Creating a layer from a service implementation)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* const DatabaseLayer = Layer.succeed(Database, {
*   query: Effect.fn("Database.query")((sql: string) => Effect.succeed(`Query result: ${sql}`))
* })
* const program = Database.use((database) => database.query("SELECT 1"))
* Effect.runSync(Effect.provide(program, DatabaseLayer)) // => "Query result: SELECT 1"
* ```
*
* @see {@link sync} for constructing layers from lazy values
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var succeed$1 = function() {
	if (arguments.length === 1) return (resource) => succeedContext(make$2(arguments[0], resource));
	return succeedContext(make$2(arguments[0], arguments[1]));
};
/**
* Constructs a layer that provides all services in an already available
* `Context`.
*
* **When to use**
*
* Use when you need a `Layer` built from an existing `Context`, including when
* you need to provide multiple services at once.
*
* **Details**
*
* This is a more general version of `succeed` that allows you to provide
* multiple services at once through a `Context`.
*
* **Example** (Providing multiple services from a context)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* class Logger extends Context.Service<Logger, {
*   readonly log: (msg: string) => Effect.Effect<void>
* }>()("Logger") {}
*
* const logs: Array<string> = []
* const context = Context.make(Database, {
*   query: Effect.fn("Database.query")((sql: string) => Effect.succeed("result"))
* }).pipe(
*   Context.add(Logger, {
*     log: (msg: string) => Effect.sync(() => logs.push(msg))
*   })
* )
*
* const layer = Layer.succeedContext(context)
* const program = Logger.use((logger) => logger.log("ready"))
* Effect.runSync(Effect.provide(program, layer))
* logs // => ["ready"]
* ```
*
* @see {@link succeed} for providing a single service from a value
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var succeedContext = (context) => fromBuildUnsafe(constant(succeed$2(context)));
var mergeAllEffect = (layers, memoMap, scope) => {
	const parentScope = forkUnsafe(scope, "parallel");
	return forEach(layers, (layer) => layer.build(memoMap, forkUnsafe(parentScope, "sequential")), { concurrency: layers.length }).pipe(map((context) => mergeAll$1(...context)));
};
/**
* Combines all the provided layers concurrently, creating a new layer with
* merged input, error, and output types.
*
* **When to use**
*
* Use when you need to combine multiple independent layers.
*
* **Details**
*
* All layers are built concurrently, and their outputs are merged into a single layer.
*
* If multiple merged layers depend on the same layer value, that dependency is
* shared by default. Reuse a named layer value when you want services to share
* the same resource, such as one database pool.
*
* **Example** (Merging independent layers)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* class Logger extends Context.Service<Logger, {
*   readonly log: (msg: string) => Effect.Effect<void>
* }>()("Logger") {}
*
* const dbLayer = Layer.succeed(Database, {
*   query: Effect.fn("Database.query")((sql: string) => Effect.succeed("result"))
* })
* const logs: Array<string> = []
* const loggerLayer = Layer.succeed(Logger, {
*   log: Effect.fn("Logger.log")((msg: string) => Effect.sync(() => logs.push(msg)))
* })
*
* const mergedLayer = Layer.mergeAll(dbLayer, loggerLayer)
* const program = Logger.use((logger) => logger.log("ready"))
* Effect.runSync(Effect.provide(program, mergedLayer))
* logs // => ["ready"]
* ```
*
* @see {@link merge} for merging one layer with another layer or array
*
* @stability stable
* @category zipping
* @since 2.0.0
*/
var mergeAll = (...layers) => fromBuildMemo((memoMap, scope) => mergeAllEffect(layers, memoMap, scope));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effect.js
/**
* Creates an `Effect` that represents an asynchronous computation guaranteed to
* succeed.
*
* **When to use**
*
* Use to convert a `Promise` into an `Effect` when the async operation is
* guaranteed to succeed and will not reject.
*
* **Details**
*
* If `evaluate` declares a parameter, it receives an `AbortSignal` that is
* aborted if the effect is interrupted. Zero-argument thunks do not allocate
* an `AbortController`.
*
* **Gotchas**
*
* The `Promise` must not reject. If it rejects, the rejection is treated as a
* defect, not as a typed failure. Use `tryPromise` when rejection is expected.
*
* Interruption aborts the provided `AbortSignal`, but the underlying
* asynchronous operation only stops if it observes that signal.
*
* The parameter check reads the `length` property of `evaluate`, which does
* not count a rest parameter or any parameter from the first default value
* onward. `(...args) => ...` and `(signal = fallback) => ...` therefore
* receive `undefined` instead of a signal, as do wrappers that forward
* arguments through rest parameters. Declare the signal as an ordinary
* parameter: `(signal) => ...`.
*
* **Example** (Wrapping a non-rejecting Promise)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const succeedAsync = (message: string) =>
*   Effect.promise<string>(() => Promise.resolve(message))
*
* //      ┌─── Effect<string, never, never>
* //      ▼
* const program = succeedAsync("Async operation completed successfully!")
* await Effect.runPromise(program) // => "Async operation completed successfully!"
* ```
*
* @see {@link tryPromise} for a version that can handle failures.
* @stability stable
* @category constructors
* @since 2.0.0
*/
var promise = promise$1;
/**
* Creates an `Effect` from an asynchronous computation that may throw or
* reject, mapping failures into the error channel.
*
* **When to use**
*
* Use when you need to perform asynchronous operations that might fail, such
* as fetching data from an API, and want thrown exceptions or rejected promises
* captured as Effect errors.
*
* **Details**
*
* The promise thunk is evaluated when the effect runs. If it returns a promise
* that resolves, the resolved value becomes the success value. If the thunk
* throws before returning a promise, or if the returned promise rejects, the
* thrown or rejected value is mapped into the error channel.
*
* Passing the thunk directly maps failures to {@link Cause.UnknownError}.
* Passing `{ try, catch }` uses `catch` to map failures to an error of type
* `E`.
*
* If the thunk declares a parameter, it receives an `AbortSignal` that is
* aborted if the effect is interrupted. The underlying asynchronous operation
* only stops if it observes that signal. Zero-argument thunks do not allocate
* an `AbortController`.
*
* **Gotchas**
*
* If `catch` throws while mapping the error, that thrown value is treated as a
* defect. Return the error value you want in the error channel instead of
* throwing it.
*
* The parameter check reads the thunk's `length` property, which does not
* count a rest parameter or any parameter from the first default value
* onward. `(...args) => ...` and `(signal = fallback) => ...` therefore
* receive `undefined` instead of a signal, as do wrappers that forward
* arguments through rest parameters. Declare the signal as an ordinary
* parameter: `(signal) => ...`.
*
* **Example** (Wrapping a fetch request that may fail)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const getTodo = (id: number) =>
*   Effect.tryPromise(() => Promise.resolve({ id, completed: false }))
*
* //      ┌─── Effect<{ id: number; completed: boolean }, UnknownError, never>
* //      ▼
* const program = getTodo(1)
* await Effect.runPromise(program) // => { id: 1, completed: false }
* ```
*
* **Example** (Mapping Promise rejections to a tagged error)
*
* ```ts import.meta.vitest
* import { Data, Effect } from "effect"
*
* class TodoFetchError extends Data.TaggedError("TodoFetchError")<{ readonly cause: unknown }> {}
*
* const getTodo = (id: number) =>
*   Effect.tryPromise({
*     try: () => Promise.reject(`Todo ${id} is unavailable`),
*     // remap the error
*     catch: (cause) => new TodoFetchError({ cause })
*   })
*
* //      ┌─── Effect<never, TodoFetchError, never>
* //      ▼
* const program = Effect.flip(getTodo(1))
* const error = await Effect.runPromise(program)
* error._tag // => "TodoFetchError"
* ```
*
* @see {@link promise} if the effectful computation is asynchronous and does not throw errors.
* @stability stable
* @category constructors
* @since 2.0.0
*/
var tryPromise = tryPromise$1;
/**
* Creates an `Effect` that always succeeds with a given value.
*
* **When to use**
*
* Use when an effect should complete successfully with a specific value without any errors
* or external dependencies.
*
* **Example** (Creating a successful effect)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* // Creating an effect that represents a successful scenario
* //
* //      ┌─── Effect<number, never, never>
* //      ▼
* const success = Effect.succeed(42)
* Effect.runSync(success) // => 42
* ```
*
* @see {@link fail} to create an effect that represents a failure.
* @stability stable
* @category constructors
* @since 2.0.0
*/
var succeed = succeed$2;
/**
* Creates an `Effect` lazily, delaying construction until it is needed.
*
* **When to use**
*
* Use when you need to defer the evaluation of an effect until it is required.
*
* **Details**
*
* `suspend` takes a thunk that represents an effect and delays creating it
* until the suspended effect is evaluated. This is useful for optimizing
* expensive computations, managing circular dependencies such as recursive
* functions, and helping TypeScript unify return types when branches construct
* different effects. Any side effects or scoped captures inside the thunk are
* re-executed on each invocation.
*
* **Gotchas**
*
* If the thunk throws, the thrown value is treated as a defect, not as a typed
* failure. Use `Effect.try` when a throw should become a typed failure.
*
* **Example** (Lazily evaluating side effects)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* let i = 0
*
* const bad = Effect.succeed(i++)
*
* const good = Effect.suspend(() => Effect.succeed(i++))
*
* Effect.runSync(bad) // => 0
* Effect.runSync(bad) // => 0
*
* Effect.runSync(good) // => 1
* Effect.runSync(good) // => 2
* ```
*
* **Example** (Suspending recursive Fibonacci evaluation)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const blowsUp = (n: number): Effect.Effect<number> =>
*   n < 2
*     ? Effect.succeed(1)
*     : Effect.zipWith(blowsUp(n - 1), blowsUp(n - 2), (a, b) => a + b)
*
* // console.log(Effect.runSync(blowsUp(32)))
* // crash: JavaScript heap out of memory
*
* const allGood = (n: number): Effect.Effect<number> =>
*   n < 2
*     ? Effect.succeed(1)
*     : Effect.zipWith(
*         Effect.suspend(() => allGood(n - 1)),
*         Effect.suspend(() => allGood(n - 2)),
*         (a, b) => a + b
*       )
*
* Effect.runSync(allGood(16)) // => 1597
* ```
*
* **Example** (Helping TypeScript infer recursive effect types)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* //   Without suspend, TypeScript may struggle with type inference.
* //   Inferred type:
* //     (a: number, b: number) =>
* //       Effect<never, Error, never> | Effect<number, never, never>
* const withoutSuspend = (a: number, b: number) =>
*   b === 0
*     ? Effect.fail(new Error("Cannot divide by zero"))
*     : Effect.succeed(a / b)
*
* //   Using suspend to unify return types.
* //   Inferred type:
* //     (a: number, b: number) => Effect<number, Error, never>
* const withSuspend = (a: number, b: number) =>
*   Effect.suspend(() =>
*     b === 0
*       ? Effect.fail(new Error("Cannot divide by zero"))
*       : Effect.succeed(a / b)
*   )
*
* Effect.runSync(withSuspend(6, 2)) // => 3
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var suspend = suspend$1;
/**
* Creates an `Effect` that represents a synchronous side-effectful computation.
*
* **When to use**
*
* Use when you need to wrap a synchronous side-effectful operation that is not
* expected to throw.
*
* **Details**
*
* The provided function is evaluated lazily when the effect runs.
*
* **Gotchas**
*
* The function must not throw. If it throws, the thrown value is treated as a
* defect, not as a typed failure. Use `try` when throwing is expected.
*
* **Example** (Capturing synchronous logging in an Effect)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* const log = (message: string) =>
*   Effect.sync(() => {
*     void output.push(message) // side effect
*   })
*
* //      ┌─── Effect<void, never, never>
* //      ▼
* const program = log("Hello, World!")
* Effect.runSync(program)
* output // => ["Hello, World!"]
* ```
*
* @see {@link try_ | try} for a version that can handle failures.
* @stability stable
* @category constructors
* @since 2.0.0
*/
var sync = sync$1;
var void_ = void_$1;
/**
* Creates an `Effect` that represents a recoverable error.
*
* **When to use**
*
* Use to explicitly signal a recoverable error in an `Effect`.
*
* **Details**
*
* The error keeps propagating unless it is handled. You can handle tagged
* errors with functions like {@link catchTag} or {@link catchTags}.
*
* **Example** (Creating a failed effect)
*
* ```ts import.meta.vitest
* import { Data, Effect } from "effect"
*
* class OperationFailedError extends Data.TaggedError("OperationFailedError")<{}> {}
*
* //      ┌─── Effect<never, OperationFailedError, never>
* //      ▼
* const failure = Effect.fail(
*   new OperationFailedError()
* )
* Effect.runSync(Effect.flip(failure))._tag // => "OperationFailedError"
* ```
*
* @see {@link succeed} to create an effect that represents a successful value.
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fail$3 = fail$4;
/**
* Creates an `Effect` that represents a failure with a specific `Cause`.
*
* **When to use**
*
* Use when you already have a full `Cause` and need to preserve defects,
* interruptions, annotations, or combined failures in the effect's failure
* channel.
*
* **Details**
*
* This function allows you to create effects that fail with complex error
* structures, including multiple errors, defects, interruptions, and more.
*
* **Example** (Failing with a full Cause)
*
* ```ts import.meta.vitest
* import { Cause, Effect } from "effect"
*
* const program = Effect.failCause(
*   Cause.fail("Network error")
* )
*
* Effect.runSync(Effect.flip(program)) // => "Network error"
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var failCause = failCause$1;
/**
* Creates an effect that terminates a fiber with a specified error.
*
* **When to use**
*
* Use when you need an `Effect` to report an unrecoverable defect instead of a
* typed error.
*
* **Details**
*
* The `die` function is used to signal a defect, which represents a critical
* and unexpected error in the code. When invoked, it produces an effect that
* does not handle the error and instead terminates the fiber.
*
* The error channel of the resulting effect is of type `never`, indicating that
* it cannot recover from this failure.
*
* **Example** (Failing on division by zero)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
*
* const defect = new Error("Cannot divide by zero")
* const divide = (a: number, b: number) =>
*   b === 0
*     ? Effect.die(defect)
*     : Effect.succeed(a / b)
*
* //      ┌─── Effect<number, never, never>
* //      ▼
* const program = divide(1, 0)
*
* Effect.runSyncExit(program) // => Exit.die(defect)
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var die = die$1;
var try_ = try_$1;
/**
* Runs a recovery effect with the full cause of failure.
*
* **When to use**
*
* Use when you need to recover from an `Effect` by inspecting the full `Cause`,
* including recoverable failures, defects, and interruptions, instead of only
* the typed error value.
*
* **Details**
*
* The handler can recover from an interruption in the cause, such as one from
* `Effect.interrupt` or from joining an interrupted fiber.
*
* Interruption of the fiber running `catchCause` is different. In an
* interruptible region, the handler is skipped and the fiber runs its cleanup
* before exiting. A handler in an uninterruptible region can handle an
* interruption delivered in an inner interruptible region. A pending request
* alone neither invokes that handler nor adds an interruption to an unrelated
* failure while the fiber remains uninterruptible.
*
* Defects are unexpected errors that typically shouldn't be recovered from, as
* they often indicate serious issues. However, in some cases, such as
* dynamically loaded plugins, controlled recovery might be needed.
*
* **Example** (Recovering from full failure causes)
*
* ```ts import.meta.vitest
* import { Cause, Effect } from "effect"
* const output: Array<unknown> = []
*
* // An effect that might fail in different ways
* const program = Effect.die("Something went wrong")
*
* // Recover from any cause (including defects)
* const recovered = Effect.catchCause(program, (cause) => {
*   if (Cause.hasDies(cause)) {
*     return Effect.sync(() => { output.push("Caught defect") }).pipe(
*       Effect.as("Recovered from defect")
*     )
*   }
*   return Effect.succeed("Unknown error")
* })
*
* void output.push(Effect.runSync(recovered))
* output // => ["Caught defect", "Recovered from defect"]
* ```
*
* @stability stable
* @category error handling
* @since 4.0.0
*/
var catchCause = catchCause$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/ByteSize.js
var bigint0 = /*#__PURE__*/ BigInt(0);
var bigint1 = /*#__PURE__*/ BigInt(1);
var decimalBase = /*#__PURE__*/ BigInt(1e3);
var binaryBase = /*#__PURE__*/ BigInt(1024);
var decimalUnits = [
	{
		symbol: "B",
		factor: bigint1,
		names: [
			"B",
			"byte",
			"bytes"
		]
	},
	{
		symbol: "kB",
		factor: decimalBase,
		names: [
			"kB",
			"kilobyte",
			"kilobytes"
		]
	},
	{
		symbol: "MB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(2),
		names: [
			"MB",
			"megabyte",
			"megabytes"
		]
	},
	{
		symbol: "GB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(3),
		names: [
			"GB",
			"gigabyte",
			"gigabytes"
		]
	},
	{
		symbol: "TB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(4),
		names: [
			"TB",
			"terabyte",
			"terabytes"
		]
	},
	{
		symbol: "PB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(5),
		names: [
			"PB",
			"petabyte",
			"petabytes"
		]
	},
	{
		symbol: "EB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(6),
		names: [
			"EB",
			"exabyte",
			"exabytes"
		]
	},
	{
		symbol: "ZB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(7),
		names: [
			"ZB",
			"zettabyte",
			"zettabytes"
		]
	},
	{
		symbol: "YB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(8),
		names: [
			"YB",
			"yottabyte",
			"yottabytes"
		]
	},
	{
		symbol: "RB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(9),
		names: [
			"RB",
			"ronnabyte",
			"ronnabytes"
		]
	},
	{
		symbol: "QB",
		factor: decimalBase ** /*#__PURE__*/ BigInt(10),
		names: [
			"QB",
			"quettabyte",
			"quettabytes"
		]
	}
];
var binaryUnits = [
	decimalUnits[0],
	{
		symbol: "KiB",
		factor: binaryBase,
		names: [
			"KiB",
			"kibibyte",
			"kibibytes"
		]
	},
	{
		symbol: "MiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(2),
		names: [
			"MiB",
			"mebibyte",
			"mebibytes"
		]
	},
	{
		symbol: "GiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(3),
		names: [
			"GiB",
			"gibibyte",
			"gibibytes"
		]
	},
	{
		symbol: "TiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(4),
		names: [
			"TiB",
			"tebibyte",
			"tebibytes"
		]
	},
	{
		symbol: "PiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(5),
		names: [
			"PiB",
			"pebibyte",
			"pebibytes"
		]
	},
	{
		symbol: "EiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(6),
		names: [
			"EiB",
			"exbibyte",
			"exbibytes"
		]
	},
	{
		symbol: "ZiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(7),
		names: [
			"ZiB",
			"zebibyte",
			"zebibytes"
		]
	},
	{
		symbol: "YiB",
		factor: binaryBase ** /*#__PURE__*/ BigInt(8),
		names: [
			"YiB",
			"yobibyte",
			"yobibytes"
		]
	}
];
var allUnits = [...decimalUnits, .../*#__PURE__*/ binaryUnits.slice(1)];
var unitsByName = /*#__PURE__*/ new Map(/*#__PURE__*/ allUnits.flatMap((unit) => unit.names.map((name) => [name, unit])));
var make$1 = (value) => value;
var invalid = (message) => {
	throw new Error(`Invalid ByteSize: ${message}`);
};
var fromNumber = (input) => {
	if (!Number.isSafeInteger(input) || input < 0) return invalid(`expected a non-negative safe integer, received ${input}`);
	return make$1(BigInt(input));
};
var scaleDecimal = (quantity, factor) => {
	const match = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(quantity);
	if (match === null) return void 0;
	const fraction = match[2] ?? "";
	const numerator = BigInt(match[1] + fraction) * factor;
	const shift = Number(match[3] ?? 0) - fraction.length;
	if (shift >= 0) return numerator * BigInt(10) ** BigInt(shift);
	const scale = BigInt(10) ** BigInt(-shift);
	return numerator % scale === bigint0 ? numerator / scale : void 0;
};
/**
* Parses a byte-size string and throws for invalid syntax, unsupported units,
* or quantities that do not represent non-negative integral bytes.
*
* **Details**
*
* Accepts decimal fractions, canonical SI and IEC symbols, lowercase unit
* names, and whitespace around the quantity and unit. Parsing uses exact
* bigint arithmetic, including above the safe integer range.
*
* @see {@link fromString} for non-throwing validation
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var fromStringUnsafe = (input) => {
	const match = /^\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$/.exec(input);
	if (match === null) return invalid(`unsupported syntax ${JSON.stringify(input)}`);
	const unit = unitsByName.get(match[2]);
	if (unit === void 0) return invalid(`unsupported unit ${JSON.stringify(match[2])}`);
	const value = scaleDecimal(match[1], unit.factor);
	if (value === void 0) return invalid(`${JSON.stringify(input)} does not represent an integral number of bytes`);
	return make$1(value);
};
/**
* Decodes a trusted input into a byte size and throws for invalid input.
*
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var fromInputUnsafe = (input) => {
	switch (typeof input) {
		case "bigint":
			if (input < bigint0) return invalid(`expected a non-negative bigint, received ${input}`);
			return make$1(input);
		case "number": return fromNumber(input);
		case "string": return fromStringUnsafe(input);
	}
	return invalid(`unsupported input ${input}`);
};
/**
* Creates a byte size from a non-negative byte count.
*
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var bytes = (value) => typeof value === "bigint" ? fromInputUnsafe(value) : fromNumber(value);
var ChannelProto = {
	["~effect/Channel"]: {
		_Env: identity,
		_InErr: identity,
		_InElem: identity,
		_OutErr: identity,
		_OutElem: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
/**
* Creates a `Channel` from a transformation function that operates on upstream pulls.
*
* **Example** (Creating channels from transforms)
*
* ```ts import.meta.vitest
* import { Channel, Effect } from "effect"
*
* const channel = Channel.fromTransform((upstream, scope) =>
*   Effect.succeed(upstream)
* )
* await Effect.runPromise(Channel.runCollect(channel)) // => []
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromTransform$1 = (transform) => {
	const self = Object.create(ChannelProto);
	self.transform = (upstream, scope) => catchCause(transform(upstream, scope), (cause) => succeed(failCause(cause)));
	return self;
};
/**
* Creates a `Channel` from an `Effect` that produces a `Pull`.
*
* **Example** (Creating channels from pulls)
*
* ```ts import.meta.vitest
* import { Cause, Channel, Effect } from "effect"
*
* const channel = Channel.fromPull(Effect.sync(() => {
*   let emitted = false
*   return Effect.suspend(() => {
*     if (emitted) return Cause.done()
*     emitted = true
*     return Effect.succeed(42)
*   })
* }))
* await Effect.runPromise(Channel.runCollect(channel)) // => [42]
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromPull = (effect) => fromTransform$1((_, __) => effect);
/**
* Constructs a channel that fails immediately with the specified error.
*
* **Example** (Failing with an error)
*
* ```ts import.meta.vitest
* import { Channel, Effect, Exit } from "effect"
*
* const failedChannel = Channel.fail("Something went wrong")
* Effect.runSync(Effect.exit(Channel.runCollect(failedChannel))) // => Exit.fail("Something went wrong")
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fail$2 = (error) => fromPull(succeed(fail$3(error)));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/PlatformError.js
/**
* Normalized errors for platform APIs.
*
* Platform services such as file systems, terminals, and sockets use
* `PlatformError` to report host-level failures in a consistent shape. The
* wrapper records whether the problem came from an invalid argument or from the
* operating system, while preserving useful details such as the module, method,
* path, descriptor, description, and original cause when available.
*
* @stability unstable
* @since 4.0.0
*/
var TypeId$4 = "~effect/PlatformError";
/**
* Error data for an invalid argument passed to a platform API.
*
* **When to use**
*
* Use when you need to model caller input rejected before a platform operation
* runs, including invalid-argument reason data.
*
* **Details**
*
* The error records the module and method that rejected the argument, with an
* optional description and cause. It is usually wrapped in `PlatformError`.
*
* @see {@link badArgument} for creating a wrapped `PlatformError` whose reason is `BadArgument`
* @see {@link SystemError} for failures reported by the host platform or operating system
* @see {@link PlatformError} for the wrapper used by most platform APIs
*
* @stability unstable
* @category errors
* @since 4.0.0
*/
var BadArgument = class extends (/*#__PURE__*/ TaggedError("BadArgument")) {
	/**
	* Formats the module, method, and optional description that rejected the argument.
	*
	* **When to use**
	*
	* Use to read the formatted error message for a rejected platform argument.
	*
	* @since 4.0.0
	*/
	get message() {
		return `${this.module}.${this.method}${this.description ? `: ${this.description}` : ""}`;
	}
};
/**
* Error data for a platform or system operation failure.
*
* **When to use**
*
* Use when you need normalized reason data for a platform or system operation
* failure, including the operation details.
*
* **Details**
*
* The error records a normalized `_tag`, the module and method that failed,
* and optional details such as the syscall, path or descriptor, description,
* and original cause. It is usually wrapped in `PlatformError`.
*
* @see {@link systemError} for creating the usual `PlatformError` wrapper from this reason data
* @see {@link BadArgument} for platform API failures caused by rejected caller input before an operation runs
* @see {@link SystemErrorTag} for the normalized tag values stored in `_tag`
*
* @stability unstable
* @category errors
* @since 4.0.0
*/
var SystemError = class extends Error$1 {
	/**
	* Formats the normalized system error tag with operation and path details.
	*
	* **When to use**
	*
	* Use to read the formatted error message for a normalized system failure.
	*
	* @since 4.0.0
	*/
	get message() {
		return `${this._tag}: ${this.module}.${this.method}${this.pathOrDescriptor !== void 0 ? ` (${this.pathOrDescriptor})` : ""}${this.description ? `: ${this.description}` : ""}`;
	}
};
/**
* Tagged error used by platform APIs to report either invalid arguments or
* system-level failures.
*
* **When to use**
*
* Use as the shared error type for platform APIs that expose invalid arguments
* and host or operating-system failures through a single `Effect` error
* channel.
*
* **Details**
*
* The `reason` field contains the underlying `BadArgument` or `SystemError`.
* When that reason has a cause, the cause is preserved on the wrapper.
*
* @see {@link BadArgument} for invalid inputs rejected before an operation runs
* @see {@link SystemError} for failures reported by the host platform or operating system
* @see {@link badArgument} for creating this wrapper from rejected caller input
* @see {@link systemError} for creating this wrapper from a host or operating-system failure
*
* @stability unstable
* @category errors
* @since 4.0.0
*/
var PlatformError = class extends (/*#__PURE__*/ TaggedError("PlatformError")) {
	constructor(reason) {
		if ("cause" in reason) super({
			reason,
			cause: reason.cause
		});
		else super({ reason });
	}
	/**
	* Marks this value as a platform error wrapper for runtime guards.
	*
	* **When to use**
	*
	* Use to identify `PlatformError` values through their runtime type marker.
	*
	* @since 4.0.0
	*/
	[TypeId$4] = TypeId$4;
	get message() {
		return this.reason.message;
	}
};
/**
* Creates a `PlatformError` whose reason is a `SystemError`.
*
* **When to use**
*
* Use to adapt an operating-system or platform failure into the normalized
* platform error model.
*
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var systemError = (options) => new PlatformError(new SystemError(options));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/stream.js
var TypeId$3 = "~effect/Stream";
var streamVariance = {
	_R: identity,
	_E: identity,
	_A: identity
};
var Stream = function(channel) {
	this.channel = channel;
};
Stream.prototype = {
	[TypeId$3]: streamVariance,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
/** @internal */
var fromChannel$1 = (channel) => new Stream(channel);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Sink.js
var TypeId$2 = "~effect/Sink";
var sinkVariance = {
	_A: identity,
	_In: identity,
	_L: identity,
	_E: identity,
	_R: identity
};
var SinkProto = {
	[TypeId$2]: sinkVariance,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
/**
* Creates a `Sink` from a low-level transform function.
*
* **Details**
*
* The transform receives the upstream pull of non-empty input arrays and the
* active scope, and returns an effect that completes with the sink's `End`
* value.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromTransform = (transform) => {
	const self = Object.create(SinkProto);
	self.transform = transform;
	return self;
};
/**
* Creates a sink that ignores upstream input and completes from an effect that
* already returns an `End`.
*
* **When to use**
*
* Use when you need to create a sink from an effect that returns both the sink
* result value and optional leftovers.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromEffectEnd = (effect) => fromTransform(() => effect);
/**
* A sink that always fails with the specified error.
*
* **Example** (Failing with an error)
*
* ```ts import.meta.vitest
* import { Effect, Exit, Sink, Stream } from "effect"
*
* // Create a sink that always fails
* const sink = Sink.fail("Sink failed")
*
* // Use it with a stream
* const stream = Stream.make(1, 2, 3)
* await Effect.runPromiseExit(Stream.run(stream, sink)) // => Exit.fail("Sink failed")
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fail$1 = (e) => fromEffectEnd(fail$3(e));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Stream.js
/**
* Creates a stream from a array-emitting `Channel`.
*
* **Example** (Creating a stream from an array-emitting channel)
*
* ```ts import.meta.vitest
* import { Channel, Effect, Stream } from "effect"
*
* const channel = Channel.succeed([1, 2, 3] as const)
* const stream = Stream.fromChannel(channel)
* await Effect.runPromise(Stream.runCollect(stream)) // => [1, 2, 3]
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fromChannel = fromChannel$1;
/**
* Terminates with the specified error.
*
* **Example** (Failing a stream)
*
* ```ts import.meta.vitest
* import { Effect, Exit, Stream } from "effect"
*
* await Effect.runPromise(Effect.exit(Stream.runCollect(Stream.fail("Uh oh!")))) // => Exit.fail("Uh oh!")
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fail = (error) => fromChannel(fail$2(error));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/FileSystem.js
var TypeId$1 = "~effect/FileSystem";
/**
* Service tag for platform file-system operations.
*
* **When to use**
*
* Use to access or provide operations for files, directories, permissions,
* streams, and sinks through the Effect context.
*
* **Details**
*
* This key is used to provide and access the FileSystem service in the Effect context.
*
* **Example** (Accessing and providing FileSystem)
*
* ```ts import.meta.vitest
* import { Effect, FileSystem } from "effect"
*
* const customFs = FileSystem.makeNoop({
*   exists: () => Effect.succeed(true),
*   readFileString: () => Effect.succeed("contents")
* })
*
* // Access the FileSystem service
* const program = Effect.gen(function*() {
*   const fs = yield* FileSystem.FileSystem
*
*   const exists = yield* fs.exists("./data.txt")
*   return exists ? yield* fs.readFileString("./data.txt") : undefined
* })
*
* const withCustomFs = Effect.provideService(
*   program,
*   FileSystem.FileSystem,
*   customFs
* )
* Effect.runSync(withCustomFs) // => "contents"
* ```
*
* @stability unstable
* @category services
* @since 4.0.0
*/
var FileSystem = /*#__PURE__*/ Service("effect/FileSystem");
var notFound = (method, path) => systemError({
	module: "FileSystem",
	method,
	_tag: "NotFound",
	description: "No such file or directory",
	pathOrDescriptor: path
});
/**
* Creates a stub `FileSystem` implementation for tests.
*
* **Details**
*
* By default, `exists` returns `false`, `remove` succeeds, many file operations
* fail with `PlatformError` `NotFound`, and temporary-directory/file operations
* die as not implemented. Pass method overrides to provide the behavior needed
* by a specific test without touching the real file system.
*
* **Example** (Creating a no-op FileSystem)
*
* ```ts import.meta.vitest
* import { Effect, FileSystem, PlatformError } from "effect"
*
* // Create a test filesystem that only allows reading specific files
* const testFs = FileSystem.makeNoop({
*   readFileString: (path) => {
*     if (path === "test-config.json") {
*       return Effect.succeed("{\"test\": true}")
*     }
*     return Effect.fail(
*       PlatformError.systemError({
*         _tag: "NotFound",
*         module: "FileSystem",
*         method: "readFileString",
*         description: "File not found",
*         pathOrDescriptor: path
*       })
*     )
*   },
*   exists: (path) => Effect.succeed(path === "test-config.json")
* })
*
* // Use in tests
* const program = Effect.gen(function*() {
*   const content = yield* testFs.readFileString("test-config.json")
*   return content
* })
*
* // Test with the no-op filesystem
* const testProgram = Effect.provideService(
*   program,
*   FileSystem.FileSystem,
*   testFs
* )
* Effect.runSync(testProgram) // => "{\"test\": true}"
* ```
*
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var makeNoop = (fileSystem) => FileSystem.of({
	[TypeId$1]: TypeId$1,
	access(path) {
		return fail$3(notFound("access", path));
	},
	chmod(path) {
		return fail$3(notFound("chmod", path));
	},
	chown(path) {
		return fail$3(notFound("chown", path));
	},
	copy(path) {
		return fail$3(notFound("copy", path));
	},
	copyFile(path) {
		return fail$3(notFound("copyFile", path));
	},
	glob(_, options) {
		return fail$3(notFound("glob", options?.root ?? "."));
	},
	exists() {
		return succeed(false);
	},
	link(path) {
		return fail$3(notFound("link", path));
	},
	lstat(path) {
		return fail$3(notFound("lstat", path));
	},
	makeDirectory() {
		return die("not implemented");
	},
	makeTempDirectory() {
		return die("not implemented");
	},
	makeTempDirectoryScoped() {
		return die("not implemented");
	},
	makeTempFile() {
		return die("not implemented");
	},
	makeTempFileScoped() {
		return die("not implemented");
	},
	open(path) {
		return fail$3(notFound("open", path));
	},
	readDirectory(path) {
		return fail$3(notFound("readDirectory", path));
	},
	readDirectoryEntries(path) {
		return fail$3(notFound("readDirectoryEntries", path));
	},
	readFile(path) {
		return fail$3(notFound("readFile", path));
	},
	readFileString(path) {
		return fail$3(notFound("readFileString", path));
	},
	readLink(path) {
		return fail$3(notFound("readLink", path));
	},
	realPath(path) {
		return fail$3(notFound("realPath", path));
	},
	remove() {
		return void_;
	},
	rename(oldPath) {
		return fail$3(notFound("rename", oldPath));
	},
	sink(path) {
		return fail$1(notFound("sink", path));
	},
	stat(path) {
		return fail$3(notFound("stat", path));
	},
	stream(path) {
		return fail(notFound("stream", path));
	},
	symlink(fromPath) {
		return fail$3(notFound("symlink", fromPath));
	},
	truncate(path) {
		return fail$3(notFound("truncate", path));
	},
	utimes(path) {
		return fail$3(notFound("utimes", path));
	},
	watch(path) {
		return fail(notFound("watch", path));
	},
	writeFile(path) {
		return fail$3(notFound("writeFile", path));
	},
	writeFileString(path) {
		return fail$3(notFound("writeFileString", path));
	},
	...fileSystem
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Path.js
/**
* Provides path operations through the Effect environment.
*
* The `Path` service works with file system paths without tying code to one
* concrete platform module. It exposes common operations such as joining,
* normalizing, parsing, formatting, resolving, and converting paths to or from
* file URLs. This module includes the service interface, parsed path type,
* service tag, runtime marker, and built-in POSIX path layer.
*
* @stability unstable
* @since 4.0.0
*/
/**
* Runtime type identifier used to mark implementations of the `Path` service.
*
* **Details**
*
* The marker is the exact string stored on `Path` service implementations.
* Most code should depend on the `Path` service instead of inspecting this
* value directly.
*
* @see {@link layer} for the built-in POSIX `Path` service layer
*
* @stability unstable
* @category type IDs
* @since 4.0.0
*/
var TypeId = "~effect/Path";
/**
* Service tag for accessing the current `Path` implementation.
*
* **When to use**
*
* Use when you need path operations supplied by an effect's environment.
*
* **Example** (Providing a custom Path service)
*
* ```ts import.meta.vitest
* import { Effect, Layer, Path } from "effect"
*
* // Create a custom path implementation
* const customPath = Path.make({
*   sep: "/",
*   basename: (path: string, suffix?: string) => {
*     const base = path.split("/").pop() || ""
*     return suffix && base.endsWith(suffix)
*       ? base.slice(0, -suffix.length)
*       : base
*   },
*   dirname: (path: string) => path.split("/").slice(0, -1).join("/") || "/",
*   extname: (path: string) => {
*     const match = path.match(/\.[^.]*$/)
*     return match ? match[0] : ""
*   },
*   format: (pathObject) => {
*     const dir = pathObject.dir || ""
*     const name = pathObject.name || ""
*     const ext = pathObject.ext || ""
*     return dir ? `${dir}/${name}${ext}` : `${name}${ext}`
*   },
*   fromFileUrl: (url: URL) => Effect.succeed(url.pathname),
*   isAbsolute: (path: string) => path.startsWith("/"),
*   join: (...paths: ReadonlyArray<string>) => paths.join("/"),
*   normalize: (path: string) => path.replace(/\/+/g, "/"),
*   parse: (path: string) => ({
*     root: path.startsWith("/") ? "/" : "",
*     dir: path.split("/").slice(0, -1).join("/") || "/",
*     base: path.split("/").pop() || "",
*     ext: path.match(/\.[^.]*$/)?.[0] || "",
*     name: path.split("/").pop()?.replace(/\.[^.]*$/, "") || ""
*   }),
*   relative: (from: string, to: string) => to.replace(from, ""),
*   resolve: (...pathSegments: ReadonlyArray<string>) => pathSegments.join("/"),
*   toFileUrl: (path: string) => Effect.succeed(new URL(`file://${path}`)),
*   toNamespacedPath: (path: string) => path
* })
*
* // Provide the path service
* const customPathLayer = Layer.succeed(Path.Path)(customPath)
*
* const program = Effect.gen(function*() {
*   const path = yield* Path.Path
*   return path.join("home", "user", "file.txt")
* })
*
* // Run with custom path implementation
* Effect.runSync(Effect.provide(program, customPathLayer)) // => "home/user/file.txt"
* ```
*
* @stability unstable
* @category services
* @since 4.0.0
*/
var Path = /*#__PURE__*/ Service("effect/Path");
/**
* Creates a `Path` service from platform path operations.
*
* **When to use**
*
* Use to build a `Path` implementation, such as a platform layer or a test
* double, without implementing the operations that can be derived from the
* others.
*
* **Details**
*
* Adds the `Path` type marker and derives `resolveWithin` from the provided
* `parse`, `resolve`, `relative`, `isAbsolute`, and `sep`, so containment
* follows the same platform rules as those operations.
*
* @see {@link layer} for the built-in POSIX `Path` service layer
*
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var make = (impl) => Path.of({
	...impl,
	[TypeId]: TypeId,
	resolveWithin(root, input) {
		if (impl.parse(input).root !== "") return none();
		const base = impl.resolve(root);
		const candidate = impl.resolve(base, input);
		const relative = impl.relative(base, candidate);
		return relative === ".." || relative.startsWith(`..${impl.sep}`) || impl.isAbsolute(relative) ? none() : some(candidate);
	}
});
/**
* The following functions are adapted from the Node.js source code:
* https://github.com/nodejs/node/blob/main/lib/internal/url.js
*
* The following license applies to these functions:
* - MIT
*/
function normalizeStringPosix(path, allowAboveRoot) {
	let res = "";
	let lastSegmentLength = 0;
	let lastSlash = -1;
	let dots = 0;
	let code;
	for (let i = 0; i <= path.length; ++i) {
		if (i < path.length) code = path.charCodeAt(i);
		else if (code === 47) break;
		else code = 47;
		if (code === 47) {
			if (lastSlash === i - 1 || dots === 1) {} else if (lastSlash !== i - 1 && dots === 2) {
				if (res.length < 2 || lastSegmentLength !== 2 || res.charCodeAt(res.length - 1) !== 46 || res.charCodeAt(res.length - 2) !== 46) {
					if (res.length > 2) {
						const lastSlashIndex = res.lastIndexOf("/");
						if (lastSlashIndex !== res.length - 1) {
							if (lastSlashIndex === -1) {
								res = "";
								lastSegmentLength = 0;
							} else {
								res = res.slice(0, lastSlashIndex);
								lastSegmentLength = res.length - 1 - res.lastIndexOf("/");
							}
							lastSlash = i;
							dots = 0;
							continue;
						}
					} else if (res.length === 2 || res.length === 1) {
						res = "";
						lastSegmentLength = 0;
						lastSlash = i;
						dots = 0;
						continue;
					}
				}
				if (allowAboveRoot) {
					if (res.length > 0) res += "/..";
					else res = "..";
					lastSegmentLength = 2;
				}
			} else {
				if (res.length > 0) res += "/" + path.slice(lastSlash + 1, i);
				else res = path.slice(lastSlash + 1, i);
				lastSegmentLength = i - lastSlash - 1;
			}
			lastSlash = i;
			dots = 0;
		} else if (code === 46 && dots !== -1) ++dots;
		else dots = -1;
	}
	return res;
}
function formatExt(ext) {
	if (!ext) return "";
	return ext.startsWith(".") ? ext : `.${ext}`;
}
function _format(sep, pathObject) {
	const dir = pathObject.dir || pathObject.root;
	const base = pathObject.base || (pathObject.name || "") + formatExt(pathObject.ext);
	if (!dir) return base;
	if (dir === pathObject.root) return dir + base;
	return dir + sep + base;
}
function fromFileUrl(url) {
	if (url.protocol !== "file:") return fail$3(new BadArgument({
		module: "Path",
		method: "fromFileUrl",
		description: "URL must be of scheme file"
	}));
	else if (url.hostname !== "") return fail$3(new BadArgument({
		module: "Path",
		method: "fromFileUrl",
		description: "Invalid file URL host"
	}));
	const pathname = url.pathname;
	for (let n = 0; n < pathname.length; n++) if (pathname[n] === "%") {
		const third = pathname.codePointAt(n + 2) | 32;
		if (pathname[n + 1] === "2" && third === 102) return fail$3(new BadArgument({
			module: "Path",
			method: "fromFileUrl",
			description: "must not include encoded / characters"
		}));
	}
	return try_({
		try: () => decodeURIComponent(pathname),
		catch: (cause) => new BadArgument({
			module: "Path",
			method: "fromFileUrl",
			cause
		})
	});
}
var resolve = function resolve() {
	let resolvedPath = "";
	let resolvedAbsolute = false;
	let cwd = void 0;
	for (let i = arguments.length - 1; i >= -1 && !resolvedAbsolute; i--) {
		let path;
		if (i >= 0) path = arguments[i];
		else {
			const process = globalThis.process;
			if (cwd === void 0 && "process" in globalThis && typeof process === "object" && process !== null && typeof process.cwd === "function") cwd = process.cwd();
			path = cwd;
		}
		if (path.length === 0) continue;
		resolvedPath = path + "/" + resolvedPath;
		resolvedAbsolute = path.charCodeAt(0) === 47;
	}
	resolvedPath = normalizeStringPosix(resolvedPath, !resolvedAbsolute);
	if (resolvedAbsolute) {
		if (resolvedPath.length > 0) return "/" + resolvedPath;
		else return "/";
	} else if (resolvedPath.length > 0) return resolvedPath;
	else return ".";
};
var CHAR_FORWARD_SLASH = 47;
function toFileUrl(filepath) {
	const outURL = new URL("file://");
	let resolved = resolve(filepath);
	if (filepath.charCodeAt(filepath.length - 1) === CHAR_FORWARD_SLASH && resolved[resolved.length - 1] !== "/") resolved += "/";
	outURL.pathname = encodePathChars(resolved);
	return succeed(outURL);
}
var percentRegExp = /%/g;
var backslashRegExp = /\\/g;
var newlineRegExp = /\n/g;
var carriageReturnRegExp = /\r/g;
var tabRegExp = /\t/g;
function encodePathChars(filepath) {
	if (filepath.includes("%")) filepath = filepath.replace(percentRegExp, "%25");
	if (filepath.includes("\\")) filepath = filepath.replace(backslashRegExp, "%5C");
	if (filepath.includes("\n")) filepath = filepath.replace(newlineRegExp, "%0A");
	if (filepath.includes("\r")) filepath = filepath.replace(carriageReturnRegExp, "%0D");
	if (filepath.includes("	")) filepath = filepath.replace(tabRegExp, "%09");
	return filepath;
}
var posixImpl = /*#__PURE__*/ make({
	resolve,
	normalize(path) {
		if (path.length === 0) return ".";
		const isAbsolute = path.charCodeAt(0) === 47;
		const trailingSeparator = path.charCodeAt(path.length - 1) === 47;
		path = normalizeStringPosix(path, !isAbsolute);
		if (path.length === 0 && !isAbsolute) path = ".";
		if (path.length > 0 && trailingSeparator) path += "/";
		if (isAbsolute) return "/" + path;
		return path;
	},
	isAbsolute(path) {
		return path.length > 0 && path.charCodeAt(0) === 47;
	},
	join() {
		if (arguments.length === 0) return ".";
		let joined;
		for (let i = 0; i < arguments.length; ++i) {
			const arg = arguments[i];
			if (arg.length > 0) {
				if (joined === void 0) joined = arg;
				else joined += "/" + arg;
			}
		}
		if (joined === void 0) return ".";
		return posixImpl.normalize(joined);
	},
	relative(from, to) {
		if (from === to) return "";
		from = posixImpl.resolve(from);
		to = posixImpl.resolve(to);
		if (from === to) return "";
		let fromStart = 1;
		for (; fromStart < from.length; ++fromStart) if (from.charCodeAt(fromStart) !== 47) break;
		const fromEnd = from.length;
		const fromLen = fromEnd - fromStart;
		let toStart = 1;
		for (; toStart < to.length; ++toStart) if (to.charCodeAt(toStart) !== 47) break;
		const toLen = to.length - toStart;
		const length = fromLen < toLen ? fromLen : toLen;
		let lastCommonSep = -1;
		let i = 0;
		for (; i <= length; ++i) {
			if (i === length) {
				if (toLen > length) {
					if (to.charCodeAt(toStart + i) === 47) return to.slice(toStart + i + 1);
					else if (i === 0) return to.slice(toStart + i);
				} else if (fromLen > length) {
					if (from.charCodeAt(fromStart + i) === 47) lastCommonSep = i;
					else if (i === 0) lastCommonSep = 0;
				}
				break;
			}
			const fromCode = from.charCodeAt(fromStart + i);
			if (fromCode !== to.charCodeAt(toStart + i)) break;
			else if (fromCode === 47) lastCommonSep = i;
		}
		let out = "";
		for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) if (i === fromEnd || from.charCodeAt(i) === 47) {
			if (out.length === 0) out += "..";
			else out += "/..";
		}
		if (out.length > 0) return out + to.slice(toStart + lastCommonSep);
		else {
			toStart += lastCommonSep;
			if (to.charCodeAt(toStart) === 47) ++toStart;
			return to.slice(toStart);
		}
	},
	dirname(path) {
		if (path.length === 0) return ".";
		let code = path.charCodeAt(0);
		const hasRoot = code === 47;
		let end = -1;
		let matchedSlash = true;
		for (let i = path.length - 1; i >= 1; --i) {
			code = path.charCodeAt(i);
			if (code === 47) {
				if (!matchedSlash) {
					end = i;
					break;
				}
			} else matchedSlash = false;
		}
		if (end === -1) return hasRoot ? "/" : ".";
		if (hasRoot && end === 1) return "//";
		return path.slice(0, end);
	},
	basename(path, ext) {
		let start = 0;
		let end = -1;
		let matchedSlash = true;
		let i;
		if (ext !== void 0 && ext.length > 0 && ext.length <= path.length) {
			if (ext.length === path.length && ext === path) return "";
			let extIdx = ext.length - 1;
			let firstNonSlashEnd = -1;
			for (i = path.length - 1; i >= 0; --i) {
				const code = path.charCodeAt(i);
				if (code === 47) {
					if (!matchedSlash) {
						start = i + 1;
						break;
					}
				} else {
					if (firstNonSlashEnd === -1) {
						matchedSlash = false;
						firstNonSlashEnd = i + 1;
					}
					if (extIdx >= 0) {
						if (code === ext.charCodeAt(extIdx)) {
							if (--extIdx === -1) end = i;
						} else {
							extIdx = -1;
							end = firstNonSlashEnd;
						}
					}
				}
			}
			if (start === end) end = firstNonSlashEnd;
			else if (end === -1) end = path.length;
			return path.slice(start, end);
		} else {
			for (i = path.length - 1; i >= 0; --i) if (path.charCodeAt(i) === 47) {
				if (!matchedSlash) {
					start = i + 1;
					break;
				}
			} else if (end === -1) {
				matchedSlash = false;
				end = i + 1;
			}
			if (end === -1) return "";
			return path.slice(start, end);
		}
	},
	extname(path) {
		let startDot = -1;
		let startPart = 0;
		let end = -1;
		let matchedSlash = true;
		let preDotState = 0;
		for (let i = path.length - 1; i >= 0; --i) {
			const code = path.charCodeAt(i);
			if (code === 47) {
				if (!matchedSlash) {
					startPart = i + 1;
					break;
				}
				continue;
			}
			if (end === -1) {
				matchedSlash = false;
				end = i + 1;
			}
			if (code === 46) {
				if (startDot === -1) startDot = i;
				else if (preDotState !== 1) preDotState = 1;
			} else if (startDot !== -1) preDotState = -1;
		}
		if (startDot === -1 || end === -1 || preDotState === 0 || preDotState === 1 && startDot === end - 1 && startDot === startPart + 1) return "";
		return path.slice(startDot, end);
	},
	format: function format(pathObject) {
		if (pathObject === null || typeof pathObject !== "object") throw new TypeError("The \"pathObject\" argument must be of type Object. Received type " + typeof pathObject);
		return _format("/", pathObject);
	},
	parse(path) {
		const ret = {
			root: "",
			dir: "",
			base: "",
			ext: "",
			name: ""
		};
		if (path.length === 0) return ret;
		let code = path.charCodeAt(0);
		const isAbsolute = code === 47;
		let start;
		if (isAbsolute) {
			ret.root = "/";
			start = 1;
		} else start = 0;
		let startDot = -1;
		let startPart = 0;
		let end = -1;
		let matchedSlash = true;
		let i = path.length - 1;
		let preDotState = 0;
		for (; i >= start; --i) {
			code = path.charCodeAt(i);
			if (code === 47) {
				if (!matchedSlash) {
					startPart = i + 1;
					break;
				}
				continue;
			}
			if (end === -1) {
				matchedSlash = false;
				end = i + 1;
			}
			if (code === 46) {
				if (startDot === -1) startDot = i;
				else if (preDotState !== 1) preDotState = 1;
			} else if (startDot !== -1) preDotState = -1;
		}
		if (startDot === -1 || end === -1 || preDotState === 0 || preDotState === 1 && startDot === end - 1 && startDot === startPart + 1) {
			if (end !== -1) {
				if (startPart === 0 && isAbsolute) ret.base = ret.name = path.slice(1, end);
				else ret.base = ret.name = path.slice(startPart, end);
			}
		} else {
			if (startPart === 0 && isAbsolute) {
				ret.name = path.slice(1, startDot);
				ret.base = path.slice(1, end);
			} else {
				ret.name = path.slice(startPart, startDot);
				ret.base = path.slice(startPart, end);
			}
			ret.ext = path.slice(startDot, end);
		}
		if (startPart > 0) ret.dir = path.slice(0, startPart - 1);
		else if (isAbsolute) ret.dir = "/";
		return ret;
	},
	sep: "/",
	fromFileUrl,
	toFileUrl,
	toNamespacedPath: identity
});
/**
* Layer that provides the built-in POSIX `Path` implementation.
*
* **When to use**
*
* Use when you need an effect that requires the `Path` service to run with the
* built-in POSIX path implementation.
*
* **Details**
*
* The layer provides a static service whose separator is `/` and whose
* operations use POSIX path semantics.
*
* @see {@link Path} for accessing the `Path` service from an effect
*
* @stability unstable
* @category layers
* @since 4.0.0
*/
var layer = /*#__PURE__*/ succeed$1(Path)(posixImpl);
// ../../packages/shared/src/node/effect-filesystem.ts
var toSystemError = (method, pathOrDescriptor, cause, tag = "Unknown") => {
	const code = cause?.code;
	return systemError({
		_tag: code === "ENOENT" ? "NotFound" : code === "EACCES" || code === "EPERM" ? "PermissionDenied" : code === "EEXIST" ? "AlreadyExists" : tag,
		module: "FileSystem",
		method,
		pathOrDescriptor,
		description: cause instanceof Error ? cause.message : String(cause),
		cause
	});
};
var makeFileInfo = (type, sizeBytes, mtimeMs = Date.now()) => ({
	type,
	mtime: some(new Date(mtimeMs)),
	atime: some(new Date(mtimeMs)),
	birthtime: some(new Date(mtimeMs)),
	dev: 0n,
	ino: none(),
	mode: type === "Directory" ? 493 : 420,
	nlink: some(1n),
	uid: none(),
	gid: none(),
	rdev: none(),
	size: bytes(sizeBytes),
	blksize: none(),
	blocks: none()
});
mergeAll(succeed$1(FileSystem, makeNoop({
	exists: (p) => promise(() => node_fs_promises.default.access(p).then(() => true).catch(() => false)),
	readFile: (p) => tryPromise({
		try: async () => new Uint8Array(await node_fs_promises.default.readFile(p)),
		catch: (cause) => toSystemError("readFile", p, cause)
	}),
	readFileString: (p, encoding) => tryPromise({
		try: () => node_fs_promises.default.readFile(p, { encoding: encoding ?? "utf8" }),
		catch: (cause) => toSystemError("readFileString", p, cause)
	}),
	writeFile: (p, data) => tryPromise({
		try: () => node_fs_promises.default.writeFile(p, data),
		catch: (cause) => toSystemError("writeFile", p, cause)
	}),
	writeFileString: (p, data) => tryPromise({
		try: () => node_fs_promises.default.writeFile(p, data, "utf8"),
		catch: (cause) => toSystemError("writeFileString", p, cause)
	}),
	makeDirectory: (p, options) => tryPromise({
		try: async () => {
			await node_fs_promises.default.mkdir(p, {
				recursive: options?.recursive ?? false,
				...options?.mode !== void 0 ? { mode: options.mode } : {}
			});
		},
		catch: (cause) => toSystemError("makeDirectory", p, cause)
	}),
	readDirectory: (p) => tryPromise({
		try: () => node_fs_promises.default.readdir(p),
		catch: (cause) => toSystemError("readDirectory", p, cause)
	}),
	remove: (p, options) => tryPromise({
		try: () => node_fs_promises.default.rm(p, {
			recursive: options?.recursive ?? false,
			force: options?.force ?? false
		}),
		catch: (cause) => toSystemError("remove", p, cause)
	}),
	rename: (oldPath, newPath) => tryPromise({
		try: () => node_fs_promises.default.rename(oldPath, newPath),
		catch: (cause) => toSystemError("rename", oldPath, cause)
	}),
	realPath: (p) => tryPromise({
		try: () => node_fs_promises.default.realpath(p),
		catch: (cause) => toSystemError("realPath", p, cause)
	}),
	stat: (p) => tryPromise({
		try: async () => {
			const st = await node_fs_promises.default.stat(p);
			return makeFileInfo(st.isDirectory() ? "Directory" : st.isSymbolicLink() ? "SymbolicLink" : "File", st.size, st.mtimeMs);
		},
		catch: (cause) => toSystemError("stat", p, cause)
	})
})), layer);
// ../../packages/shared/src/node/desktop-chat-history.ts
var toSyncFsError = (method, pathOrDescriptor, cause) => systemError({
	_tag: cause?.code === "ENOENT" ? "NotFound" : "Unknown",
	module: "FileSystem",
	method,
	pathOrDescriptor,
	description: cause instanceof Error ? cause.message : String(cause),
	cause
});
var syncStatOrNull = (p) => {
	try {
		return node_fs.default.statSync(p);
	} catch {
		return null;
	}
};
var syncReadBytes = (p) => node_fs.default.readFileSync(p);
mergeAll(succeed$1(FileSystem, makeNoop({
	exists: (p) => sync(() => syncStatOrNull(p) !== null),
	realPath: (p) => try_({
		try: () => node_fs.default.realpathSync(p),
		catch: (c) => toSyncFsError("realPath", p, c)
	}),
	stat: (p) => suspend(() => {
		const st = syncStatOrNull(p);
		if (!st) return fail$3(toSyncFsError("stat", p, /* @__PURE__ */ new Error(`ENOENT: ${p}`)));
		return succeed({
			type: st.isDirectory() ? "Directory" : st.isSymbolicLink() ? "SymbolicLink" : "File",
			mtime: some(new Date(st.mtimeMs)),
			atime: some(new Date(st.atimeMs)),
			birthtime: some(new Date(st.birthtimeMs)),
			dev: 0n,
			ino: none(),
			mode: st.mode,
			nlink: some(BigInt(st.nlink)),
			uid: none(),
			gid: none(),
			rdev: none(),
			size: bytes(st.size),
			blksize: none(),
			blocks: none()
		});
	}),
	readDirectory: (p) => try_({
		try: () => node_fs.default.readdirSync(p),
		catch: (c) => toSyncFsError("readDirectory", p, c)
	}),
	readFile: (p) => try_({
		try: () => new Uint8Array(syncReadBytes(p)),
		catch: (c) => toSyncFsError("readFile", p, c)
	}),
	readFileString: (p) => try_({
		try: () => syncReadBytes(p).toString("utf8"),
		catch: (c) => toSyncFsError("readFileString", p, c)
	})
})), layer);
/**
* Safe, opt-in, read-only local Desktop Chat History reader for OpenAgents
* Project Coordinators and threads (`oa-desktop chats`).
*
* Security invariants:
*   1. Never admits `~/.gemini` or `~/.openagents` as shell NIP-WS workspace roots.
*   2. Executes strictly in-process (never via `/bin/sh` or child processes).
*   3. Strictly validates chat IDs and verifies realpath containment inside the
*      expected read-only base directory (zero path traversal or symlink escape).
*   4. Deterministically scrubs common secrets/tokens/keys from every returned
*      text field before leaving the user's machine.
*   5. Enforces hard bounds on limits (`<= 30`) and response sizes (`<= 32_000` chars).
*/
var DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ ";
var DESKTOP_CHATS_CAPABILITY = "chats_read";
// ../../packages/shared/src/node/desktop-worktree.ts
/**
* Pure zero-dependency helpers for isolated per-thread Git worktrees on
* connected desktop hosts (`oa-desktop worktree`, WP-B).
*
* Security invariants:
*   1. Strict allowlist validation for `threadId`, `branch`, `baseRef`, and `repo`
*      (zero `..`, path separators, leading `-`, whitespace, or shell metacharacters).
*   2. Deterministic path layout strictly under `~/.openagents/worktrees/<threadId>/<repoDir>`.
*   3. Canonical `realpath` + `path.relative` containment verification ensuring
*      worktrees can never escape `worktreeRoot` or mutate the user's main checkout.
*   4. Structured `__oa_worktree__ <json>` wire encoding/parsing matching `__oa_chats__`.
*/
var DESKTOP_WORKTREE_COMMAND_PREFIX = "__oa_worktree__ ";
var DESKTOP_WORKTREE_CAPABILITY = "worktree_iso";
// src/standalone/oa-desktop/subcommands.ts
var hostHasChatsRead = (host) => Boolean(host && Array.isArray(host.capabilities) && host.capabilities.includes("chats_read"));
var selectChatsHost = (hosts, selectorRaw) => {
	const list = Array.isArray(hosts) ? hosts : [];
	const selector = String(selectorRaw ?? "").trim();
	if (!selector) {
		const preferred = list.find((h) => h.online && hostHasChatsRead(h) && Array.isArray(h.activeGrants) && h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate")));
		if (preferred) return {
			ok: true,
			host: preferred
		};
		const anyChatsOnline = list.find((h) => h.online && hostHasChatsRead(h));
		if (anyChatsOnline) return {
			ok: true,
			host: anyChatsOnline
		};
		const online = list.filter((h) => h.online);
		if (online.length === 0) return {
			ok: false,
			status: 503,
			code: "offline",
			error: "No online desktop hosts found."
		};
		return {
			ok: false,
			status: 403,
			code: "chats_read_disabled",
			error: `No online desktop host has chat history reading enabled (online: ${online.map((h) => h.label || h.hostname || String(h.id || "").slice(0, 12)).join(", ")}). Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) on that computer to opt in.`
		};
	}
	const picked = selectHost(list, selector);
	if (!picked.ok) return picked;
	const host = picked.host;
	if (!host.online) return {
		ok: false,
		status: 503,
		code: "offline",
		error: `Desktop host "${host.label || host.hostname || host.id}" is offline.`
	};
	if (!hostHasChatsRead(host)) return {
		ok: false,
		status: 403,
		code: "chats_read_disabled",
		error: `Desktop host "${host.label || host.hostname || host.id}" does not have chat history reading enabled. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in.`
	};
	return {
		ok: true,
		host
	};
};
var parseChatsArgs = (args) => {
	const action = args[0];
	if (action !== "list" && action !== "search" && action !== "read") return {
		ok: false,
		error: `Unknown chats action "${String(action ?? "")}". Expected: list, search, or read.`
	};
	let hostId = void 0;
	let source = void 0;
	let limit = void 0;
	let tail = void 0;
	let maxChars = void 0;
	let asJson = false;
	let timeoutMs = void 0;
	const positional = [];
	for (let i = 1; i < args.length; i++) {
		const tok = args[i];
		if (tok === void 0) continue;
		if (tok === "--json") {
			asJson = true;
			continue;
		}
		if (tok === "--http-only") continue;
		if (tok === "--host" && i + 1 < args.length) {
			hostId = args[++i];
			continue;
		}
		if (tok === "--source" && i + 1 < args.length) {
			source = args[++i];
			continue;
		}
		if (tok === "--limit" && i + 1 < args.length) {
			limit = Number(args[++i]);
			continue;
		}
		if (tok === "--tail" && i + 1 < args.length) {
			tail = Number(args[++i]);
			continue;
		}
		if ((tok === "--max-chars" || tok === "--maxChars") && i + 1 < args.length) {
			maxChars = Number(args[++i]);
			continue;
		}
		if (tok === "--timeout" && i + 1 < args.length) {
			timeoutMs = Number(args[++i]);
			continue;
		}
		positional.push(tok);
	}
	if (action === "list") {
		if (source && source !== "all" && source !== "antigravity" && source !== "openagents") return {
			ok: false,
			error: `Invalid --source "${source}". Expected: all, antigravity, or openagents.`
		};
		return {
			ok: true,
			hostId,
			asJson,
			timeoutMs,
			request: {
				action: "list",
				...source ? { source } : {},
				...typeof limit === "number" && Number.isFinite(limit) ? { limit } : {}
			}
		};
	}
	if (action === "search") {
		const query = positional.join(" ").trim();
		if (!query) return {
			ok: false,
			error: "oa-desktop chats search requires a <query> argument."
		};
		if (source && source !== "all" && source !== "antigravity" && source !== "openagents") return {
			ok: false,
			error: `Invalid --source "${source}". Expected: all, antigravity, or openagents.`
		};
		return {
			ok: true,
			hostId,
			asJson,
			timeoutMs,
			request: {
				action: "search",
				query,
				...source ? { source } : {},
				...typeof limit === "number" && Number.isFinite(limit) ? { limit } : {}
			}
		};
	}
	const chatId = positional[0] ? String(positional[0]).trim() : "";
	if (!chatId) return {
		ok: false,
		error: "oa-desktop chats read requires a <chatId> argument."
	};
	if (source && source !== "antigravity" && source !== "openagents") return {
		ok: false,
		error: `Invalid --source "${source}" for read. Expected: antigravity or openagents.`
	};
	return {
		ok: true,
		hostId,
		asJson,
		timeoutMs,
		request: {
			action: "read",
			chatId,
			...source ? { source } : {},
			...typeof tail === "number" && Number.isFinite(tail) ? { tail } : {},
			...typeof maxChars === "number" && Number.isFinite(maxChars) ? { maxChars } : {}
		}
	};
};
var runChatsCommand = async (transport, parsedArgs, deps = {}) => {
	const fetchImpl = deps.fetchImpl ?? fetch;
	const hostsRes = await listHostsAnyTransport(transport, deps);
	if (!hostsRes.ok) return hostsRes;
	const picked = selectChatsHost(Array.isArray(hostsRes.body["hosts"]) ? hostsRes.body["hosts"] : [], parsedArgs.hostId);
	if (!picked.ok) return {
		ok: false,
		status: picked.status,
		body: {
			code: picked.code,
			error: picked.error
		}
	};
	const command = `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify(parsedArgs.request)}`;
	const payload = {
		hostId: picked.host.id,
		command,
		...typeof parsedArgs.timeoutMs === "number" && Number.isFinite(parsedArgs.timeoutMs) ? { timeoutMs: parsedArgs.timeoutMs } : {}
	};
	const execRes = transport.mode === "convex" ? await execConvex(transport, payload, deps) : await requestJson(transport, "POST", transport.execPath, transport.accountId ? {
		...payload,
		accountId: transport.accountId
	} : payload, fetchImpl);
	if (!execRes.ok) return execRes;
	const parsed = parseJsonSafe(String(execRes.body["stdout"] ?? "").trim());
	if (!parsed.ok || !isRecord(parsed.value)) return {
		ok: false,
		status: 502,
		body: {
			error: "Desktop host returned non-JSON chat history output.",
			stdout: String(execRes.body["stdout"] ?? ""),
			stderr: String(execRes.body["stderr"] ?? "")
		}
	};
	const data = parsed.value;
	return {
		ok: Boolean(data["ok"]),
		status: data["ok"] ? 200 : 400,
		host: {
			id: picked.host.id,
			label: picked.host.label || picked.host.hostname || picked.host.id
		},
		body: data
	};
};
var formatIsoShort = (ms) => {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "unknown";
	try {
		return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + "Z";
	} catch {
		return "unknown";
	}
};
var formatChatsOutput = (data, hostLabel) => {
	const rec = isRecord(data) ? data : {};
	const lines = [];
	if (rec["action"] === "list") {
		const chats = Array.isArray(rec["chats"]) ? rec["chats"] : [];
		if (chats.length === 0) return `No local desktop chats found on ${hostLabel} (source=${String(rec["source"] ?? "")}).\n`;
		lines.push(`Local chats on ${hostLabel} (source=${String(rec["source"] ?? "")}, count=${chats.length}):`);
		for (const c of chats) {
			if (!isRecord(c)) continue;
			const art = c["artifactCount"] ? ` artifacts=${String(c["artifactCount"])}` : "";
			lines.push(`  [${String(c["source"] ?? "")}] ${String(c["chatId"] ?? "")}  (${formatIsoShort(c["updatedAtMs"])}, msgs=${String(c["messageCount"] ?? 0)}${art})`);
			lines.push(`    title:   ${String(c["title"] ?? "")}`);
			if (c["preview"]) lines.push(`    preview: ${String(c["preview"])}`);
		}
		return `${lines.join("\n")}\n`;
	}
	if (rec["action"] === "search") {
		const hits = Array.isArray(rec["hits"]) ? rec["hits"] : [];
		if (hits.length === 0) return `No matching local chats on ${hostLabel} for "${String(rec["query"] ?? "")}" (source=${String(rec["source"] ?? "")}).\n`;
		lines.push(`Matches on ${hostLabel} for "${String(rec["query"] ?? "")}" (source=${String(rec["source"] ?? "")}, count=${hits.length}):`);
		for (const h of hits) {
			if (!isRecord(h)) continue;
			lines.push(`  [${String(h["source"] ?? "")}] ${String(h["chatId"] ?? "")}  (${formatIsoShort(h["updatedAtMs"])}, matches=${String(h["matchCount"] ?? 0)})`);
			lines.push(`    title:   ${String(h["title"] ?? "")}`);
			if (h["matchSnippet"]) lines.push(`    snippet: ${String(h["matchSnippet"])}`);
		}
		return `${lines.join("\n")}\n`;
	}
	if (rec["action"] === "read" && isRecord(rec["chat"])) {
		const chat = rec["chat"];
		lines.push(`[${String(chat["source"] ?? "")}] ${String(chat["chatId"] ?? "")} — ${String(chat["title"] ?? "")}`);
		lines.push(`host=${hostLabel}  updated=${formatIsoShort(chat["updatedAtMs"])}  messages=${String(chat["returnedMessages"] ?? 0)}/${String(chat["totalMessages"] ?? 0)}${chat["truncated"] ? " (truncated)" : ""}`);
		if (chat["sessionName"]) lines.push(`session=${String(chat["sessionName"])}`);
		if (chat["cwd"]) lines.push(`cwd=${String(chat["cwd"])}`);
		const artifacts = Array.isArray(chat["artifacts"]) ? chat["artifacts"] : [];
		if (artifacts.length > 0) {
			lines.push("artifacts:");
			for (const a of artifacts) {
				if (!isRecord(a)) continue;
				lines.push(`  - ${String(a["filename"] ?? "")}: ${String(a["title"] ?? "")}`);
				if (a["excerpt"]) lines.push(`    ${String(a["excerpt"])}`);
			}
		}
		lines.push("");
		const messages = Array.isArray(chat["messages"]) ? chat["messages"] : [];
		for (const m of messages) {
			if (!isRecord(m)) continue;
			const ts = m["timestampMs"] ? ` (${formatIsoShort(m["timestampMs"])})` : "";
			lines.push(`[${String(m["role"] ?? "")}${ts}]`);
			lines.push(String(m["text"] ?? ""));
			lines.push("");
		}
		return `${lines.join("\n")}`;
	}
	return `${JSON.stringify(data, null, 2)}\n`;
};
var hostHasWorktreeIso = (host) => Boolean(host && Array.isArray(host.capabilities) && host.capabilities.includes("worktree_iso"));
var selectWorktreeHost = (hosts, selectorRaw) => {
	const list = Array.isArray(hosts) ? hosts : [];
	const selector = String(selectorRaw ?? "").trim();
	if (!selector) {
		const preferred = list.find((h) => h.online && hostHasWorktreeIso(h) && Array.isArray(h.activeGrants) && h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate")));
		if (preferred) return {
			ok: true,
			host: preferred
		};
		const anyOnlineCapable = list.find((h) => h.online && hostHasWorktreeIso(h));
		if (anyOnlineCapable) return {
			ok: true,
			host: anyOnlineCapable
		};
		const online = list.filter((h) => h.online);
		if (online.length === 0) return {
			ok: false,
			status: 503,
			code: "offline",
			error: "No online desktop hosts found."
		};
		return {
			ok: false,
			status: 403,
			code: "worktree_iso_unavailable",
			error: `No online desktop host advertises isolated worktree support (${DESKTOP_WORKTREE_CAPABILITY}) (online: ${online.map((h) => h.label || h.hostname || String(h.id || "").slice(0, 12)).join(", ")}). Update and restart desktop-host-bridge.mjs on that host.`
		};
	}
	const picked = selectHost(list, selector);
	if (!picked.ok) return picked;
	const host = picked.host;
	if (!host.online) return {
		ok: false,
		status: 503,
		code: "offline",
		error: `Desktop host "${host.label || host.hostname || host.id}" is offline.`
	};
	if (!hostHasWorktreeIso(host)) return {
		ok: false,
		status: 403,
		code: "worktree_iso_unavailable",
		error: `Desktop host "${host.label || host.hostname || host.id}" does not advertise isolated worktree support (${DESKTOP_WORKTREE_CAPABILITY}). Update and restart desktop-host-bridge.mjs on that host.`
	};
	return {
		ok: true,
		host
	};
};
var parseWorktreeArgs = (args) => {
	const action = args[0];
	if (action !== "ensure" && action !== "list" && action !== "status" && action !== "remove") return {
		ok: false,
		error: `Unknown worktree action "${String(action ?? "")}". Expected: ensure, list, status, or remove.`
	};
	let hostId = void 0;
	let repo = void 0;
	let branch = void 0;
	let threadId = void 0;
	let baseRef = void 0;
	let timeoutMs = void 0;
	let asJson = false;
	const positional = [];
	for (let i = 1; i < args.length; i++) {
		const tok = args[i];
		if (tok === void 0) continue;
		if (tok === "--json") {
			asJson = true;
			continue;
		}
		if (tok === "--http-only") continue;
		if (tok === "--host" && i + 1 < args.length) {
			hostId = args[++i];
			continue;
		}
		if (tok === "--repo" && i + 1 < args.length) {
			repo = args[++i];
			continue;
		}
		if (tok === "--branch" && i + 1 < args.length) {
			branch = args[++i];
			continue;
		}
		if ((tok === "--thread" || tok === "--thread-id") && i + 1 < args.length) {
			threadId = args[++i];
			continue;
		}
		if ((tok === "--base-ref" || tok === "--baseRef" || tok === "--base") && i + 1 < args.length) {
			baseRef = args[++i];
			continue;
		}
		if (tok === "--timeout" && i + 1 < args.length) {
			timeoutMs = Number(args[++i]);
			continue;
		}
		if (tok.startsWith("--")) return {
			ok: false,
			error: `Unknown or incomplete flag "${tok}" for oa-desktop worktree ${action}.`
		};
		positional.push(tok);
	}
	if (action === "ensure") {
		const cleanRepo = String(repo ?? "").trim();
		const cleanBranch = String(branch ?? "").trim();
		const cleanThread = String(threadId ?? "").trim();
		const cleanBaseRef = baseRef ? String(baseRef).trim() : void 0;
		if (!cleanRepo) return {
			ok: false,
			error: "oa-desktop worktree ensure requires --repo <owner/repo>."
		};
		if (!cleanBranch) return {
			ok: false,
			error: "oa-desktop worktree ensure requires --branch <branch>."
		};
		if (!cleanThread) return {
			ok: false,
			error: "oa-desktop worktree ensure requires --thread <id>."
		};
		return {
			ok: true,
			hostId,
			asJson,
			timeoutMs,
			request: {
				action: "ensure",
				repo: cleanRepo,
				branch: cleanBranch,
				threadId: cleanThread,
				...cleanBaseRef ? { baseRef: cleanBaseRef } : {}
			}
		};
	}
	if (action === "list") {
		const cleanThread = String(threadId || positional[0] || "").trim() || void 0;
		return {
			ok: true,
			hostId,
			asJson,
			timeoutMs,
			request: {
				action: "list",
				...cleanThread ? { threadId: cleanThread } : {}
			}
		};
	}
	const cleanThread = String(threadId || positional[0] || "").trim();
	if (!cleanThread) return {
		ok: false,
		error: `oa-desktop worktree ${action} requires --thread <id>.`
	};
	const cleanRepo = repo ? String(repo).trim() : void 0;
	return {
		ok: true,
		hostId,
		asJson,
		timeoutMs,
		request: {
			action,
			threadId: cleanThread,
			...cleanRepo ? { repo: cleanRepo } : {}
		}
	};
};
var runWorktreeCommand = async (transport, parsedArgs, deps = {}) => {
	const fetchImpl = deps.fetchImpl ?? fetch;
	const hostsRes = await listHostsAnyTransport(transport, deps);
	if (!hostsRes.ok) return hostsRes;
	const picked = selectWorktreeHost(Array.isArray(hostsRes.body["hosts"]) ? hostsRes.body["hosts"] : [], parsedArgs.hostId);
	if (!picked.ok) return {
		ok: false,
		status: picked.status,
		body: {
			code: picked.code,
			error: picked.error
		}
	};
	const command = `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify(parsedArgs.request)}`;
	const payload = {
		hostId: picked.host.id,
		command,
		...typeof parsedArgs.timeoutMs === "number" && Number.isFinite(parsedArgs.timeoutMs) ? { timeoutMs: parsedArgs.timeoutMs } : {}
	};
	const execRes = transport.mode === "convex" ? await execConvex(transport, payload, deps) : await requestJson(transport, "POST", transport.execPath, transport.accountId ? {
		...payload,
		accountId: transport.accountId
	} : payload, fetchImpl);
	if (!execRes.ok) return execRes;
	const parsed = parseJsonSafe(String(execRes.body["stdout"] ?? "").trim());
	if (!parsed.ok || !isRecord(parsed.value)) return {
		ok: false,
		status: 502,
		body: {
			error: "Desktop host returned non-JSON worktree output.",
			stdout: String(execRes.body["stdout"] ?? ""),
			stderr: String(execRes.body["stderr"] ?? "")
		}
	};
	const data = parsed.value;
	return {
		ok: Boolean(data["ok"]),
		status: data["ok"] ? 200 : 400,
		host: {
			id: picked.host.id,
			label: picked.host.label || picked.host.hostname || picked.host.id
		},
		body: data
	};
};
var formatWorktreeOutput = (data, hostLabel) => {
	const rec = isRecord(data) ? data : {};
	const lines = [];
	if (rec["action"] === "ensure") {
		const mode = rec["created"] ? "created" : rec["reused"] ? "reused" : "ready";
		lines.push(`Worktree ${mode} on ${hostLabel}:`);
		lines.push(`  path:     ${String(rec["worktreePath"] ?? "")}`);
		lines.push(`  repo:     ${String(rec["repo"] ?? "")} (base: ${String(rec["baseRepo"] ?? "")})`);
		lines.push(`  branch:   ${String(rec["branch"] ?? "")} (head: ${String(rec["head"] ?? "").slice(0, 12)})`);
		lines.push(`  thread:   ${String(rec["threadId"] ?? "")}`);
		if (rec["coaxBinLinked"]) lines.push("  coax/bin: linked from base checkout");
		lines.push(`  next:     oa-desktop exec --host ${hostLabel} --cwd ${String(rec["worktreePath"] ?? "")} -- <command>`);
		return `${lines.join("\n")}\n`;
	}
	if (rec["action"] === "list") {
		const worktrees = Array.isArray(rec["worktrees"]) ? rec["worktrees"] : [];
		if (worktrees.length === 0) return `No active managed worktrees on ${hostLabel}.\n`;
		lines.push(`Managed worktrees on ${hostLabel} (count=${worktrees.length}):`);
		for (const wt of worktrees) {
			if (!isRecord(wt)) continue;
			const dirty = wt["dirty"] ? " [dirty]" : "";
			lines.push(`  ${String(wt["threadId"] ?? "")}/${String(wt["repoDir"] ?? "")}  branch=${String(wt["branch"] ?? "")}  head=${String(wt["head"] ?? "").slice(0, 12)}${dirty}`);
			lines.push(`    path: ${String(wt["worktreePath"] ?? "")}`);
		}
		return `${lines.join("\n")}\n`;
	}
	if (rec["action"] === "status") {
		const state = rec["dirty"] ? "dirty" : "clean";
		lines.push(`Worktree status on ${hostLabel} (${state}):`);
		lines.push(`  thread: ${String(rec["threadId"] ?? "")}`);
		lines.push(`  repo:   ${String(rec["repo"] ?? "")}`);
		lines.push(`  branch: ${String(rec["branch"] ?? "")}`);
		lines.push(`  head:   ${String(rec["head"] ?? "")}`);
		lines.push(`  path:   ${String(rec["worktreePath"] ?? "")}`);
		if (rec["status"]) {
			lines.push("  changes:");
			for (const s of String(rec["status"]).split("\n")) lines.push(`    ${s}`);
		}
		return `${lines.join("\n")}\n`;
	}
	if (rec["action"] === "remove") {
		const removed = Array.isArray(rec["removed"]) ? rec["removed"] : [];
		lines.push(`Removed ${removed.length} worktree(s) for thread ${String(rec["threadId"] ?? "")} on ${hostLabel}:`);
		for (const item of removed) {
			if (!isRecord(item)) continue;
			lines.push(`  - ${String(item["worktreePath"] ?? "")}`);
		}
		if (rec["removedThreadDir"]) lines.push("  cleaned empty thread directory");
		return `${lines.join("\n")}\n`;
	}
	return `${JSON.stringify(data, null, 2)}\n`;
};
// src/standalone/oa-desktop.ts
/**
* OpenAgents Cloud-to-Desktop & Desktop-to-Desktop CLI helper (`oa-desktop`).
*
* Works seamlessly across:
*   1. Direct Sandbox Env (`OA_SANDBOX_BASE_URL` + `OA_SANDBOX_SESSION_SECRET`)
*   2. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set)
*   3. Direct Reactive Convex (`CONVEX_URL` / `OA_CONVEX_URL` + `CONVEX_DEPLOY_KEY` or `OA_SYNC_TOKEN`)
*   4. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`)
*/
var usageText = () => "Usage:\n" + doctorCliUsageText() + pairCliUsageText() + "  oa-desktop hosts [--json] [--http-only]\n  oa-desktop exec [--host LABEL_OR_ID] [--grant ID] [--epoch N] [--cwd PATH] [--timeout MS] [--json] [--http-only] -- <command>\n  oa-desktop chats list [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]\n  oa-desktop chats search <query> [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]\n  oa-desktop chats read <chatId> [--host LABEL_OR_ID] [--source antigravity|openagents] [--tail N] [--max-chars N] [--json] [--http-only]\n  oa-desktop worktree ensure --repo OWNER/REPO --branch BRANCH --thread ID [--base-ref REF] [--host LABEL_OR_ID] [--json] [--http-only]\n  oa-desktop worktree list [--thread ID] [--host LABEL_OR_ID] [--json] [--http-only]\n  oa-desktop worktree status --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]\n  oa-desktop worktree remove --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]\n" + agentQCliUsageText();
var bodyErrorText = (body) => typeof body["error"] === "string" && body["error"].length > 0 ? body["error"] : JSON.stringify(body);
var runCli = async (argv) => {
	const sub = argv[0];
	if (!sub || sub === "-h" || sub === "--help") {
		process.stderr.write(usageText());
		return 0;
	}
	if (sub === "doctor") return await runDoctorSubcommand(argv.slice(1));
	if (sub === "pair") return await runPairSubcommand(argv.slice(1));
	if (sub === "agent-q") return await runAgentQSubcommand(argv.slice(1));
	const transport = readTransport({ httpOnly: argv.includes("--http-only") });
	if (sub === "hosts") {
		const asJson = argv.includes("--json");
		let res;
		if (transport.mode === "convex") {
			res = await listHostsConvex(transport);
			if (!res.ok && transport.httpFallback) res = await requestJson(transport.httpFallback, "GET", transport.httpFallback.hostsPath);
		} else res = await requestJson(transport, "GET", transport.hostsPath);
		const { ok, status, body } = res;
		if (!ok) {
			process.stderr.write(`oa-desktop hosts failed (${status}): ${bodyErrorText(body)}\n`);
			return 1;
		}
		if (asJson) {
			process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
			return 0;
		}
		const hosts = Array.isArray(body["hosts"]) ? body["hosts"] : [];
		if (hosts.length === 0) {
			process.stdout.write("No connected desktop hosts found for this account.\n");
			return 0;
		}
		for (const h of hosts) {
			if (!isRecord(h)) continue;
			const state = h["online"] ? "ONLINE" : "offline";
			const roots = Array.isArray(h["workspaceRoots"]) ? h["workspaceRoots"].map(String).join(", ") : "";
			const grants = Array.isArray(h["activeGrants"]) ? h["activeGrants"].filter(isRecord) : [];
			const grantSummary = grants.length > 0 ? grants.map((g) => {
				const rights = Array.isArray(g["rights"]) ? g["rights"].map(String).join(",") : "";
				return `${String(g["id"] ?? "")} [${rights}]`;
			}).join("; ") : "no active grant";
			process.stdout.write(`${state}  host=${String(h["id"] ?? "")}  label="${String(h["label"] || h["hostname"] || "")}"  platform=${String(h["platform"] ?? "")}/${String(h["arch"] ?? "")}  epoch=${String(h["epoch"] ?? 0)}\n  workspaces: ${roots}\n  grants:     ${grantSummary}\n`);
		}
		return 0;
	}
	if (sub === "exec") {
		let hostId = void 0;
		let grantId = void 0;
		let epoch = void 0;
		let cwd = void 0;
		let timeoutMs = void 0;
		let asJson = false;
		const cmdParts = [];
		let afterDashDash = false;
		for (let i = 1; i < argv.length; i++) {
			const tok = argv[i];
			if (tok === void 0) continue;
			if (afterDashDash) {
				cmdParts.push(tok);
				continue;
			}
			if (tok === "--") {
				afterDashDash = true;
				continue;
			}
			if (tok === "--json") {
				asJson = true;
				continue;
			}
			if (tok === "--http-only") continue;
			if (tok === "--host" && i + 1 < argv.length) {
				hostId = argv[++i];
				continue;
			}
			if (tok === "--grant" && i + 1 < argv.length) {
				grantId = argv[++i];
				continue;
			}
			if (tok === "--epoch" && i + 1 < argv.length) {
				epoch = Number(argv[++i]);
				continue;
			}
			if (tok === "--cwd" && i + 1 < argv.length) {
				cwd = argv[++i];
				continue;
			}
			if (tok === "--timeout" && i + 1 < argv.length) {
				timeoutMs = Number(argv[++i]);
				continue;
			}
			cmdParts.push(tok);
		}
		const command = cmdParts.join(" ").trim();
		if (!command) {
			process.stderr.write("oa-desktop exec requires a command.\n");
			process.stderr.write(usageText());
			return 2;
		}
		const payload = {
			command,
			...hostId ? { hostId } : {},
			...grantId ? { grantId } : {},
			...typeof epoch === "number" && Number.isFinite(epoch) ? { epoch } : {},
			...cwd ? { cwd } : {},
			...typeof timeoutMs === "number" && Number.isFinite(timeoutMs) ? { timeoutMs } : {}
		};
		const { ok, status, body } = transport.mode === "convex" ? await execConvex(transport, payload) : await requestJson(transport, "POST", transport.execPath, transport.accountId ? {
			...payload,
			accountId: transport.accountId
		} : payload);
		const exitCodeNum = typeof body["exitCode"] === "number" ? body["exitCode"] : void 0;
		if (asJson) {
			process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
			return ok && exitCodeNum === 0 ? 0 : exitCodeNum ?? 1;
		}
		if (!ok) {
			const code = typeof body["code"] === "string" && body["code"] ? ` [${body["code"]}]` : "";
			process.stderr.write(`oa-desktop exec refused (${status})${code}: ${bodyErrorText(body)}\n`);
			return 1;
		}
		if (typeof body["stdout"] === "string" && body["stdout"]) process.stdout.write(body["stdout"]);
		if (typeof body["stderr"] === "string" && body["stderr"]) process.stderr.write(body["stderr"]);
		if (body["truncated"]) process.stderr.write("\n[oa-desktop: output truncated at 256 KiB]\n");
		return exitCodeNum ?? (body["status"] === "completed" ? 0 : 1);
	}
	if (sub === "chats") {
		const parsed = parseChatsArgs(argv.slice(1));
		if (!parsed.ok) {
			process.stderr.write(`oa-desktop chats error: ${parsed.error}\n`);
			process.stderr.write(usageText());
			return 2;
		}
		const res = await runChatsCommand(transport, parsed);
		if (parsed.asJson) {
			process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (!res.ok) {
			const code = typeof res.body["code"] === "string" && res.body["code"] ? ` [${res.body["code"]}]` : "";
			process.stderr.write(`oa-desktop chats failed (${res.status})${code}: ${bodyErrorText(res.body)}\n`);
			return 1;
		}
		process.stdout.write(formatChatsOutput(res.body, res.host?.label || "desktop"));
		return 0;
	}
	if (sub === "worktree") {
		const parsed = parseWorktreeArgs(argv.slice(1));
		if (!parsed.ok) {
			process.stderr.write(`oa-desktop worktree error: ${parsed.error}\n`);
			process.stderr.write(usageText());
			return 2;
		}
		const res = await runWorktreeCommand(transport, parsed);
		if (parsed.asJson) {
			process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`);
			return res.ok ? 0 : 1;
		}
		if (!res.ok) {
			const code = typeof res.body["code"] === "string" && res.body["code"] ? ` [${res.body["code"]}]` : "";
			process.stderr.write(`oa-desktop worktree failed (${res.status})${code}: ${bodyErrorText(res.body)}\n`);
			return 1;
		}
		process.stdout.write(formatWorktreeOutput(res.body, res.host?.label || "desktop"));
		return 0;
	}
	process.stderr.write(`Unknown subcommand: ${sub}\n`);
	process.stderr.write(usageText());
	return 2;
};
exports.DESKTOP_CHATS_CAPABILITY = DESKTOP_CHATS_CAPABILITY;
exports.DESKTOP_CHATS_COMMAND_PREFIX = DESKTOP_CHATS_COMMAND_PREFIX;
exports.DESKTOP_WORKTREE_CAPABILITY = DESKTOP_WORKTREE_CAPABILITY;
exports.DESKTOP_WORKTREE_COMMAND_PREFIX = DESKTOP_WORKTREE_COMMAND_PREFIX;
exports.buildActingAsIdentity = buildActingAsIdentity;
exports.buildConvexAuthHeader = buildConvexAuthHeader;
exports.collectDesktopDoctorReport = collectDesktopDoctorReport;
exports.convexHttpCall = convexHttpCall;
exports.execConvex = execConvex;
exports.formatChatsOutput = formatChatsOutput;
exports.formatWorktreeOutput = formatWorktreeOutput;
exports.hostHasWorktreeIso = hostHasWorktreeIso;
exports.listHostsConvex = listHostsConvex;
exports.mapConvexSummariesToCliHosts = mapConvexSummariesToCliHosts;
exports.parseChatsArgs = parseChatsArgs;
exports.parsePairArgs = parsePairArgs;
exports.parseWorktreeArgs = parseWorktreeArgs;
exports.readTransport = readTransport;
exports.resolveLocalDesktopControlEndpoint = resolveLocalDesktopControlEndpoint;
exports.runAgentQSubcommand = runAgentQSubcommand;
exports.runChatsCommand = runChatsCommand;
exports.runCli = runCli;
exports.runDoctorSubcommand = runDoctorSubcommand;
exports.runPairSubcommand = runPairSubcommand;
exports.runWorktreeCommand = runWorktreeCommand;
exports.selectChatsHost = selectChatsHost;
exports.selectHost = selectHost;
exports.selectWorktreeHost = selectWorktreeHost;
exports.watchExecReactive = watchExecReactive;
exports.writePairedBridgeEnvFile = writePairedBridgeEnvFile;
if (typeof require === "function" && typeof module === "object" && require.main === module) {
  exports.runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`oa-desktop error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
