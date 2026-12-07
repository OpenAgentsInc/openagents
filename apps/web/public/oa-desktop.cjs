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
// ../../packages/shared/src/node/desktop-chat-history.ts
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
