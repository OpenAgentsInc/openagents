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
var TERMINAL_EXEC_STATUSES = new Set([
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
				finish(() => reject(new Error(`Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`)));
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
			mode: "local",
			modeDetails: {
				track: "local",
				egressPolicy: "local_with_byo",
				localReady: false,
				cloudReady: false,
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
	const extraStatus = isRecord(statusBody?.["extra"]) ? statusBody["extra"] : null;
	const rawMode = strOrNull(statusBody?.["mode"] ?? extraStatus?.["mode"]);
	const rawTrack = strOrNull(statusBody?.["runtimeTrack"] ?? statusBody?.["track"] ?? extraStatus?.["runtimeTrack"]);
	const isCloud = rawMode === "cloud" || rawTrack === "pro" || rawMode === null && rawTrack === null && extraStatus?.["localOnlyMode"] === false;
	const mode = isCloud ? "cloud" : "local";
	const track = isCloud ? "pro" : "local";
	const rawEgress = strOrNull(statusBody?.["egressPolicy"] ?? extraStatus?.["egressPolicy"]);
	const egressPolicy = rawEgress === "strict_local" ? "strict_local" : rawEgress === "pro_cloud" && track === "pro" ? "pro_cloud" : track === "pro" ? "pro_cloud" : "local_with_byo";
	return {
		ok: statusRes.ok,
		desktopRunning: statusRes.ok,
		platform: `${node_os.default.platform()}/${node_os.default.arch()}`,
		mode,
		modeDetails: {
			track,
			egressPolicy,
			localReady: statusRes.ok,
			cloudReady: statusRes.ok && mode === "cloud",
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
	writeOut(`DESKTOP   running=${report.desktopRunning}  mode=${report.mode}  platform=${report.platform}  control=${report.control.baseUrl ?? "none"}\nAGENT-Q   model=${report.agentQ.selectedModel ?? "n/a"}  cwd=${report.agentQ.activeCwd ?? "n/a"}  sidecar=${String(report.agentQ.sidecarReady ?? "n/a")}\nROUTING   brain=${report.routing.inferenceTarget ?? "n/a"}  tools=${report.routing.executionTarget ?? "n/a"}  tailnet_hosts=${report.routing.tailnetHostsCount}\nDELEGATES agy=${report.delegates.antigravity.available}${report.delegates.antigravity.version ? `(${report.delegates.antigravity.version})` : ""}  claude=${report.delegates.claude.available}${report.delegates.claude.version ? `(${report.delegates.claude.version})` : ""}\n`);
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
var pipeArguments = (self, args) => {
	let ret = self;
	for (let i = 0; i < args.length; i++) ret = args[i](ret);
	return ret;
};
var Prototype$1 = { pipe() {
	return pipeArguments(this, arguments);
} };
var Class$1 = function() {
	function PipeableBase() {}
	PipeableBase.prototype = Prototype$1;
	return PipeableBase;
}();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Function.js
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
var identity = (a) => a;
var constant = (value) => () => value;
var constVoid = constant(void 0);
function memoize(f) {
	const cache = new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		return result;
	};
}
function memoizeIdempotent(f) {
	const cache = new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		if (result !== a) cache.set(result, result);
		return result;
	};
}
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
var byReferenceInstances = new WeakSet();
var objectKind = (u) => Array.isArray(u) ? 5 : ArrayBuffer.isView(u) ? u instanceof DataView ? 7 : 6 : Object.getPrototypeOf(u) === Object.prototype ? 0 : u instanceof Date ? 1 : u instanceof RegExp ? 2 : u instanceof Map ? 3 : u instanceof Set ? 4 : u instanceof ArrayBuffer ? 8 : typeof SharedArrayBuffer !== "undefined" && u instanceof SharedArrayBuffer ? 9 : 0;
var toBytes = (u, kind) => {
	try {
		return kind === 7 ? new Uint8Array(u.buffer, u.byteOffset, u.byteLength) : new Uint8Array(u);
	} catch {
		return;
	}
};
var backEdges = 0;
var addBackEdge = () => {
	backEdges++;
};
var hashCache = new WeakMap();
var mix = (h) => {
	h ^= h >>> 16;
	h = Math.imul(h, 2246822507);
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909);
	return h ^ h >>> 16;
};
var combine$1 = (self, b) => mix(Math.imul(self, 2654435761) + Math.imul(b, 2246822507));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/predicate.js
var hasProperty$1 = (self, property) => (typeof self === "object" && self !== null || typeof self === "function") && property in self;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Hash.js
var symbol$1 = "~effect/Hash";
var hash = (self) => {
	switch (typeof self) {
		case "number": return number$1(self);
		case "bigint": return string$1(self.toString(10));
		case "string": return string$1(self);
		case "function":
		case "object": {
			if (self === null) break;
			const kind = objectKind(self);
			if (kind === 1) {
				if (Number.isNaN(self.getTime())) return string$1("Invalid Date");
				return string$1(self.toISOString());
			} else if (kind === 2) return string$1(self.toString());
			else {
				if (byReferenceInstances.has(self)) return random(self);
				const cached = hashCache.get(self);
				if (cached !== void 0) return cached;
				if (visitedObjects.has(self)) {
					addBackEdge();
					return string$1("[Circular]");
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
	return optimize(mix(string$1(String(self))));
};
var random = (self) => {
	let h = randomHashCache.get(self);
	if (h === void 0) randomHashCache.set(self, h = optimize(Math.random() * 4294967296 | 0));
	return h;
};
var combine = dual(2, combine$1);
var optimize = (n) => n & 3221225471 | n >>> 1 & 1073741824;
var isHash = (u) => hasProperty$1(u, "~effect/Hash") && typeof u["~effect/Hash"] === "function";
var float64 = new DataView(new ArrayBuffer(8));
var number$1 = (n) => {
	const h = n | 0;
	if (h === n) return optimize(h);
	float64.setFloat64(0, n !== n ? NaN : n);
	return optimize(combine$1(float64.getInt32(0), float64.getInt32(4)));
};
var string$1 = (str) => {
	let h = 5381, i = str.length;
	while (i) h = h * 33 ^ str.charCodeAt(--i);
	return optimize(h);
};
var structureKeys = (o, keys) => hashUnordered(12289, keys, (key) => combine$1(hash(key), hash(o[key])));
var structure = (o) => structureKeys(o, getAllObjectKeys(o));
var hashUnordered = (seed, iter, f) => {
	let h = seed;
	for (const element of iter) h ^= f(element);
	return optimize(h);
};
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
var mapSeed = string$1("Map");
var setSeed = string$1("Set");
var hashMapEntry = ([k, v]) => combine$1(hash(k), hash(v));
var hashSetElement = (element) => combine$1(setSeed, hash(element));
var randomHashCache = new WeakMap();
var visitedObjects = new WeakSet();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Equal.js
var symbol = "~effect/Equal";
function equals$1() {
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
		if (!known) results.set(self, known = new WeakMap());
		known.set(that, result);
	}
	return result;
}
var pathLeft = [];
var pathRight = [];
var seen = new Map();
var results = new WeakMap();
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
	const groups = new Map();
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
var isEqual = (u) => hasProperty$1(u, "~effect/Equal") && typeof u["~effect/Equal"] === "function";
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/record.js
function ownEnumerableKeys(self) {
	const keys = Object.keys(self);
	for (const key of Object.getOwnPropertySymbols(self)) if (Object.prototype.propertyIsEnumerable.call(self, key)) keys.push(key);
	return keys;
}
function assignProperty(self, key, value) {
	if (key === "__proto__") Object.defineProperty(self, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else self[key] = value;
}
function assignProperties(self, source) {
	if (!Object.hasOwn(source, "__proto__")) {
		Object.assign(self, source);
		return;
	}
	for (const key of ownEnumerableKeys(source)) assignProperty(self, key, source[key]);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Predicate.js
function isString$1(input) {
	return typeof input === "string";
}
function isNumber(input) {
	return typeof input === "number";
}
function isSymbol(input) {
	return typeof input === "symbol";
}
function isPropertyKey(u) {
	return isString$1(u) || isNumber(u) || isSymbol(u);
}
function isFunction(input) {
	return typeof input === "function";
}
function isNotNullish(input) {
	return input != null;
}
function isUnknown(_) {
	return true;
}
function isObjectKeyword(input) {
	return typeof input === "object" && input !== null || isFunction(input);
}
var hasProperty = dual(2, hasProperty$1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Redactable.js
var symbolRedactable = Symbol.for("~effect/Redactable");
var isRedactable = (u) => hasProperty(u, symbolRedactable);
function redact$2(u) {
	if (isRedactable(u)) return getRedacted(u);
	return u;
}
function getRedacted(redactable) {
	return redactable[symbolRedactable](globalThis["~effect/Fiber/currentFiber"]?.context ?? emptyContext$1);
}
var currentFiberTypeId = "~effect/Fiber/currentFiber";
var emptyMap = new Map();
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
function format$1(input, options) {
	const space = options?.space ?? 0;
	const ancestors = new WeakSet();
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
function formatPropertyKey(name) {
	return typeof name === "string" ? JSON.stringify(name) : String(name);
}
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
var NodeInspectSymbol = Symbol.for("nodejs.util.inspect.custom");
var toJson = (input) => {
	try {
		input = redact$2(input);
		if (hasProperty(input, "toJSON") && isFunction(input["toJSON"]) && input["toJSON"].length === 0) return input.toJSON();
		else if (Array.isArray(input)) return input.map(toJson);
		return input;
	} catch {
		return "[toJSON threw]";
	}
};
var BaseProto = {
	toJSON() {
		return toJson(this);
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	toString() {
		return format$1(this.toJSON());
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/stackTraceLimit.js
var isStackTraceLimitWritable = () => {
	const desc = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit");
	if (desc === void 0) return Object.isExtensible(Error);
	return Object.hasOwn(desc, "writable") ? desc.writable === true : desc.set !== void 0;
};
var canWriteStackTraceLimit = isStackTraceLimitWritable();
var getStackTraceLimit = () => Error.stackTraceLimit;
var setStackTraceLimit = (value) => {
	if (canWriteStackTraceLimit) Error.stackTraceLimit = value;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Utils.js
var SingleShotGen = class {
	constructor(self) {
		this.value = self;
		this.done = false;
	}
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
	const error = standard[InternalTypeId](() => new Error());
	setStackTraceLimit(limit);
	return error.stack?.includes(InternalTypeId) === true ? standard[InternalTypeId] : forced[InternalTypeId];
};
var internalCall = pickInternalCall();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/core.js
var EffectTypeId = `~effect/Effect`;
var ExitTypeId = `~effect/Exit`;
var effectVariance = {
	_A: identity,
	_E: identity,
	_R: identity
};
var identifier = `${EffectTypeId}/identifier`;
var args = `${EffectTypeId}/args`;
var evaluate = `${EffectTypeId}/evaluate`;
var contA = `${EffectTypeId}/successCont`;
var contE = `${EffectTypeId}/failureCont`;
var contAll = `${EffectTypeId}/ensureCont`;
var Yield = Symbol.for("effect/Effect/Yield");
var PipeInspectableProto = {
	pipe() {
		return pipeArguments(this, arguments);
	},
	toJSON() {
		return { ...this };
	},
	toString() {
		return format$1(this.toJSON(), {
			ignoreToString: true,
			space: 2
		});
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
};
var EffectProto = {
	[EffectTypeId]: effectVariance,
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var isExit = (u) => hasProperty$1(u, ExitTypeId);
var CauseTypeId = "~effect/Cause";
var CauseReasonTypeId = "~effect/Cause/Reason";
var isCause = (self) => hasProperty$1(self, CauseTypeId);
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
		return `Cause(${format$1(this.reasons)})`;
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	[symbol](that) {
		return isCause(that) && this.reasons.length === that.reasons.length && this.reasons.every((e, i) => equals$1(e, that.reasons[i]));
	}
	[symbol$1]() {
		return array(this.reasons);
	}
};
var annotationsMap = new WeakMap();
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
var constEmptyAnnotations = new Map();
var Fail = class extends ReasonBase {
	constructor(error, annotations = constEmptyAnnotations) {
		super("Fail", annotations, error);
		this.error = error;
	}
	toString() {
		return `Fail(${format$1(this.error)})`;
	}
	toJSON() {
		return {
			_tag: "Fail",
			error: this.error
		};
	}
	[symbol](that) {
		return isFailReason$1(that) && equals$1(this.error, that.error) && equals$1(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const error = hash(this.error);
		return combine$1(combine$1(hash(this.annotations), error), string$1(this._tag));
	}
};
var causeFromReasons = (reasons) => new CauseImpl(reasons);
var dedupeReasons = (self, that) => {
	const buckets = new Map();
	const out = [];
	for (const reason of self.concat(that)) {
		const hash$2 = hash(reason);
		const bucket = buckets.get(hash$2);
		if (bucket === void 0) buckets.set(hash$2, [reason]);
		else if (bucket.some((previous) => equals$1(previous, reason))) continue;
		else bucket.push(reason);
		out.push(reason);
	}
	return out;
};
var causeCombine = dual(2, (self, that) => {
	if (self.reasons.length === 0) return that;
	else if (that.reasons.length === 0) return self;
	const reasons = dedupeReasons(self.reasons, that.reasons);
	return reasons.length === self.reasons.length && reasons.every((reason, i) => reason === self.reasons[i]) ? self : new CauseImpl(reasons);
});
var causeAddInterrupts = (self, interrupts) => {
	const reasons = self.reasons.slice();
	for (const reason of interrupts.reasons) if (isInterruptReason(reason) && !reasons.some((r) => isInterruptReason(r) && r.fiberId === reason.fiberId && r.annotations === reason.annotations)) reasons.push(reason);
	return reasons.length === self.reasons.length ? self : new CauseImpl(reasons);
};
var causeFail = (error) => new CauseImpl([new Fail(error)]);
var Die = class extends ReasonBase {
	constructor(defect, annotations = constEmptyAnnotations) {
		super("Die", annotations, defect);
		this.defect = defect;
	}
	toString() {
		return `Die(${format$1(this.defect)})`;
	}
	toJSON() {
		return {
			_tag: "Die",
			defect: this.defect
		};
	}
	[symbol](that) {
		return isDieReason(that) && equals$1(this.defect, that.defect) && equals$1(this.annotations, that.annotations);
	}
	[symbol$1]() {
		const defect = hash(this.defect);
		return combine$1(combine$1(hash(this.annotations), defect), string$1(this._tag));
	}
};
var causeDie = (defect) => new CauseImpl([new Die(defect)]);
var causeAnnotateMap = (self, annotations, options) => {
	if (annotations.size === 0) return self;
	return new CauseImpl(self.reasons.map((f) => annotateReasonMap(f, annotations, options)));
};
var isFailReason$1 = (self) => self._tag === "Fail";
var isDieReason = (self) => self._tag === "Die";
var isInterruptReason = (self) => self._tag === "Interrupt";
function defaultEvaluate(_fiber) {
	return exitDie(`Effect.evaluate: Not implemented`);
}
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
var makeExit = (options) => {
	const opHash = string$1(options.op);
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
			return `${options.op}(${format$1(this[args])})`;
		},
		toJSON() {
			return {
				_id: "Exit",
				_tag: options.op,
				[options.prop]: this[args]
			};
		},
		[symbol](that) {
			return isExit(that) && that._tag === this._tag && equals$1(this["~effect/Effect/args"], that["~effect/Effect/args"]);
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
var exitSucceed = makeExit({
	op: "Success",
	prop: "value",
	[evaluate](fiber) {
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](this[args], fiber, this) : fiber.yieldWith(this);
	}
});
var StackTraceKey = "effect/Cause/StackTrace";
var InterruptorStackTrace = { key: "effect/Cause/InterruptorStackTrace" };
var needsStackFrame = (cause) => {
	for (let i = 0; i < cause.reasons.length; i++) if (!cause.reasons[i].annotations.has("effect/Cause/StackTrace")) return true;
	return false;
};
var exitFailCause = makeExit({
	op: "Failure",
	prop: "cause",
	[evaluate](fiber) {
		let cause = this[args];
		let annotated = false;
		if (fiber.cache.stackFrame && needsStackFrame(cause)) {
			cause = causeAnnotateMap(cause, new Map([[StackTraceKey, fiber.cache.stackFrame]]));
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
var exitFail = (e) => exitFailCause(causeFail(e));
var exitDie = (defect) => exitFailCause(causeDie(defect));
var withFiber = makePrimitive({
	op: "WithFiber",
	[evaluate](fiber) {
		return this[args](fiber);
	}
});
var YieldableError = function() {
	class YieldableError extends globalThis.Error {}
	const proto = makePrimitiveProto({
		op: "YieldableError",
		[evaluate]() {
			return exitFail(this);
		}
	});
	delete proto.toString;
	Object.assign(YieldableError.prototype, proto);
	return YieldableError;
}();
var Error$2 = function() {
	const plainArgsSymbol = Symbol.for("effect/Data/Error/plainArgs");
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
var TaggedError$1 = (tag) => {
	class Base extends Error$2 {
		_tag = tag;
	}
	Base.prototype.name = tag;
	return Base;
};
var DoneTypeId = "~effect/Cause/Done";
var isDone = (u) => hasProperty$1(u, DoneTypeId);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effectable.js
var Prototype = (options) => makePrimitiveProto({
	op: options.label,
	[evaluate]: options.evaluate
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/fiberCachedKeys.js
var SchedulerKey = "effect/Scheduler";
var MaxOpsBeforeYieldKey = "effect/Scheduler/MaxOpsBeforeYield";
var PreventSchedulerYieldKey = "effect/Scheduler/PreventSchedulerYield";
var TracerKey = "effect/Tracer";
var ParentSpanKey = "effect/Tracer/ParentSpan";
var TracerEnabledKey = "effect/References/TracerEnabled";
var CurrentStackFrameKey = "effect/References/CurrentStackFrame";
var CurrentLogLevelKey = "effect/References/CurrentLogLevel";
var MinimumLogLevelKey = "effect/References/MinimumLogLevel";
var FiberRuntimeMetricsKey = "effect/Metric/FiberRuntimeMetrics";
var SupervisorKey = "effect/Supervisor";
var fiberCachedKeys = new Set([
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
var TypeId$22 = "~effect/Option";
var CommonProto$1 = {
	[TypeId$22]: { _A: (_) => _ },
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SomeProto = Object.defineProperty(Object.assign(Object.create(CommonProto$1), {
	_tag: "Some",
	_op: "Some",
	[symbol](that) {
		return isOption(that) && isSome$1(that) && equals$1(this.value, that.value);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.value));
	},
	toString() {
		return `some(${format$1(this.value)})`;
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
var NoneHash = hash("None");
var NoneProto = Object.assign(Object.create(CommonProto$1), {
	_tag: "None",
	_op: "None",
	valueOrUndefined: void 0,
	[symbol](that) {
		return isOption(that) && isNone$1(that);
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
var isOption = (input) => hasProperty(input, TypeId$22);
var isNone$1 = (fa) => fa._tag === "None";
var isSome$1 = (fa) => fa._tag === "Some";
var none$1 = Object.create(NoneProto);
var SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
var some$1 = (value) => new SomeImpl(value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/result.js
var TypeId$21 = "~effect/Result";
var CommonProto = {
	[TypeId$21]: {
		_A: (_) => _,
		_E: (_) => _
	},
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SuccessProto = Object.assign(Object.create(CommonProto), {
	_tag: "Success",
	_op: "Success",
	[symbol](that) {
		return isResult(that) && isSuccess$2(that) && equals$1(this.success, that.success);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.success));
	},
	toString() {
		return `success(${format$1(this.success)})`;
	},
	toJSON() {
		return {
			_id: "Result",
			_tag: this._tag,
			success: toJson(this.success)
		};
	}
});
var FailureProto = Object.assign(Object.create(CommonProto), {
	_tag: "Failure",
	_op: "Failure",
	[symbol](that) {
		return isResult(that) && isFailure$1(that) && equals$1(this.failure, that.failure);
	},
	[symbol$1]() {
		return combine(hash(this._tag))(hash(this.failure));
	},
	toString() {
		return `failure(${format$1(this.failure)})`;
	},
	toJSON() {
		return {
			_id: "Result",
			_tag: this._tag,
			failure: toJson(this.failure)
		};
	}
});
var isResult = (input) => hasProperty(input, TypeId$21);
var isFailure$1 = (result) => result._tag === "Failure";
var isSuccess$2 = (result) => result._tag === "Success";
var FailureImpl = function(failure) {
	this.failure = failure;
};
FailureImpl.prototype = FailureProto;
var SuccessImpl = function(success) {
	this.success = success;
};
SuccessImpl.prototype = SuccessProto;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Order.js
function make$13(compare) {
	return (self, that) => self === that ? 0 : compare(self, that);
}
var String$5 = make$13((self, that) => self < that ? -1 : 1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Option.js
var none = () => none$1;
var some = some$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Context.js
var ServiceTypeId = "~effect/Context/Service";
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
var ServiceProto = Object.assign({ [ServiceTypeId]: ServiceTypeId }, Prototype({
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
		return make$12(this, self);
	},
	use(f) {
		return withFiber((fiber) => f(get(fiber.context, this)));
	},
	useSync(f) {
		return withFiber((fiber) => exitSucceed(f(get(fiber.context, this))));
	}
});
var ReferenceTypeId = "~effect/Context/Reference";
var TypeId$20 = "~effect/Context";
var FlattenAfterBaseHits = 8;
var makeFlat = (cacheRoot, base, maxDepth) => {
	const self = Object.create(Proto$5);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.depth = 0;
	self.maxDepth = maxDepth;
	return self;
};
var makeOverlay = (cacheRoot, base, overlay, depth, maxDepth) => {
	const self = Object.create(OverlayProto);
	self.cacheRoot = cacheRoot ?? {};
	self.base = base;
	self.overlay = overlay;
	self.depth = depth;
	self._flat = void 0;
	self.baseHits = 0;
	self.maxDepth = maxDepth;
	return self;
};
var applyOverlays = (map, overlay) => {
	if (!overlay) return;
	applyOverlays(map, overlay.parent);
	map.set(overlay.key, overlay.value);
};
var replaceOverlay = (overlay, key, value) => {
	let target = overlay;
	while (target !== void 0 && target.key !== key) target = target.parent;
	if (target === void 0) return void 0;
	const replaced = {
		key,
		value,
		parent: target.parent
	};
	let head;
	let tail;
	for (let node = overlay; node !== target; node = node.parent) {
		const copy = {
			key: node.key,
			value: node.value,
			parent: replaced
		};
		if (tail === void 0) head = copy;
		else tail.parent = copy;
		tail = copy;
	}
	return head ?? replaced;
};
var flatten = (self) => {
	if (self._flat) return self._flat;
	if (!self.overlay) return self._flat = self.base;
	const map = new Map(self.base);
	applyOverlays(map, self.overlay);
	return self._flat = map;
};
var copyMap = (self) => {
	const map = new Map(self._flat ?? self.base);
	if (!self._flat) applyOverlays(map, self.overlay);
	return map;
};
var notFound$1 = Symbol();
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
var makeUnsafe$2 = (mapUnsafe, options) => {
	const maxDepth = options?.maxDepth;
	return makeFlat(void 0, mapUnsafe, Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8);
};
var Proto$5 = {
	get mapUnsafe() {
		return this.base;
	},
	...PipeInspectableProto,
	[TypeId$20]: { _Services: identity },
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
		for (const [key, value] of self) if (!other.has(key) || !equals$1(value, other.get(key))) return false;
		return true;
	},
	[symbol$1]() {
		return number$1(this.mapUnsafe.size);
	}
};
var OverlayProto = Object.create(Proto$5, { mapUnsafe: {
	get() {
		return flatten(this);
	},
	enumerable: true,
	configurable: true
} });
var hasSameCache = (self, that) => self.cacheRoot === that.cacheRoot;
var isContext = (u) => hasProperty$1(u, TypeId$20);
var isReference = (u) => !!u[ReferenceTypeId];
var empty$2 = () => emptyContext;
var emptyContext = makeUnsafe$2(new Map());
var make$12 = (key, service) => makeUnsafe$2(new Map([[key.key, service]]));
var addUnsafe = (self, key, service) => {
	const impl = self;
	const cacheRoot = fiberCachedKeys.has(key) ? void 0 : impl.cacheRoot;
	const overlay = replaceOverlay(impl.overlay, key, service);
	if (overlay !== void 0) return makeOverlay(cacheRoot, impl.base, overlay, impl.depth, impl.maxDepth);
	if (impl.depth >= impl.maxDepth) {
		const map = copyMap(impl);
		map.set(key, service);
		return makeFlat(cacheRoot, map, impl.maxDepth);
	}
	return makeOverlay(cacheRoot, impl.base, {
		key,
		value: service,
		parent: impl.overlay
	}, impl.depth + 1, impl.maxDepth);
};
var getOrUndefinedUnsafe = (self, key) => {
	const value = lookup(self, key);
	return value === notFound$1 ? void 0 : value;
};
var get = dual(2, (self, service) => {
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
var getReferenceUnsafe = (self, ref) => {
	const value = lookup(self, ref.key);
	return value === notFound$1 ? getDefaultValue(ref) : value;
};
var ServiceNotFoundErrorTypeId = "~effect/Context/ServiceNotFoundError";
var serviceNotFoundError = (service) => {
	const error = Object.assign(new Error(`Service not found${service.key ? `: ${service.key}` : ""}`), { key: service.key });
	Object.defineProperty(error, ServiceNotFoundErrorTypeId, { value: ServiceNotFoundErrorTypeId });
	if (error.stack) {
		const lines = error.stack.split("\n");
		lines.splice(1, 3);
		error.stack = lines.join("\n");
	}
	return error;
};
var mergeAll$1 = (...ctxs) => {
	const map = new Map();
	for (let i = 0; i < ctxs.length; i++) ctxs[i].mapUnsafe.forEach((value, key) => {
		map.set(key, value);
	});
	return makeUnsafe$2(map);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/array.js
var isArrayNonEmpty$1 = (self) => self.length > 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Array.js
var Array$1 = globalThis.Array;
var fromIterable$1 = (collection) => Array$1.isArray(collection) ? collection : Array$1.from(collection);
Array$1.isArray;
var isArrayNonEmpty = isArrayNonEmpty$1;
var isReadonlyArrayNonEmpty = isArrayNonEmpty$1;
var empty$1 = () => [];
var map$2 = dual(2, (self, f) => self.map(f));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Duration.js
var TypeId$19 = "~effect/Duration";
var bigint0$2 = BigInt(0);
var bigint1$2 = BigInt(1);
var bigint2 = BigInt(2);
var bigint10$1 = BigInt(10);
var bigint1e3 = BigInt(1e3);
var bigint1e6 = BigInt(1e6);
var bigint1e9 = BigInt(1e9);
var bigintNanosPerMinute = BigInt(6e10);
var bigintNanosPerHour = BigInt(36e11);
var bigintNanosPerDay = BigInt(864e11);
var bigintNanosPerWeek = BigInt(6048e11);
var roundTiesAwayFromZero = (input) => BigInt(Math.sign(input) * Math.round(Math.abs(input)));
var roundMillisToNanos = (millis) => Number.isInteger(millis) ? BigInt(millis) * bigint1e6 : roundTiesAwayFromZero(millis * 1e6);
var fromNanosNumber = (nanos) => make$11(Number.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
var parseNanos = (input, scale) => {
	const decimalIndex = input.indexOf(".");
	if (decimalIndex === -1) return BigInt(input) * scale;
	const isNegative = input[0] === "-";
	const fractional = input.slice(decimalIndex + 1);
	const fractionalScale = bigint10$1 ** BigInt(fractional.length);
	const scaled = (BigInt(input.slice(isNegative ? 1 : 0, decimalIndex)) * fractionalScale + BigInt(fractional)) * scale;
	return divideTiesAwayFromZero(isNegative ? -scaled : scaled, fractionalScale);
};
var divideTiesAwayFromZero = (numerator, denominator) => {
	const absolute = numerator < bigint0$2 ? -numerator : numerator;
	const rounded = absolute / denominator + (absolute % denominator * bigint2 >= denominator ? bigint1$2 : bigint0$2);
	return numerator < bigint0$2 ? -rounded : rounded;
};
var fromMillisString = (input, scale) => {
	const millis = Number(input) * scale;
	if (!Number.isFinite(millis)) return make$11(millis);
	const nanos = parseNanos(input, BigInt(scale) * bigint1e6);
	return make$11(Number.isInteger(millis) && BigInt(millis) * bigint1e6 === nanos ? millis : nanos);
};
var DURATION_REGEXP = /^(-?\d+(?:\.\d+)?)\s+(nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?)$/;
var fromInputUnsafe$1 = (input) => {
	switch (typeof input) {
		case "number": return millis(input);
		case "bigint": return nanos(input);
		case "string": {
			if (input === "Infinity") return infinity;
			if (input === "-Infinity") return negativeInfinity;
			const match = DURATION_REGEXP.exec(input);
			if (!match) break;
			const [_, valueStr, unit] = match;
			if (unit === "nano" || unit === "nanos") return nanos(parseNanos(valueStr, bigint1$2));
			if (unit === "micro" || unit === "micros") return nanos(parseNanos(valueStr, bigint1e3));
			switch (unit) {
				case "milli":
				case "millis": return fromMillisString(valueStr, 1);
				case "second":
				case "seconds": return fromMillisString(valueStr, 1e3);
				case "minute":
				case "minutes": return fromMillisString(valueStr, 6e4);
				case "hour":
				case "hours": return fromMillisString(valueStr, 36e5);
				case "day":
				case "days": return fromMillisString(valueStr, 864e5);
				case "week":
				case "weeks": return fromMillisString(valueStr, 6048e5);
			}
			break;
		}
		case "object": {
			if (input === null) break;
			if (TypeId$19 in input) return input;
			if (Array.isArray(input)) {
				if (input.length !== 2 || !input.every(isNumber)) return invalid$2(input);
				if (Number.isNaN(input[0]) || Number.isNaN(input[1])) return zero$1;
				if (input[0] === -Infinity || input[1] === -Infinity) return negativeInfinity;
				if (input[0] === Infinity || input[1] === Infinity) return infinity;
				const nanos = input[0] * 1e9 + input[1];
				return Number.isFinite(nanos) && Number.isInteger(input[0]) && Number.isInteger(input[1]) ? make$11(BigInt(input[0]) * bigint1e9 + BigInt(input[1])) : fromNanosNumber(nanos);
			}
			const obj = input;
			let millis = 0;
			if (obj.weeks) millis += obj.weeks * 6048e5;
			if (obj.days) millis += obj.days * 864e5;
			if (obj.hours) millis += obj.hours * 36e5;
			if (obj.minutes) millis += obj.minutes * 6e4;
			if (obj.seconds) millis += obj.seconds * 1e3;
			if (obj.milliseconds) millis += obj.milliseconds;
			if (!obj.microseconds && !obj.nanoseconds) {
				if (!Number.isFinite(millis)) return make$11(millis);
				const exact = sumObjectNanos(obj);
				return exact === void 0 || BigInt(millis) * bigint1e6 === exact ? make$11(millis) : make$11(exact);
			}
			const nanos = millis * 1e6 + (obj.microseconds ?? 0) * 1e3 + (obj.nanoseconds ?? 0);
			const exact = Number.isFinite(nanos) ? sumObjectNanos(obj) : void 0;
			return exact === void 0 ? fromNanosNumber(nanos) : make$11(exact);
		}
	}
	return invalid$2(input);
};
var isIntegerOrUnset = (n) => !n || Number.isInteger(n);
var sumObjectNanos = (obj) => {
	if (!isIntegerOrUnset(obj.weeks) || !isIntegerOrUnset(obj.days) || !isIntegerOrUnset(obj.hours) || !isIntegerOrUnset(obj.minutes) || !isIntegerOrUnset(obj.seconds) || !isIntegerOrUnset(obj.milliseconds) || !isIntegerOrUnset(obj.microseconds) || !isIntegerOrUnset(obj.nanoseconds)) return void 0;
	let nanos = bigint0$2;
	if (obj.weeks) nanos += BigInt(obj.weeks) * bigintNanosPerWeek;
	if (obj.days) nanos += BigInt(obj.days) * bigintNanosPerDay;
	if (obj.hours) nanos += BigInt(obj.hours) * bigintNanosPerHour;
	if (obj.minutes) nanos += BigInt(obj.minutes) * bigintNanosPerMinute;
	if (obj.seconds) nanos += BigInt(obj.seconds) * bigint1e9;
	if (obj.milliseconds) nanos += BigInt(obj.milliseconds) * bigint1e6;
	if (obj.microseconds) nanos += BigInt(obj.microseconds) * bigint1e3;
	if (obj.nanoseconds) nanos += BigInt(obj.nanoseconds);
	return nanos;
};
var invalid$2 = (input) => {
	throw new Error(`Invalid Input: ${input}`);
};
var zeroDurationValue = {
	_tag: "Millis",
	millis: 0
};
var infinityDurationValue = { _tag: "Infinity" };
var negativeInfinityDurationValue = { _tag: "NegativeInfinity" };
var DurationProto = {
	[TypeId$19]: TypeId$19,
	[symbol$1]() {
		switch (this.value._tag) {
			case "Millis": return hash(roundMillisToNanos(this.value.millis));
			case "Nanos": return hash(this.value.nanos);
			default: return structure(this.value);
		}
	},
	[symbol](that) {
		return isDuration(that) && equals(this, that);
	},
	toString() {
		switch (this.value._tag) {
			case "Infinity": return "Infinity";
			case "NegativeInfinity": return "-Infinity";
			case "Nanos": return `${this.value.nanos} nanos`;
			case "Millis": return `${this.value.millis} millis`;
		}
	},
	toJSON() {
		switch (this.value._tag) {
			case "Millis": return {
				_id: "Duration",
				_tag: "Millis",
				millis: this.value.millis
			};
			case "Nanos": return {
				_id: "Duration",
				_tag: "Nanos",
				nanos: String(this.value.nanos)
			};
			case "Infinity": return {
				_id: "Duration",
				_tag: "Infinity"
			};
			case "NegativeInfinity": return {
				_id: "Duration",
				_tag: "NegativeInfinity"
			};
		}
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var make$11 = (input) => {
	const duration = Object.create(DurationProto);
	if (typeof input === "number") {
		if (isNaN(input) || input === 0 || Object.is(input, -0)) duration.value = zeroDurationValue;
		else if (!Number.isFinite(input)) duration.value = input > 0 ? infinityDurationValue : negativeInfinityDurationValue;
		else if (!Number.isInteger(input)) duration.value = {
			_tag: "Nanos",
			nanos: roundMillisToNanos(input)
		};
		else duration.value = {
			_tag: "Millis",
			millis: input
		};
	} else if (input === bigint0$2) duration.value = zeroDurationValue;
	else duration.value = {
		_tag: "Nanos",
		nanos: input
	};
	return duration;
};
var isDuration = (u) => hasProperty(u, TypeId$19);
var zero$1 = make$11(0);
var infinity = make$11(Infinity);
var negativeInfinity = make$11(-Infinity);
var nanos = (nanos) => make$11(nanos);
var millis = (millis) => make$11(millis);
var toNanosUnsafe = (input) => {
	const self = fromInputUnsafe$1(input);
	switch (self.value._tag) {
		case "Infinity":
		case "NegativeInfinity": throw new Error("Cannot convert infinite duration to nanos");
		case "Nanos": return self.value.nanos;
		case "Millis": return roundMillisToNanos(self.value.millis);
	}
};
var matchPair = dual(3, (self, that, options) => {
	if (self.value._tag === "Infinity" || self.value._tag === "NegativeInfinity" || that.value._tag === "Infinity" || that.value._tag === "NegativeInfinity") return options.onInfinity(self, that);
	if (self.value._tag === "Millis") return that.value._tag === "Millis" ? options.onMillis(self.value.millis, that.value.millis) : options.onNanos(toNanosUnsafe(self), that.value.nanos);
	else return options.onNanos(self.value.nanos, toNanosUnsafe(that));
});
var Equivalence$3 = (self, that) => matchPair(self, that, {
	onMillis: (self, that) => self === that,
	onNanos: (self, that) => self === that,
	onInfinity: (self, that) => self.value._tag === that.value._tag
});
var equals = dual(2, (self, that) => Equivalence$3(self, that));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scheduler.js
var defaultScheduler;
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
var MixedScheduler = class {
	executionMode;
	setImmediate;
	constructor(executionMode = "async", setImmediateFn) {
		this.executionMode = executionMode;
		this.setImmediate = setImmediateFn ?? (executionMode === "sync" ? setMicrotask : setImmediate);
	}
	shouldYield(fiber) {
		return fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield;
	}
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
	scheduleTask(task, priority) {
		const buckets = this.buckets;
		let index = 0;
		while (index < buckets.length && buckets[index][0] < priority) index++;
		if (index === buckets.length) buckets.push([priority, [task]]);
		else if (buckets[index][0] === priority) buckets[index][1].push(task);
		else buckets.splice(index, 0, [priority, [task]]);
		this.running ??= this.setImmediate(this.afterScheduled);
	}
	afterScheduled = () => {
		this.running = void 0;
		this.runTasks();
	};
	runTasks() {
		const buckets = this.buckets;
		this.buckets = [];
		for (let i = 0; i < buckets.length; i++) {
			const toRun = buckets[i][1];
			for (let j = 0; j < toRun.length; j++) toRun[j]();
		}
	}
	flush() {
		while (this.buckets.length > 0) {
			this.running?.();
			this.running = void 0;
			this.runTasks();
		}
	}
};
var Error$1 = Error$2;
var TaggedError = TaggedError$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/effect.js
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
		return string$1(`${this._tag}:${this.fiberId}`);
	}
};
var causeInterrupt = (fiberId) => new CauseImpl([new Interrupt(fiberId)]);
var hasFails = (self) => self.reasons.some(isFailReason$1);
var hasDies = (self) => self.reasons.some(isDieReason);
var causeElectDefects = (self) => hasDies(self) && hasFails(self) ? causeFromReasons(self.reasons.map((reason) => reason._tag === "Fail" && !isDone(reason.error) ? new Die(reason.error, reason.annotations) : reason)) : self;
var hasInterrupts = (self) => self.reasons.some(isInterruptReason);
var causeMap = dual(2, (self, f) => {
	let hasFail = false;
	const failures = self.reasons.map((failure) => {
		if (isFailReason$1(failure)) {
			hasFail = true;
			return new Fail(f(failure.error), failure.annotations);
		}
		return failure;
	});
	return hasFail ? causeFromReasons(failures) : self;
});
var FiberTypeId = "~effect/Fiber";
var fiberVariance = {
	_A: identity,
	_E: identity
};
var nextFiberId = 0;
var AsyncResource = (() => {
	try {
		return globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncResource;
	} catch {
		return;
	}
})();
var captureAsyncContext = () => AsyncResource === void 0 ? void 0 : new AsyncResource("effect/Fiber");
var getCurrentFiber = () => globalThis[currentFiberTypeId];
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
		if (this.cache.stackFrame) cause = causeAnnotateMap(cause, new Map([[StackTraceKey, this.cache.stackFrame]]));
		if (annotations) cause = causeAnnotateMap(cause, annotations.mapUnsafe);
		this._interruptedCause = this._interruptedCause ? causeAddInterrupts(this._interruptedCause, cause) : cause;
		if (this.interruptible) {
			if (this._running) this._deferredInterrupt = true;
			else this.evaluate(failCause$2(this._interruptedCause));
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
		this.context = empty$2();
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
					current = failCause$2(this._interruptedCause);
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
		return this._children ??= new Set();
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
		return failCause$2(fiber._interruptedCause);
	},
	[contE](_cause, fiber) {
		return failCause$2(fiber._interruptedCause);
	}
};
var maxInlineSteps = 32;
var fiberMiddleware = { interruptChildren: void 0 };
var fiberStackAnnotations = (fiber) => {
	if (!fiber.cache.stackFrame) return void 0;
	const annotations = new Map();
	annotations.set(InterruptorStackTrace.key, fiber.cache.stackFrame);
	return makeUnsafe$2(annotations);
};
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
			resume(succeed$4(exits));
		}
		loop();
		return sync$1(() => cancel?.());
	}, fibers);
});
var fiberInterruptAll = (fibers) => withFiber((parent) => {
	const annotations = fiberStackAnnotations(parent);
	let fiberArr = empty$1();
	for (const fiber of fibers) {
		fiber.interruptUnsafe(parent.id, annotations);
		fiberArr.push(fiber);
	}
	return asVoid(fiberAwaitAll(fiberArr));
});
var succeed$4 = exitSucceed;
var failCause$2 = exitFailCause;
var fail$6 = exitFail;
var sync$1 = makePrimitive({
	op: "Sync",
	[evaluate](fiber) {
		const thunk = this[args];
		const value = thunk();
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
	}
});
var suspend$1 = makePrimitive({
	op: "Suspend",
	[evaluate](_fiber) {
		const thunk = this[args];
		return thunk();
	}
});
var failCauseSync$1 = (evaluate) => suspend$1(() => failCause$2(evaluate()));
var die$2 = (defect) => exitDie(defect);
var void_$2 = succeed$4(void 0);
var try_$1 = (options) => {
	const evaluate = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.try") : options.catch;
	return suspend$1(() => {
		try {
			return succeed$4(evaluate());
		} catch (err) {
			return fail$6(catcher(err));
		}
	});
};
var promise$1 = (evaluate) => callbackOptions(function(resume, signal) {
	evaluate(signal).then((a) => resume(succeed$4(a)), (e) => resume(die$2(e)));
}, evaluate.length !== 0);
var tryPromise$1 = (options) => {
	const f = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.tryPromise") : options.catch;
	return callbackOptions(function(resume, signal) {
		const failWithCatch = (cause) => suspend$1(() => {
			try {
				return fail$6(internalCall(() => catcher(cause)));
			} catch (err) {
				return die$2(err);
			}
		});
		try {
			f(signal).then((a) => resume(succeed$4(a)), (e) => resume(failWithCatch(e)));
		} catch (err) {
			resume(failWithCatch(err));
		}
	}, f.length !== 0);
};
var callbackOptions = function() {
	const Proto = makePrimitiveProto({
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
var asyncFinalizer = makePrimitive({
	op: "AsyncFinalizer",
	[contAll](fiber) {
		if (fiber.interruptible) {
			fiber.interruptible = false;
			fiber._stack.push(setInterruptibleTrue);
		}
	},
	[contE](cause, _fiber) {
		return hasInterrupts(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$2(cause)) : failCause$2(cause);
	}
});
var callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
var fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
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
var fnUntracedEager$1 = (bodyOrOptions, ...pipeables) => {
	const body = fnBody(bodyOrOptions, pipeables);
	return defineFunctionLength(body.length, pipeables.length === 0 ? function() {
		return fromIteratorEagerUnsafe(() => body.apply(this, arguments));
	} : function(...args) {
		let effect = fromIteratorEagerUnsafe(() => body.apply(this, args));
		for (const pipeable of pipeables) effect = pipeable(effect, ...args);
		return effect;
	});
};
var fromIteratorEagerUnsafe = (evaluate) => {
	try {
		const iterator = evaluate();
		let value = void 0;
		while (true) {
			const state = iterator.next(value);
			if (state.done) return succeed$4(state.value);
			const primitive = state.value;
			if (primitive && primitive._tag === "Success") {
				value = primitive.value;
				continue;
			} else if (primitive && primitive._tag === "Failure") return state.value;
			else {
				let isFirstExecution = true;
				return suspend$1(() => {
					if (isFirstExecution) {
						isFirstExecution = false;
						return flatMap$1(state.value, (value) => fromIteratorUnsafe(iterator, value));
					} else return suspend$1(() => fromIteratorUnsafe(evaluate()));
				});
			}
		}
	} catch (error) {
		return die$2(error);
	}
};
var fromIteratorUnsafe = function() {
	const Proto = makePrimitiveProto({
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
var as = dual(2, (self, value) => new ContImpl(self, returnPayload, succeed$4(value)));
var evaluateCont = function(fiber) {
	fiber._stack.push(this);
	return this[args];
};
var OnSuccessProto = makePrimitiveProto({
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
var continuationMarksStack = (() => {
	const limit = getStackTraceLimit();
	if (limit === 0) return false;
	const marker = "~effect/Effect/stackProbe";
	const probe = { [marker]: function stackProbe() {
		return new Error();
	} };
	setStackTraceLimit(1);
	const error = probe[marker]();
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
var asVoid = (self) => new ContImpl(self, returnPayload, exitVoid);
var flatMap$1 = dual(2, (self, f) => new ContImpl(self, andThenCont, f));
var effectIsExit = (effect) => effect[ExitTypeId] !== void 0;
var flatMapEager$1 = dual(2, (self, f) => {
	if (effectIsExit(self)) return self._tag === "Success" ? f(self.value) : self;
	return flatMap$1(self, f);
});
var map$1 = dual(2, (self, f) => new ContImpl(self, mapCont, f));
var mapEager$1 = dual(2, (self, f) => effectIsExit(self) ? exitMap(self, f) : map$1(self, f));
var exitIsSuccess = (self) => self._tag === "Success";
var exitVoid = exitSucceed(void 0);
var exitMap = dual(2, (self, f) => self._tag === "Success" ? exitSucceed(f(self.value)) : self);
var exitAsVoidAll = (exits) => {
	const failures = [];
	for (const exit of exits) if (exit._tag === "Failure") failures.push(...exit.cause.reasons);
	return failures.length === 0 ? exitVoid : exitFailCause(causeFromReasons(failures));
};
var catchCause$1 = dual(2, (self, f) => catchCauseUnary(self, f.length !== 1 ? (cause) => f(cause) : f));
var catchCauseUnary = (self, f) => new OnFailureImpl(self, f);
var OnFailureProto = makePrimitiveProto({
	op: "OnFailure",
	[evaluate]: evaluateCont
});
var OnFailureImpl = function(self, f) {
	this[args] = self;
	this[contE] = f;
};
OnFailureImpl.prototype = OnFailureProto;
var OnSuccessAndFailureProto = makePrimitiveProto({
	op: "OnSuccessAndFailure",
	[evaluate]: evaluateCont
});
var OnSuccessAndFailureImpl = function(self, onSuccess, onFailure) {
	this[args] = self;
	this[contA] = onSuccess;
	this[contE] = onFailure;
};
OnSuccessAndFailureImpl.prototype = OnSuccessAndFailureProto;
var exit$1 = (self) => effectIsExit(self) ? exitSucceed(self) : exitPrimitive(self);
var exitPrimitive = makePrimitive({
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
var ScopeTypeId = "~effect/Scope";
var ScopeCloseableTypeId = "~effect/Scope/Closeable";
var scopeClose = (self, exit_) => withFiber((fiber) => {
	fiberEnterUninterruptibleUnsafe(fiber);
	return scopeCloseUnsafe(self, exit_) ?? void_$2;
});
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
var combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : catchCauseUnary(finalizer, (cause) => failCause$2(causeElectDefects(causeCombine(exit_.cause, cause))));
var scopeCloseFinalizers = fnUntraced(function* (self, finalizers, exit_) {
	let exits = [];
	const fibers = [];
	const arr = Array.from(finalizers);
	const parent = getCurrentFiber();
	for (let i = arr.length - 1; i >= 0; i--) {
		const [key, finalizer] = arr[i];
		if (self.strategy === "sequential") exits.push(yield* exit$1(runFinalizer(finalizer, exit_)));
		else if (key !== parent) fibers.push(forkUnsafe$1(parent, runFinalizer(finalizer, exit_), true, true, "inherit"));
	}
	if (fibers.length > 0) exits = yield* fiberAwaitAll(fibers);
	return yield* exitAsVoidAll(exits);
});
var scopeForkUnsafe = (scope, finalizerStrategy) => {
	const child = makeScope(finalizerStrategy, scope);
	if (scope.state._tag === "Closed") {
		child.state = scope.state;
		return child;
	}
	scopeAddFinalizerUnsafe(scope, child, (exit) => scopeClose(child, exit));
	return child;
};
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
			state.finalizers = new Map([[state.finalizerKey, state.finalizer]]);
			state.finalizerKey = void 0;
			state.finalizer = void 0;
			state.finalizers.set(key, finalizer);
		} else state.finalizers.set(key, finalizer);
	}
};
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
var OnExitImpl = function() {
	const Proto = makePrimitiveProto({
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
var onExitPrimitive = (effect, onExit, interruptible) => new OnExitImpl(effect, onExit, interruptible);
var onExit = dual(2, onExitPrimitive);
var uninterruptible = (self) => withFiber((fiber) => {
	if (!fiber.interruptible) return self;
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return self;
});
var setInterruptibleTrue = makePrimitive({
	op: "SetInterruptible",
	[contAll](fiber) {
		fiber.interruptible = this[args];
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$2(fiber._interruptedCause);
	}
})(true);
var fiberEnterUninterruptibleUnsafe = (fiber) => {
	const impl = fiber;
	if (!impl.interruptible) return;
	impl.interruptible = false;
	impl._stack.push(setInterruptibleTrue);
};
var whileLoop = makePrimitive({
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
var forEach = dual((args) => typeof args[1] === "function", (iterable, f, options) => suspend$1(() => {
	const concurrency = resolveConcurrency(options?.concurrency);
	if (concurrency === 1) return forEachSequential(iterable, f, options);
	const items = fromIterable$1(iterable);
	let length = items.length;
	if (length === 0) return options?.discard ? void_$2 : succeed$4([]);
	const out = options?.discard ? void 0 : new Array(length);
	const eff = forEachConcurrent({
		f,
		out
	}, items, { concurrency });
	return eff ? as(eff, out) : succeed$4(out);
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
		if (!(length > 0)) return out ? succeed$4(out) : void_$2;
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
var resolveConcurrency = (concurrency) => concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency ?? 1);
var iterateEager = () => (options) => {
	const onItem = options.onItem;
	const step = options.step;
	const resumeSequential = (state, items, index, end, effect) => flatMap$1(exit$1(effect), (itemExit) => step(state, items[index], itemExit, index) ?? runSequential(state, items, index + 1, end) ?? void_$2);
	const runSequential = (state, items, index = 0, end = items.length) => {
		for (; index < end; index++) {
			const item = items[index];
			const effect = onItem(state, item, index);
			if (!effectIsExit(effect)) return resumeSequential(state, items, index, end, effect);
			const terminal = step(state, item, effect, index);
			if (terminal) return terminal._tag === "Failure" ? terminal : void 0;
		}
	};
	return runSequential;
};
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
			return fibers && fibers.size > 0 ? flatMap$1(uninterruptible(fiberInterruptAll(Array.from(fibers))), () => terminal ?? defect) : defect;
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
					fibers = new Set();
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
							return flatMap$1(fibers ? fiberInterruptAll(fibers) : void_$2, () => terminal?._tag === "Failure" ? terminal : void_$2);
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
							} else if (done && fibers.size === 0) resume(terminal ?? void_$2);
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
				else if (fibers.size === 0) resume(void_$2);
			}
		};
		return go();
	};
};
var iterateConcurrent = () => (options) => iterateConcurrentImpl(options);
var forEachConcurrent = iterateConcurrentImpl({
	onItem(state, item, index) {
		return state.f(item, index);
	},
	step(state, _, exit, index) {
		if (exit._tag === "Failure") return exit;
		else if (state.out) state.out[index] = exit.value;
	}
});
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
var runFiber = (context, effect, options) => {
	const fiber = new FiberImpl(context, options?.uninterruptible !== true);
	fiber.evaluate(effect);
	if (!fiber._exit) {
		const signal = options?.signal;
		if (signal) {
			if (signal.aborted) fiber.interruptUnsafe();
			else {
				const abort = () => fiber.interruptUnsafe();
				signal.addEventListener("abort", abort, { once: true });
				fiber.addObserver(() => signal.removeEventListener("abort", abort));
			}
		}
		options?.onFiberStart?.(fiber);
	}
	return fiber;
};
var runForkWith = (context) => (effect, options) => runFiber(options?.scheduler ? addUnsafe(context, SchedulerKey, options.scheduler) : context, effect, options);
var runSyncExitWith = (context) => {
	const runFork = runForkWith(context);
	return (effect) => {
		if (effectIsExit(effect)) return effect;
		const scheduler = new MixedScheduler("sync");
		const fiber = runFork(effect, { scheduler });
		fiber._dispatcher?.flush();
		return fiber._exit ?? exitDie(new AsyncFiberError(fiber));
	};
};
var runSyncExit$1 = runSyncExitWith(empty$2());
var AsyncFiberErrorTypeId = "~effect/Cause/AsyncFiberError";
var AsyncFiberError = class extends TaggedError$1("AsyncFiberError") {
	[AsyncFiberErrorTypeId] = AsyncFiberErrorTypeId;
	constructor(fiber) {
		super({
			message: "An asynchronous Effect was executed with Effect.runSync",
			fiber
		});
	}
};
var UnknownErrorTypeId = "~effect/Cause/UnknownError";
var UnknownError = class extends TaggedError$1("UnknownError") {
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
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Cause.js
var isFailReason = isFailReason$1;
var die$1 = causeDie;
var map = causeMap;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Exit.js
var succeed$3 = exitSucceed;
var failCause$1 = exitFailCause;
var fail$5 = exitFail;
var void_$1 = exitVoid;
var isSuccess = exitIsSuccess;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scope.js
var forkUnsafe = scopeForkUnsafe;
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
var fromBuild = (build) => fromBuildUnsafe((memoMap, scope) => {
	const layerScope = forkUnsafe(scope);
	return onExit(build(memoMap, layerScope), (exit) => exit._tag === "Failure" ? close(layerScope, exit) : void_$2);
});
var fromBuildMemo = (build) => {
	const self = fromBuild((memoMap, scope) => memoMap.getOrElseMemoize(self, scope, build));
	return self;
};
var succeed$2 = function() {
	if (arguments.length === 1) return (resource) => succeedContext(make$12(arguments[0], resource));
	return succeedContext(make$12(arguments[0], arguments[1]));
};
var succeedContext = (context) => fromBuildUnsafe(constant(succeed$4(context)));
var mergeAllEffect = (layers, memoMap, scope) => {
	const parentScope = forkUnsafe(scope, "parallel");
	return forEach(layers, (layer) => layer.build(memoMap, forkUnsafe(parentScope, "sequential")), { concurrency: layers.length }).pipe(map$1((context) => mergeAll$1(...context)));
};
var mergeAll = (...layers) => fromBuildMemo((memoMap, scope) => mergeAllEffect(layers, memoMap, scope));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/dateTime.js
var TypeId$17 = "~effect/DateTime";
var TimeZoneTypeId = "~effect/DateTime/TimeZone";
var Proto$4 = {
	[TypeId$17]: TypeId$17,
	pipe() {
		return pipeArguments(this, arguments);
	},
	[NodeInspectSymbol]() {
		return this.toString();
	},
	toJSON() {
		return toDateUtc$1(this).toJSON();
	}
};
var ProtoUtc = {
	...Proto$4,
	_tag: "Utc",
	[symbol$1]() {
		return number$1(this.epochMilliseconds);
	},
	[symbol](that) {
		return isDateTime$1(that) && that._tag === "Utc" && this.epochMilliseconds === that.epochMilliseconds;
	},
	toString() {
		return `DateTime.Utc(${toDateUtc$1(this).toJSON()})`;
	}
};
var ProtoZoned = {
	...Proto$4,
	_tag: "Zoned",
	[symbol$1]() {
		return combine(number$1(this.epochMilliseconds))(hash(this.zone));
	},
	[symbol](that) {
		return isDateTime$1(that) && that._tag === "Zoned" && this.epochMilliseconds === that.epochMilliseconds && equals$1(this.zone, that.zone);
	},
	toString() {
		return `DateTime.Zoned(${formatIsoZoned(this)})`;
	}
};
var ProtoTimeZone = {
	[TimeZoneTypeId]: TimeZoneTypeId,
	[NodeInspectSymbol]() {
		return this.toString();
	}
};
({ ...ProtoTimeZone });
({ ...ProtoTimeZone });
var cacheSlot = {
	value: void 0,
	enumerable: false,
	writable: true
};
var sealedCaches = new WeakMap();
var cacheAccessor = (key, slots) => ({
	get() {
		return Object.isExtensible(this) ? void 0 : sealedCaches.get(this)?.[key];
	},
	set(value) {
		if (Object.isExtensible(this)) {
			for (const slot of slots) Object.defineProperty(this, slot, cacheSlot);
			this[key] = value;
		} else {
			let caches = sealedCaches.get(this);
			if (caches === void 0) {
				caches = {};
				sealedCaches.set(this, caches);
			}
			caches[key] = value;
		}
	}
});
var zonedSlots = [
	"partsUtc",
	"adjustedEpochMilliseconds",
	"partsAdjusted"
];
Object.defineProperty(ProtoUtc, "partsUtc", cacheAccessor("partsUtc", ["partsUtc"]));
Object.defineProperties(ProtoZoned, {
	partsUtc: cacheAccessor("partsUtc", zonedSlots),
	adjustedEpochMilliseconds: cacheAccessor("adjustedEpochMilliseconds", zonedSlots),
	partsAdjusted: cacheAccessor("partsAdjusted", zonedSlots)
});
var isDateTime$1 = (u) => hasProperty(u, TypeId$17);
var toDateUtc$1 = (self) => new Date(self.epochMilliseconds);
var toDate = (self) => {
	if (self._tag === "Utc") return new Date(self.epochMilliseconds);
	else if (self.zone._tag === "Offset") return new Date(self.epochMilliseconds + self.zone.offset);
	else if (self.adjustedEpochMilliseconds !== void 0) return new Date(self.adjustedEpochMilliseconds);
	let bc = false;
	const parts = self.zone.format.formatToParts(self.epochMilliseconds).filter((_) => {
		if (_.type === "era") {
			bc = _.value === "BC";
			return false;
		}
		return _.type !== "literal";
	});
	const year = Number(parts[2].value);
	const date = new Date(0);
	date.setUTCFullYear(bc ? 1 - year : year, Number(parts[0].value) - 1, Number(parts[1].value));
	date.setUTCHours(Number(parts[3].value), Number(parts[4].value), Number(parts[5].value), parts[6]?.type === "fractionalSecond" ? Number(parts[6].value) : (self.epochMilliseconds % 1e3 + 1e3) % 1e3);
	self.adjustedEpochMilliseconds = date.getTime();
	return date;
};
var zonedOffset = (self) => {
	return toDate(self).getTime() - toEpochMillis$1(self);
};
var offsetToString = (offset) => {
	const abs = Math.abs(offset);
	let hours = Math.floor(abs / 36e5);
	let minutes = Math.round(abs % 36e5 / 6e4);
	if (minutes === 60) {
		hours += 1;
		minutes = 0;
	}
	return `${offset < 0 ? "-" : "+"}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};
var zonedOffsetIso = (self) => offsetToString(zonedOffset(self));
var toEpochMillis$1 = (self) => self.epochMilliseconds;
var formatIsoOffset = (self) => {
	const date = toDate(self);
	return self._tag === "Utc" ? date.toISOString() : `${date.toISOString().slice(0, -1)}${zonedOffsetIso(self)}`;
};
var formatIsoZoned = (self) => self.zone._tag === "Offset" ? formatIsoOffset(self) : `${formatIsoOffset(self)}[${self.zone.id}]`;
globalThis.String;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effect.js
var promise = promise$1;
var tryPromise = tryPromise$1;
var succeed$1 = succeed$4;
var suspend = suspend$1;
var sync = sync$1;
var void_ = void_$2;
var fail$4 = fail$6;
var failCause = failCause$2;
var failCauseSync = failCauseSync$1;
var die = die$2;
var try_ = try_$1;
var flatMap = flatMap$1;
var exit = exit$1;
var catchCause = catchCause$1;
var runSyncExit = runSyncExit$1;
var mapEager = mapEager$1;
var flatMapEager = flatMapEager$1;
var fnUntracedEager = fnUntracedEager$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/BigDecimal.js
var TypeId$16 = "~effect/BigDecimal";
var BigDecimalProto = {
	[TypeId$16]: TypeId$16,
	[symbol$1]() {
		const normalized = normalize(this);
		return combine(string$1(String(normalized.value)), number$1(normalized.scale));
	},
	[symbol](that) {
		return isBigDecimal(that) && compare(this, that) === 0;
	},
	toString() {
		return `BigDecimal(${format(this)})`;
	},
	toJSON() {
		return {
			_id: "BigDecimal",
			value: String(this.value),
			scale: this.scale
		};
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var isBigDecimal = (u) => hasProperty(u, TypeId$16);
var make$9 = (value, scale) => {
	if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`);
	const o = Object.create(BigDecimalProto);
	o.value = value;
	o.scale = scale;
	return o;
};
var makeNormalized = (value, scale) => {
	const o = make$9(value, scale);
	o.normalized = o;
	return o;
};
var bigint0$1 = BigInt(0);
var bigint1$1 = BigInt(1);
var bigint10 = BigInt(10);
var zero = makeNormalized(bigint0$1, 0);
var normalize = (self) => {
	if (self.normalized === void 0) {
		if (self.value === bigint0$1) self.normalized = zero;
		else {
			const digits = `${self.value}`;
			const zeros = trailingZeros(digits);
			self.normalized = makeNormalized(BigInt(digits.slice(0, digits.length - zeros)), self.scale - zeros);
		}
	}
	return self.normalized;
};
var trailingZeros = (digits) => {
	let end = digits.length;
	while (digits[end - 1] === "0") end--;
	return digits.length - end;
};
var MAX_COMPARISON_SCALE_ALIGNMENT = 100;
var comparisonPowersOfTen = [bigint1$1];
var compareBigInt = (self, that) => self === that ? 0 : self < that ? -1 : 1;
var compareMagnitude = (self, that) => {
	const selfDigits = `${self.value < bigint0$1 ? -self.value : self.value}`;
	const thatDigits = `${that.value < bigint0$1 ? -that.value : that.value}`;
	const exponentDifference = BigInt(selfDigits.length - thatDigits.length) - BigInt(self.scale) + BigInt(that.scale);
	if (exponentDifference !== bigint0$1) return exponentDifference < bigint0$1 ? -1 : 1;
	const length = Math.max(selfDigits.length, thatDigits.length);
	return String$5(selfDigits.padEnd(length, "0"), thatDigits.padEnd(length, "0"));
};
var compare = (self, that) => {
	if (self.scale === that.scale) return compareBigInt(self.value, that.value);
	const selfSign = sign(self);
	const thatSign = sign(that);
	if (selfSign !== thatSign) return selfSign < thatSign ? -1 : 1;
	if (selfSign === 0) return 0;
	const scaleDifference = self.scale - that.scale;
	const absoluteScaleDifference = Math.abs(scaleDifference);
	if (absoluteScaleDifference > MAX_COMPARISON_SCALE_ALIGNMENT) return selfSign === -1 ? compareMagnitude(that, self) : compareMagnitude(self, that);
	const powerOfTen = comparisonPowersOfTen[absoluteScaleDifference] ??= bigint10 ** BigInt(absoluteScaleDifference);
	return scaleDifference > 0 ? compareBigInt(self.value, that.value * powerOfTen) : compareBigInt(self.value * powerOfTen, that.value);
};
var sign = (n) => n.value === bigint0$1 ? 0 : n.value < bigint0$1 ? -1 : 1;
var format = (n) => {
	const normalized = normalize(n);
	if (Math.abs(normalized.scale) >= 16) return toExponential(normalized);
	const negative = normalized.value < bigint0$1;
	const absolute = `${negative ? -normalized.value : normalized.value}`;
	const digits = normalized.scale > 0 ? absolute.padStart(normalized.scale + 1, "0") : absolute.padEnd(absolute.length - normalized.scale, "0");
	const point = digits.length - normalized.scale;
	const complete = normalized.scale > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : digits;
	return negative ? `-${complete}` : complete;
};
var toExponential = (n) => {
	if (isZero(n)) return "0e+0";
	const normalized = normalize(n);
	const digits = `${normalized.value}`;
	const point = normalized.value < bigint0$1 ? 2 : 1;
	const head = digits.slice(0, point);
	const tail = digits.slice(point);
	const exp = tail.length - normalized.scale;
	return `${head}${tail === "" ? "" : `.${tail}`}e${exp >= 0 ? "+" : ""}${exp}`;
};
var isZero = (n) => n.value === bigint0$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/ByteSize.js
var bigint0 = BigInt(0);
var bigint1 = BigInt(1);
var decimalBase = BigInt(1e3);
var binaryBase = BigInt(1024);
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
		factor: decimalBase ** BigInt(2),
		names: [
			"MB",
			"megabyte",
			"megabytes"
		]
	},
	{
		symbol: "GB",
		factor: decimalBase ** BigInt(3),
		names: [
			"GB",
			"gigabyte",
			"gigabytes"
		]
	},
	{
		symbol: "TB",
		factor: decimalBase ** BigInt(4),
		names: [
			"TB",
			"terabyte",
			"terabytes"
		]
	},
	{
		symbol: "PB",
		factor: decimalBase ** BigInt(5),
		names: [
			"PB",
			"petabyte",
			"petabytes"
		]
	},
	{
		symbol: "EB",
		factor: decimalBase ** BigInt(6),
		names: [
			"EB",
			"exabyte",
			"exabytes"
		]
	},
	{
		symbol: "ZB",
		factor: decimalBase ** BigInt(7),
		names: [
			"ZB",
			"zettabyte",
			"zettabytes"
		]
	},
	{
		symbol: "YB",
		factor: decimalBase ** BigInt(8),
		names: [
			"YB",
			"yottabyte",
			"yottabytes"
		]
	},
	{
		symbol: "RB",
		factor: decimalBase ** BigInt(9),
		names: [
			"RB",
			"ronnabyte",
			"ronnabytes"
		]
	},
	{
		symbol: "QB",
		factor: decimalBase ** BigInt(10),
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
		factor: binaryBase ** BigInt(2),
		names: [
			"MiB",
			"mebibyte",
			"mebibytes"
		]
	},
	{
		symbol: "GiB",
		factor: binaryBase ** BigInt(3),
		names: [
			"GiB",
			"gibibyte",
			"gibibytes"
		]
	},
	{
		symbol: "TiB",
		factor: binaryBase ** BigInt(4),
		names: [
			"TiB",
			"tebibyte",
			"tebibytes"
		]
	},
	{
		symbol: "PiB",
		factor: binaryBase ** BigInt(5),
		names: [
			"PiB",
			"pebibyte",
			"pebibytes"
		]
	},
	{
		symbol: "EiB",
		factor: binaryBase ** BigInt(6),
		names: [
			"EiB",
			"exbibyte",
			"exbibytes"
		]
	},
	{
		symbol: "ZiB",
		factor: binaryBase ** BigInt(7),
		names: [
			"ZiB",
			"zebibyte",
			"zebibytes"
		]
	},
	{
		symbol: "YiB",
		factor: binaryBase ** BigInt(8),
		names: [
			"YiB",
			"yobibyte",
			"yobibytes"
		]
	}
];
var allUnits = [...decimalUnits, ...binaryUnits.slice(1)];
var unitsByName = new Map(allUnits.flatMap((unit) => unit.names.map((name) => [name, unit])));
var make$8 = (value) => value;
var invalid$1 = (message) => {
	throw new Error(`Invalid ByteSize: ${message}`);
};
var fromNumber = (input) => {
	if (!Number.isSafeInteger(input) || input < 0) return invalid$1(`expected a non-negative safe integer, received ${input}`);
	return make$8(BigInt(input));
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
var fromStringUnsafe = (input) => {
	const match = /^\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$/.exec(input);
	if (match === null) return invalid$1(`unsupported syntax ${JSON.stringify(input)}`);
	const unit = unitsByName.get(match[2]);
	if (unit === void 0) return invalid$1(`unsupported unit ${JSON.stringify(match[2])}`);
	const value = scaleDecimal(match[1], unit.factor);
	if (value === void 0) return invalid$1(`${JSON.stringify(input)} does not represent an integral number of bytes`);
	return make$8(value);
};
var fromInputUnsafe = (input) => {
	switch (typeof input) {
		case "bigint":
			if (input < bigint0) return invalid$1(`expected a non-negative bigint, received ${input}`);
			return make$8(input);
		case "number": return fromNumber(input);
		case "string": return fromStringUnsafe(input);
	}
	return invalid$1(`unsupported input ${input}`);
};
var bytes = (value) => typeof value === "bigint" ? fromInputUnsafe(value) : fromNumber(value);
var typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer").get;
Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset").get;
Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength").get;
var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var codes = new Uint8Array(123).fill(255);
for (let i = 0; i < 64; i++) codes[alphabet.charCodeAt(i)] = i;
codes["=".charCodeAt(0)] = 0;
({ ...BaseProto });
({ ...BaseProto });
({ ...PipeInspectableProto });
BaseProto.toString, BaseProto[NodeInspectSymbol];
({ ...PipeInspectableProto });
var SENTINELS_ANNOTATION_KEY = "~sentinels";
var CONSTRUCTOR_ANNOTATION_KEY = "~constructor";
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/parser.js
var missing = Symbol.for("effect/schema/parser/missing");
var succeed = succeed$3;
var missingExit = succeed(missing);
var sameExit = Object.assign(succeed(missing), { [missing]: true });
var isSameExit = (result) => result[missing] === true;
var toOption = (value) => value === missing ? none() : some(value);
var fromOptionExit = (option) => option._tag === "None" ? missingExit : succeed(option.value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaIssue.js
var TypeId$11 = "~effect/SchemaIssue/Issue";
function isIssue(u) {
	return hasProperty(u, TypeId$11) && u[TypeId$11] === TypeId$11;
}
var IssueNodeImpl = class {
	[TypeId$11] = TypeId$11;
	constructor(input, options) {
		if (options?.reportInput === true && input !== missing) this.input = input;
	}
};
var Filter$1 = class extends IssueNodeImpl {
	_tag = "Filter";
	filter;
	issue;
	constructor(filter, issue, input, options) {
		super(input, options);
		this.filter = filter;
		this.issue = issue;
	}
};
var Encoding = class extends IssueNodeImpl {
	_tag = "Encoding";
	ast;
	issue;
	constructor(ast, issue, input, options) {
		super(input, options);
		this.ast = ast;
		this.issue = issue;
	}
};
var Pointer = class extends IssueNodeImpl {
	_tag = "Pointer";
	path;
	issue;
	constructor(path, issue) {
		super();
		this.path = path;
		this.issue = issue;
	}
};
var MissingKey = class extends IssueNodeImpl {
	_tag = "MissingKey";
	annotations;
	constructor(annotations) {
		super();
		this.annotations = annotations;
	}
};
var UnexpectedKey = class extends IssueNodeImpl {
	_tag = "UnexpectedKey";
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
var Composite = class extends IssueNodeImpl {
	_tag = "Composite";
	ast;
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
var InvalidType = class extends IssueNodeImpl {
	_tag = "InvalidType";
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
var InvalidValue = class extends IssueNodeImpl {
	_tag = "InvalidValue";
	annotations;
	constructor(annotations, input, options) {
		super(input, options);
		this.annotations = annotations;
	}
};
var AnyOf = class extends IssueNodeImpl {
	_tag = "AnyOf";
	ast;
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
var OneOf = class extends IssueNodeImpl {
	_tag = "OneOf";
	ast;
	successes;
	constructor(ast, successes, input, options) {
		super(input, options);
		this.ast = ast;
		this.successes = successes;
	}
};
function makeFilterIssue(entry, input, options) {
	if (isIssue(entry)) return entry;
	if (typeof entry === "string") return new InvalidValue({ message: entry }, input, options);
	const inner = typeof entry.issue === "string" ? new InvalidValue({ message: entry.issue }, input, options) : entry.issue;
	return new Pointer(entry.path, inner);
}
function makeSingle(out, input, options) {
	if (out === void 0) return;
	if (typeof out === "boolean") return out ? void 0 : new InvalidValue(void 0, input, options);
	return makeFilterIssue(out, input, options);
}
function normalizeFilterOutput(ast, out, input, options) {
	if (Array.isArray(out)) {
		if (!isReadonlyArrayNonEmpty(out)) return;
		return out.length === 1 ? makeFilterIssue(out[0], input, options) : new Composite(ast, map$2(out, (entry) => makeFilterIssue(entry, input, options)), input, options);
	}
	return makeSingle(out, input, options);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/cause.js
function getSchemaIssue(cause) {
	let issue;
	for (const reason of cause.reasons) {
		if (!isFailReason(reason) || !isIssue(reason.error)) return;
		issue ??= reason.error;
	}
	return issue;
}
function getSchemaIssueOrThrow(cause, message) {
	const issue = getSchemaIssue(cause);
	if (issue === void 0) throw new Error(message, { cause });
	return issue;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaGetter.js
var makeGetter = (fields) => Object.assign(Object.create(Prototype$1), fields);
var passthrough_$1 = makeGetter({ _tag: "Passthrough" });
function passthrough$1() {
	return passthrough_$1;
}
function transform$1(f) {
	return makeGetter({
		_tag: "Transform",
		transform: f
	});
}
function transformEffect$1(f) {
	return makeGetter({
		_tag: "TransformEffect",
		transform: f
	});
}
function Number$3() {
	return transform$1(globalThis.Number);
}
function parseJson(options) {
	return transformEffect$1((input, parseOptions) => try_({
		try: () => JSON.parse(input, options?.reviver),
		catch: () => new InvalidValue({ expected: "a valid JSON string" }, input, parseOptions)
	}));
}
function stringifyJson(options) {
	return transformEffect$1((input, parseOptions) => try_({
		try: () => {
			const output = JSON.stringify(input, options?.replacer, options?.space);
			if (output === void 0) throw new TypeError("Value cannot be represented as JSON");
			return output;
		},
		catch: () => new InvalidValue({ expected: "a JSON-serializable value" }, input, parseOptions)
	}));
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/content.js
var ContentTypeId = Symbol.for("~effect/Schema/content");
function setContent(operation, content) {
	Object.defineProperty(operation, ContentTypeId, { value: content });
	return operation;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaTransformation.js
var Middleware = class extends Class$1 {
	_tag = "Middleware";
	decode;
	encode;
	constructor(decode, encode) {
		super();
		this.decode = decode;
		this.encode = encode;
	}
	flip() {
		return new Middleware(this.encode, this.decode);
	}
};
var TypeId$10 = "~effect/SchemaTransformation/Transformation";
var Transformation = class extends Class$1 {
	[TypeId$10] = TypeId$10;
	_tag = "Transformation";
	decode;
	encode;
	constructor(decode, encode) {
		super();
		this.decode = decode;
		this.encode = encode;
	}
	flip() {
		return new Transformation(this.encode, this.decode);
	}
};
function isTransformation(u) {
	return hasProperty(u, TypeId$10) && u[TypeId$10] === TypeId$10;
}
var makeTransformation = (options) => {
	if (isTransformation(options)) return options;
	return new Transformation(options.decode, options.encode);
};
var passthrough_ = new Transformation(passthrough$1(), passthrough$1());
function passthrough() {
	return passthrough_;
}
var numberFromString = new Transformation(Number$3(), transform$1((n) => Object.is(n, -0) ? "-0" : globalThis.String(n)));
function fromJsonString$1(options) {
	return new Transformation(parseJson(options ?? {}), setContent(stringifyJson(options), {
		mediaType: "application/json",
		preserveSchema: options?.reviver === void 0 && options?.replacer === void 0
	}));
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaAST.js
function makeGuard(tag) {
	return (ast) => ast._tag === tag;
}
var isDeclaration = makeGuard("Declaration");
var isNever = makeGuard("Never");
var isLiteral = makeGuard("Literal");
var isUniqueSymbol = makeGuard("UniqueSymbol");
var isArrays = makeGuard("Arrays");
var isObjects = makeGuard("Objects");
var isSuspend = makeGuard("Suspend");
var Link = class {
	to;
	transformation;
	constructor(to, transformation) {
		this.to = to;
		this.transformation = transformation;
	}
};
var defaultParseOptions = {};
var Context = class {
	isOptional;
	isMutable;
	constructorDefault;
	annotations;
	constructor(isOptional, isMutable, constructorDefault = void 0, annotations = void 0) {
		this.isOptional = isOptional;
		this.isMutable = isMutable;
		this.constructorDefault = constructorDefault;
		this.annotations = annotations;
	}
};
var TypeId$9 = "~effect/Schema";
var ASTNodeImpl = class {
	[TypeId$9] = TypeId$9;
	annotations;
	checks;
	encoding;
	context;
	constructor(annotations = void 0, checks = void 0, encoding = void 0, context = void 0) {
		this.annotations = annotations;
		this.checks = checks;
		this.encoding = encoding;
		this.context = context;
	}
	toString() {
		return `<${this._tag}>`;
	}
};
function flipChecks(ast) {
	return ast.checks === ast.encodingChecks ? ast : copy(ast, {
		checks: ast.encodingChecks,
		encodingChecks: ast.checks,
		encoding: void 0
	});
}
var Unknown$1 = class extends ASTNodeImpl {
	_tag = "Unknown";
	getParser() {
		return fromRefinement(this, isUnknown);
	}
	getExpected() {
		return "unknown";
	}
};
var unknown = new Unknown$1();
var Literal$1 = class extends ASTNodeImpl {
	_tag = "Literal";
	literal;
	constructor(literal, annotations, checks, encoding, context) {
		super(annotations, checks, encoding, context);
		if (typeof literal === "number" && !globalThis.Number.isFinite(literal)) throw new Error(`A numeric literal must be finite, got ${format$1(literal)}`);
		this.literal = literal;
	}
	getParser() {
		return fromConst(this, this.literal);
	}
	matchPart(s, _options) {
		return s === globalThis.String(this.literal) ? this.literal : void 0;
	}
	toCodecJson() {
		return typeof this.literal === "bigint" ? literalToString(this) : this;
	}
	toCodecStringTree() {
		return typeof this.literal === "string" ? this : literalToString(this);
	}
	getExpected() {
		return typeof this.literal === "string" ? JSON.stringify(this.literal) : globalThis.String(this.literal);
	}
};
function literalToString(ast) {
	const literalAsString = globalThis.String(ast.literal);
	return replaceEncoding(ast, [new Link(new Literal$1(literalAsString), new Transformation(transform$1(() => ast.literal), transform$1(() => literalAsString)))]);
}
var String$2 = class extends ASTNodeImpl {
	_tag = "String";
	getParser() {
		return fromRefinement(this, isString$1);
	}
	matchPart(s, options) {
		const checks = this.checks;
		return checks && !options.disableChecks && collectIssues(checks, s, void 0, this, options) ? void 0 : s;
	}
	getExpected() {
		return "string";
	}
};
var string = new String$2();
var Number$2 = class extends ASTNodeImpl {
	_tag = "Number";
	getParser() {
		return fromRefinement(this, isNumber);
	}
	matchKey(s, options) {
		return this._match(isStringNumberRegExp, s, options);
	}
	matchPart(s, options) {
		return this._match(isStringFiniteRegExp, s, options);
	}
	_match(regexp, s, options) {
		if (!regexp.test(s)) return void 0;
		const value = globalThis.Number(s);
		if (options.disableChecks || !this.checks) return value;
		return collectIssues(this.checks, value, void 0, this, options) ? void 0 : value;
	}
	toCodecJson() {
		if (this.checks && (hasCheck(this.checks, "effect/schema/isFinite") || hasCheck(this.checks, "effect/schema/isInt"))) return this;
		return replaceEncoding(this, [numberToJson]);
	}
	toCodecStringTree() {
		if (this.toCodecJson() === this) return replaceEncoding(this, [finiteToString]);
		return replaceEncoding(this, [numberToString]);
	}
	getExpected() {
		return "number";
	}
};
function hasCheck(checks, id) {
	return checks.some((check) => check.annotations?.representation?.id === id || check._tag === "FilterGroup" && hasCheck(check.checks, id));
}
var number = new Number$2();
var Arrays = class extends ASTNodeImpl {
	_tag = "Arrays";
	isMutable;
	elements;
	rest;
	encodingChecks;
	constructor(isMutable, elements, rest, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.isMutable = isMutable;
		this.elements = elements;
		this.rest = rest;
		this.encodingChecks = encodingChecks;
		let hasOptional = false;
		for (let i = 0; i < elements.length; i++) if (isOptional(elements[i])) hasOptional = true;
		else if (hasOptional) throw new Error("A required element cannot follow an optional element. ts(1257)");
		if (hasOptional && rest.length > 1) throw new Error("A required element cannot follow an optional element. ts(1257)");
		for (let i = 1; i < rest.length; i++) if (isOptional(rest[i])) throw new Error("An optional element cannot follow a rest element. ts(1266)");
	}
	getParser(compile, compileField = compile) {
		const ast = this;
		let elements;
		let rest;
		let itemRefinement;
		const elementLen = ast.elements.length;
		const tailLen = Math.max(0, ast.rest.length - 1);
		function getParser(tailThreshold, index) {
			if (index < elementLen) return elements[index];
			else if (index >= tailThreshold) return rest[index - tailThreshold + 1];
			return rest[0];
		}
		const finish = (state) => {
			const { input, len, options } = state;
			if (ast.rest.length === 0 && len > elementLen) for (let i = elementLen; i < len; i++) {
				const unexpected = new UnexpectedKey(ast, input[i], options);
				const failure = addIssue(state, ast, new Pointer([i], unexpected));
				if (failure) return failure;
			}
			if (state.issues) return fail$4(new Composite(ast, state.issues, input, options));
			return succeed(state.output);
		};
		const parse = (input, options) => {
			const len = input.length;
			const concurrency = options.concurrency === void 0 ? 1 : resolveConcurrency(options.concurrency);
			const output = [];
			const refinement = concurrency === 1 ? itemRefinement : void 0;
			let start = 0;
			let item;
			if (refinement !== void 0) {
				while (start < len && refinement(item = input[start])) output[start++] = item;
				if (start === len) return succeed(output);
			}
			const state = {
				ast,
				getParser,
				input,
				len,
				tailThreshold: Math.max(elementLen, len - tailLen),
				output,
				issues: void 0,
				options
			};
			if (refinement !== void 0) {
				const exit = rest[0].parser(item, options);
				const terminal = stepArray(state, item, exit, start++);
				if (terminal) return terminal;
			}
			const end = ast.rest.length === 0 ? elementLen : Math.max(len, elementLen + tailLen);
			const eff = concurrency === 1 ? parseArray(state, input, start, end) : parseArrayConcurrent(state, input, {
				concurrency,
				end
			});
			if (!eff) return finish(state);
			if (effectIsExit(eff)) return flatMapEager(eff, () => finish(state));
			let first = true;
			return suspend(() => {
				if (!first) return parse(input, options);
				first = false;
				return flatMap(eff, () => finish(state));
			});
		};
		return (input, options) => {
			if (input === missing) return missingExit;
			try {
				if (!Array.isArray(input)) return fail$4(new InvalidType(ast, input, options));
				if (!elements) {
					elements = ast.elements.map((ast) => ({
						ast,
						parser: compileField(ast)
					}));
					rest = ast.rest.map((ast) => ({
						ast,
						parser: compileField(ast)
					}));
					if (elementLen === 0 && rest.length === 1) itemRefinement = refinements.get(rest[0].parser);
				}
				return parse(input, options);
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur) {
		const elements = mapOrSame(this.elements, recur);
		const rest = mapOrSame(this.rest, recur);
		return elements === this.elements && rest === this.rest ? this : new Arrays(this.isMutable, elements, rest, this.annotations, this.checks, void 0, this.context, this.encodingChecks);
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	getExpected() {
		return "array";
	}
};
function stepArray(s, item, exit, i) {
	if (exit._tag === "Failure") return wrapPropertyKeyIssue(s, s.ast, i, exit);
	const value = isSameExit(exit) ? item : exit[args];
	if (value !== missing) s.output[i] = value;
	else {
		const p = s.getParser(s.tailThreshold, i);
		if (isOptional(p.ast)) return;
		return addIssue(s, s.ast, new Pointer([i], new MissingKey(p.ast.context?.annotations)));
	}
}
var parseArrayOptions = {
	onItem(s, item, i) {
		const value = i < s.len ? item : missing;
		return s.getParser(s.tailThreshold, i).parser(value, s.options);
	},
	step: stepArray
};
var parseArray = iterateEager()(parseArrayOptions);
var parseArrayConcurrent = iterateConcurrent()(parseArrayOptions);
var wrapPropertyKeyIssue = (s, ast, key, exit) => {
	if (exit.cause.reasons.length === 0) return exit;
	const issue = getSchemaIssue(exit.cause);
	if (issue === void 0) return failCause$1(map(exit.cause, (issue) => new Composite(ast, [new Pointer([key], issue)], s.input, s.options)));
	return addIssue(s, ast, new Pointer([key], issue));
};
var addIssue = (s, ast, issue) => {
	if (s.options.errors !== "all") return fail$5(new Composite(ast, [issue], s.input, s.options));
	if (s.issues) s.issues.push(issue);
	else s.issues = [issue];
};
var FINITE_PATTERN = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[Ee][+-]?\\d+)?";
function getIndexSignatureKeys(input, parameter, options = defaultParseOptions) {
	let stringKeys;
	let symbolKeys;
	function go(parameter) {
		switch (parameter._tag) {
			case "String":
			case "TemplateLiteral": return (stringKeys ??= Object.keys(input)).filter((k) => parameter.matchPart(k, options) !== void 0);
			case "Number": return (stringKeys ??= Object.keys(input)).filter((k) => parameter.matchKey(k, options) !== void 0);
			case "Symbol": return (symbolKeys ??= Object.getOwnPropertySymbols(input)).filter((k) => Object.prototype.propertyIsEnumerable.call(input, k) && parameter.matchKey(k, options) !== void 0);
			case "Union": return [...new Set(parameter.types.flatMap(go))];
			default: return [];
		}
	}
	return go(parameterFromPropertyKey(toEncoded(parameter)));
}
var PropertySignature = class {
	name;
	type;
	constructor(name, type) {
		this.name = name;
		this.type = type;
	}
};
function isIndexSignatureParameterSide(ast) {
	switch (ast._tag) {
		case "String":
		case "Number":
		case "Symbol":
		case "TemplateLiteral": return true;
		case "Union": return ast.types.every(isIndexSignatureParameterSide);
		default: return false;
	}
}
function isIndexSignatureParameterEncodedSide(ast) {
	const encoded = getLastEncoding(ast);
	switch (encoded._tag) {
		case "String":
		case "Number":
		case "Symbol":
		case "TemplateLiteral": return true;
		case "Union": return encoded.types.every(isIndexSignatureParameterEncodedSide);
		default: return false;
	}
}
function isIndexSignatureParameter(ast) {
	return isIndexSignatureParameterSide(ast) && isIndexSignatureParameterEncodedSide(ast);
}
var IndexSignature = class {
	parameter;
	type;
	constructor(parameter, type) {
		if (!isIndexSignatureParameter(parameter)) throw new Error(`Invalid index signature parameter ${parameter._tag}`);
		this.parameter = parameter;
		this.type = type;
		if (isOptional(type) || type.encoding !== void 0 && isOptional(toEncoded(type))) throw new Error("Cannot use `Schema.optionalKey` or `Schema.optional` with index signatures. Index signatures already allow keys to be absent; use `Schema.UndefinedOr` to allow `undefined` values.");
	}
};
var Objects = class extends ASTNodeImpl {
	_tag = "Objects";
	propertySignatures;
	indexSignatures;
	encodingChecks;
	constructor(propertySignatures, indexSignatures, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.propertySignatures = propertySignatures;
		this.indexSignatures = indexSignatures;
		this.encodingChecks = encodingChecks;
	}
	getParser(compile, compileField = compile) {
		const ast = this;
		const hasProperties = ast.propertySignatures.length;
		const indexCount = ast.indexSignatures.length;
		if (!hasProperties && !indexCount) return fromRefinement(ast, isNotNullish);
		let properties;
		let indexes;
		const compileMembers = () => {
			if (!properties) {
				properties = ast.propertySignatures.map((ps) => ({
					parser: compileField(ps.type),
					name: ps.name,
					type: ps.type,
					ownOnly: requiresOwnProperty(ps.name)
				}));
				indexes = indexCount ? ast.indexSignatures.map((is) => ({
					is,
					parserKey: compile(parameterFromPropertyKey(is.parameter)),
					parserValue: compileField(is.type)
				})) : void 0;
			}
			return properties;
		};
		const makeFallback = () => {
			const expectedKeys = new Set(ast.propertySignatures.map((ps) => typeof ps.name === "number" ? globalThis.String(ps.name) : ps.name));
			const finishIndex = (s, key, k2, inputValue, exitValue) => {
				if (exitValue._tag === "Failure") return wrapPropertyKeyIssue(s, ast, key, exitValue) ?? void_$1;
				const value = isSameExit(exitValue) ? inputValue : exitValue[args];
				if (k2 !== missing && value !== missing) {
					if (hasProperties && (expectedKeys.has(key) || expectedKeys.has(typeof k2 === "number" ? globalThis.String(k2) : k2))) return void_$1;
					assignProperty(s.out, k2, value);
				}
				return void_$1;
			};
			const parseIndex = (s, key, index, exitKey) => {
				if (!exitKey) {
					const eff = index.parserKey(key, s.options);
					if (!effectIsExit(eff)) return flatMap(exit(eff), (exit) => parseIndex(s, key, index, exit));
					exitKey = eff;
				}
				if (exitKey._tag === "Failure") return wrapPropertyKeyIssue(s, ast, key, exitKey) ?? void_$1;
				const k2 = isSameExit(exitKey) ? key : exitKey[args];
				const inputValue = s.input[key];
				const result = index.parserValue(inputValue, s.options);
				return effectIsExit(result) ? finishIndex(s, key, k2, inputValue, result) : flatMap(exit(result), (exit) => finishIndex(s, key, k2, inputValue, exit));
			};
			const parseStringIndex = (s, key, index) => {
				const inputValue = s.input[key];
				const result = index.parserValue(inputValue, s.options);
				return effectIsExit(result) ? finishIndex(s, key, key, inputValue, result) : flatMap(exit(result), (exit) => finishIndex(s, key, key, inputValue, exit));
			};
			const parseIndexes = indexCount ? iterateConcurrent()({
				onItem: (s, [key, index]) => index.is.parameter === string ? parseStringIndex(s, key, index) : parseIndex(s, key, index),
				step: (_s, _item, exit) => exit._tag === "Failure" ? exit : void 0
			}) : void 0;
			return fnUntracedEager(function* (input, options) {
				if (input === missing) return missing;
				if (!(typeof input === "object" && input !== null && !Array.isArray(input))) return yield* fail$4(new InvalidType(ast, input, options));
				compileMembers();
				const record = input;
				const out = {};
				const state = {
					ast,
					input: record,
					out,
					issues: void 0,
					options
				};
				const onExcessPropertyError = options.onExcessProperty === "error";
				const concurrency = options.concurrency === void 0 ? 1 : resolveConcurrency(options.concurrency);
				const indexKeys = indexCount && onExcessPropertyError ? ast.indexSignatures.map((index) => getIndexSignatureKeys(record, index.parameter, options)) : void 0;
				if (onExcessPropertyError) {
					const coveredKeys = indexKeys ? new Set(expectedKeys) : expectedKeys;
					if (indexKeys) for (const keys of indexKeys) for (const key of keys) coveredKeys.add(key);
					const inputKeys = ownEnumerableKeys(record);
					for (let i = 0; i < inputKeys.length; i++) {
						const key = inputKeys[i];
						if (!coveredKeys.has(key)) {
							const unexpected = new UnexpectedKey(ast, record[key], options);
							const failure = addIssue(state, ast, new Pointer([key], unexpected));
							if (failure) return yield* failure;
						}
					}
				}
				if (hasProperties) {
					const eff = concurrency === 1 ? parseProperties(state, properties) : parsePropertiesConcurrent(state, properties, { concurrency });
					if (eff) yield* eff;
				}
				if (indexCount && concurrency === 1) for (let i = 0; i < indexCount; i++) {
					const index = indexes[i];
					const parse = index.is.parameter === string ? parseStringIndex : parseIndex;
					const keys = indexKeys?.[i] ?? (index.is.parameter === string ? Object.keys(record) : getIndexSignatureKeys(record, index.is.parameter, options));
					for (let j = 0; j < keys.length; j++) {
						const eff = parse(state, keys[j], index);
						if (!effectIsExit(eff)) yield* eff;
						else if (eff._tag === "Failure") return yield* eff;
					}
				}
				else if (parseIndexes) {
					const keyPairs = empty$1();
					for (let i = 0; i < indexCount; i++) {
						const index = indexes[i];
						const keys = indexKeys?.[i] ?? (index.is.parameter === string ? Object.keys(record) : getIndexSignatureKeys(record, index.is.parameter, options));
						for (let j = 0; j < keys.length; j++) keyPairs.push([keys[j], index]);
					}
					const eff = parseIndexes(state, keyPairs, { concurrency });
					if (eff) yield* eff;
				}
				if (state.issues) return yield* fail$4(new Composite(ast, state.issues, input, options));
				return out;
			});
		};
		if (indexCount) return makeFallback();
		let fallback;
		const resume = (snapshot, index, pending) => {
			const property = properties[index];
			return flatMap(exit(pending), (exit) => {
				const state = {
					...snapshot,
					out: { ...snapshot.out }
				};
				const terminal = stepProperty(state, property, exit);
				if (terminal) return terminal;
				const done = () => succeed(state.out);
				const eff = parseProperties(state, properties.slice(index + 1));
				return eff ? flatMapEager(eff, done) : done();
			});
		};
		return (input, options) => {
			if (input === missing) return missingExit;
			if (options.errors === "all" || options.onExcessProperty !== void 0 || options.concurrency !== void 0 && resolveConcurrency(options.concurrency) !== 1) return (fallback ??= makeFallback())(input, options);
			if (!(typeof input === "object" && input !== null && !Array.isArray(input))) return fail$4(new InvalidType(ast, input, options));
			const props = compileMembers();
			const record = input;
			const out = {};
			const state = {
				ast,
				input: record,
				out,
				issues: void 0,
				options
			};
			try {
				for (let index = 0; index < props.length; index++) {
					const property = props[index];
					const name = property.name;
					const hasKey = property.ownOnly ? Object.hasOwn(record, name) : name in record;
					const value = hasKey ? record[name] : missing;
					const exit = property.parser(value, options);
					if (!effectIsExit(exit)) return resume(state, index, exit);
					if (isSameExit(exit)) {
						if (hasKey) assignProperty(out, name, value);
						continue;
					}
					const terminal = stepProperty(state, property, exit);
					if (terminal) return terminal;
				}
			} catch (error) {
				return die(error);
			}
			return succeed(out);
		};
	}
	recur(recur, recurParameter = recur) {
		const props = mapOrSame(this.propertySignatures, (ps) => {
			const t = recur(ps.type);
			return t === ps.type ? ps : new PropertySignature(ps.name, t);
		});
		const indexes = mapOrSame(this.indexSignatures, (is) => {
			const p = recurParameter(is.parameter);
			const t = recur(is.type);
			return p === is.parameter && t === is.type ? is : new IndexSignature(p, t);
		});
		return props === this.propertySignatures && indexes === this.indexSignatures ? this : copy(this, {
			propertySignatures: props,
			indexSignatures: indexes,
			encoding: void 0
		});
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	getExpected() {
		if (this.propertySignatures.length === 0 && this.indexSignatures.length === 0) return "object | array";
		return "object";
	}
};
function stepProperty(s, p, exit) {
	if (exit._tag === "Failure") return wrapPropertyKeyIssue(s, s.ast, p.name, exit);
	if (isSameExit(exit)) return;
	const value = exit[args];
	if (value !== missing) {
		assignProperty(s.out, p.name, value);
		return;
	}
	delete s.out[p.name];
	if (!isOptional(p.type)) return addIssue(s, s.ast, new Pointer([p.name], new MissingKey(p.type.context?.annotations)));
}
var parsePropertiesOptions = {
	onItem(s, p) {
		if (!(p.ownOnly ? Object.hasOwn(s.input, p.name) : p.name in s.input)) return p.parser(missing, s.options);
		const value = s.input[p.name];
		assignProperty(s.out, p.name, value);
		return p.parser(value, s.options);
	},
	step: stepProperty
};
var parseProperties = iterateEager()(parsePropertiesOptions);
var parsePropertiesConcurrent = iterateConcurrent()(parsePropertiesOptions);
function combineChecks(a, b) {
	if (!a) return b;
	if (!b) return a;
	return [...a, ...b];
}
function getAST(self) {
	return self.ast;
}
function union(members, options, checks) {
	return new Union$1(members.map(getAST), options, void 0, checks);
}
var toCandidate = memoizeIdempotent((ast) => {
	while (true) {
		if (isSuspend(ast)) return unknown;
		const encoding = ast.encoding;
		if (!encoding) return ast.recur?.(toCandidate, identity) ?? ast;
		if (encoding.some((link) => link.transformation._tag === "Middleware" && link.transformation.decode !== identity)) return unknown;
		ast = encoding[encoding.length - 1].to;
	}
});
function getCandidateTypes(ast) {
	switch (ast._tag) {
		case "Null": return ["null"];
		case "Undefined": return ["undefined"];
		case "String":
		case "TemplateLiteral": return ["string"];
		case "Number": return ["number"];
		case "Boolean": return ["boolean"];
		case "Symbol":
		case "UniqueSymbol": return ["symbol"];
		case "BigInt": return ["bigint"];
		case "Arrays": return ["array"];
		case "ObjectKeyword": return [
			"object",
			"array",
			"function"
		];
		case "Objects": return ast.propertySignatures.length || ast.indexSignatures.length ? ["object"] : [
			"string",
			"number",
			"boolean",
			"symbol",
			"bigint",
			"object",
			"array",
			"function"
		];
		case "Enum": return Array.from(new Set(ast.enums.map(([, v]) => typeof v)));
		case "Literal": return [typeof ast.literal];
		case "Union": return Array.from(new Set(ast.types.flatMap(getCandidateTypes)));
		default: return [
			"null",
			"undefined",
			"string",
			"number",
			"boolean",
			"symbol",
			"bigint",
			"object",
			"array",
			"function"
		];
	}
}
function collectSentinels(ast) {
	switch (ast._tag) {
		default: return [];
		case "Declaration": {
			const s = ast.annotations?.[SENTINELS_ANNOTATION_KEY];
			return Array.isArray(s) ? s : [];
		}
		case "Objects": return ast.propertySignatures.flatMap((ps) => {
			const type = ps.type;
			if (!isOptional(type)) {
				if (isLiteral(type)) return [{
					key: ps.name,
					literal: type.literal
				}];
				if (isUniqueSymbol(type)) return [{
					key: ps.name,
					literal: type.symbol
				}];
			}
			return [];
		});
		case "Arrays": return ast.elements.flatMap((e, i) => {
			if (!isOptional(e)) {
				if (isLiteral(e)) return [{
					key: i,
					literal: e.literal
				}];
				if (isUniqueSymbol(e)) return [{
					key: i,
					literal: e.symbol
				}];
			}
			return [];
		});
		case "Union": {
			if (ast.types.length === 0) return [];
			const members = ast.types.map((type) => collectSentinels(toCandidate(type)));
			return members[0].filter((s) => members.every((sentinels) => sentinels.some((o) => o.key === s.key && o.literal === s.literal)));
		}
		case "Suspend": return collectSentinels(ast.thunk());
	}
}
var candidateIndexCache = new WeakMap();
var emptyCandidates = Object.freeze([]);
var getRuntimeType = (input) => input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
var objectPrototypeKeys = new Set(Reflect.ownKeys(Object.prototype)).add("__proto__");
var requiresOwnProperty = (key) => objectPrototypeKeys.has(typeof key === "number" ? globalThis.String(key) : key);
var hasPropertySignature = (input, key) => Object.hasOwn(input, key) || key in input && !requiresOwnProperty(key);
function getCandidateIndex(types) {
	let index = candidateIndexCache.get(types);
	if (index) return index;
	let bySentinel;
	let sentinelCandidateCount = 0;
	let otherwise;
	let literalCandidates;
	let onlyLiterals = true;
	const literalOf = [];
	for (let i = 0; i < types.length; i++) {
		const a = types[i];
		const encoded = toCandidate(a);
		if (isNever(encoded)) continue;
		if (isLiteral(encoded) || isUniqueSymbol(encoded)) {
			literalCandidates ??= new Map();
			const literal = isLiteral(encoded) ? encoded.literal : encoded.symbol;
			literalOf[i] = literal;
			let arr = literalCandidates.get(literal);
			if (!arr) literalCandidates.set(literal, arr = []);
			arr.push(i);
		} else onlyLiterals = false;
		const sentinels = collectSentinels(encoded);
		if (sentinels.length) {
			bySentinel ??= new Map();
			sentinelCandidateCount++;
			for (const { key, literal } of sentinels) {
				let entry = bySentinel.get(key);
				if (!entry) bySentinel.set(key, entry = [new Map(), new Set()]);
				entry[1].add(i);
				let indexes = entry[0].get(literal);
				if (!indexes) entry[0].set(literal, indexes = new Set());
				indexes.add(i);
			}
		} else {
			otherwise ??= {};
			const candidateTypes = getCandidateTypes(encoded);
			for (const t of candidateTypes) (otherwise[t] ??= []).push(i);
		}
	}
	const fallbacks = {};
	const getFallback = (type) => fallbacks[type] ??= Object.freeze(otherwise?.[type] ?? emptyCandidates);
	if (onlyLiterals && literalCandidates) {
		literalCandidates.forEach(Object.freeze);
		index = (input) => literalCandidates.get(input) ?? emptyCandidates;
	} else if (bySentinel?.size === 1 && !otherwise) {
		const [key, [byValue]] = bySentinel.entries().next().value;
		const candidates = new Map();
		for (const [literal, indexes] of byValue) candidates.set(literal, Object.freeze(Array.from(indexes)));
		const all = Object.freeze(types.map((_, i) => i));
		index = (input, isConstructor) => {
			if (isObjectKeyword(input)) {
				const value = hasPropertySignature(input, key) ? input[key] : void 0;
				if (value !== void 0) return candidates.get(value) ?? emptyCandidates;
				if (isConstructor) return all;
			}
			return emptyCandidates;
		};
	} else if (bySentinel) {
		let commonSentinel;
		for (const entry of bySentinel) if ((!commonSentinel || entry[1][0].size > commonSentinel[1][0].size) && entry[1][1].size === sentinelCandidateCount) commonSentinel = entry;
		index = (input, isConstructor) => {
			const runtimeType = getRuntimeType(input);
			if (!isObjectKeyword(input)) return getFallback(runtimeType);
			const selected = new Set(otherwise?.[runtimeType]);
			let directKey;
			if (commonSentinel) {
				const [key, [byValue]] = commonSentinel;
				const hasKey = hasPropertySignature(input, key);
				const value = hasKey ? input[key] : void 0;
				if (hasKey && (!isConstructor || value !== void 0)) {
					const match = byValue.get(value);
					if (!match) return getFallback(runtimeType);
					for (const i of match) selected.add(i);
					directKey = key;
				}
			}
			if (directKey === void 0) for (const [key, [byValue, all]] of bySentinel) {
				const hasKey = hasPropertySignature(input, key);
				const value = hasKey ? input[key] : void 0;
				if (hasKey && (!isConstructor || value !== void 0)) {
					const match = byValue.get(value);
					if (match) for (const i of match) selected.add(i);
				} else if (isConstructor) for (const i of all) selected.add(i);
			}
			for (const [key, [byValue, all]] of bySentinel) {
				if (key === directKey) continue;
				const hasKey = hasPropertySignature(input, key);
				const value = hasKey ? input[key] : void 0;
				if (hasKey && (!isConstructor || value !== void 0)) {
					const match = byValue.get(value);
					for (const i of selected) if (all.has(i) && !match?.has(i)) selected.delete(i);
				}
			}
			return Array.from(selected).sort((a, b) => a - b);
		};
	} else index = (input) => {
		const fallback = getFallback(getRuntimeType(input));
		return literalCandidates ? fallback.filter((i) => literalOf[i] === void 0 || literalOf[i] === input) : fallback;
	};
	candidateIndexCache.set(types, index);
	return index;
}
var Union$1 = class extends ASTNodeImpl {
	_tag = "Union";
	types;
	options;
	encodingChecks;
	constructor(types, options, annotations, checks, encoding, context, encodingChecks) {
		super(annotations, checks, encoding, context);
		this.types = types;
		this.options = options;
		this.encodingChecks = encodingChecks;
	}
	getParser(compile, compileField) {
		const ast = this;
		const isConstructor = compileField !== void 0;
		const parsers = [];
		const parser = (i) => parsers[i] ??= compile(ast.types[i]);
		let index;
		return (input, options) => {
			if (input === missing) return missingExit;
			const candidates = (index ??= getCandidateIndex(ast.types))(input, isConstructor);
			if (candidates.length === 0) return fail$4(new AnyOf(ast, [], input, options));
			if (candidates.length === 1) {
				const result = parser(candidates[0])(input, options);
				if (result._tag === "Success") return result;
				return effectIsExit(result) ? failSingleUnionCandidate(ast, result.cause, input, options) : catchSingleUnionCandidate(ast, result, input, options);
			}
			return parseUnionCandidates(ast, parser, candidates, input, options);
		};
	}
	recur(recur) {
		const types = mapOrSame(this.types, recur);
		return types === this.types ? this : copy(this, {
			types,
			encoding: void 0
		});
	}
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	matchPart(s, options) {
		for (const type of this.types) {
			const out = type.matchPart(s, options);
			if (out !== void 0) return out;
		}
	}
	getExpected(getExpected) {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		if (this.types.length === 0) return "never";
		const types = this.types.map((type) => {
			const encoded = toEncoded(type);
			switch (encoded._tag) {
				case "Arrays": {
					const literals = encoded.elements.filter(isLiteral);
					if (literals.length > 0) return `${formatIsMutable(encoded.isMutable)}[ ${literals.map((e) => getExpected(e) + formatIsOptional(e.context?.isOptional)).join(", ")}, ... ]`;
					break;
				}
				case "Objects": {
					const literals = encoded.propertySignatures.filter((ps) => isLiteral(ps.type));
					if (literals.length > 0) return `{ ${literals.map((ps) => `${formatIsMutable(ps.type.context?.isMutable)}${formatPropertyKey(ps.name)}${formatIsOptional(ps.type.context?.isOptional)}: ${getExpected(ps.type)}`).join(", ")}, ... }`;
					break;
				}
			}
			return getExpected(encoded);
		});
		return Array.from(new Set(types)).join(" | ");
	}
};
function failSingleUnionCandidate(ast, cause, input, options) {
	const issue = getSchemaIssue(cause);
	if (!issue) return failCause$1(cause);
	return fail$5(new AnyOf(ast, [issue], input, options));
}
function catchSingleUnionCandidate(ast, result, input, options) {
	return catchCause(result, (cause) => failSingleUnionCandidate(ast, cause, input, options));
}
function parseUnionCandidates(ast, parser, candidates, input, options) {
	const state = {
		ast,
		parser,
		input,
		out: void 0,
		successes: ast.options?.mode === "oneOf" ? [] : void 0,
		issues: void 0,
		options
	};
	const eff = parseUnion(state, candidates);
	if (!eff) {
		if (state.out) return state.out;
		return fail$4(new AnyOf(ast, state.issues ?? [], input, options));
	}
	if (effectIsExit(eff)) return resumeUnion(eff, state);
	let first = true;
	return suspend(() => {
		if (!first) return parseUnionCandidates(ast, parser, candidates, input, options);
		first = false;
		return resumeUnion(eff, state);
	});
}
function resumeUnion(eff, state) {
	return flatMapEager(eff, (_) => {
		if (state.out) return isSameExit(state.out) ? succeed$1(state.input) : state.out;
		return fail$4(new AnyOf(state.ast, state.issues ?? [], state.input, state.options));
	});
}
var parseUnion = iterateEager()({
	onItem(s, i) {
		return s.parser(i)(s.input, s.options);
	},
	step(s, i, exit) {
		if (exit._tag === "Failure") {
			const issue = getSchemaIssue(exit.cause);
			if (issue === void 0) return exit;
			if (s.issues) s.issues.push(issue);
			else s.issues = [issue];
		} else {
			if (s.out && s.successes) {
				s.successes.push(s.ast.types[i]);
				return fail$5(new OneOf(s.ast, s.successes, s.input, s.options));
			}
			s.out = exit;
			if (s.successes) s.successes.push(s.ast.types[i]);
			else return void_$1;
		}
	}
});
var nonFiniteLiterals = new Union$1([
	new Literal$1("Infinity"),
	new Literal$1("-Infinity"),
	new Literal$1("NaN")
]);
function formatIsMutable(isMutable) {
	return isMutable ? "" : "readonly ";
}
function formatIsOptional(isOptional) {
	return isOptional ? "?" : "";
}
function memoizeThunk(thunk) {
	let ast;
	return () => ast ??= thunk();
}
var Filter = class extends Class$1 {
	_tag = "Filter";
	run;
	annotations;
	aborted;
	constructor(run, annotations = void 0, aborted = false) {
		super();
		this.run = run;
		this.annotations = annotations;
		this.aborted = aborted;
	}
	annotate(annotations) {
		return new Filter(this.run, {
			...this.annotations,
			...annotations
		}, this.aborted);
	}
	abort() {
		return new Filter(this.run, this.annotations, true);
	}
	and(other, annotations) {
		return new FilterGroup([this, other], annotations);
	}
};
var FilterGroup = class extends Class$1 {
	_tag = "FilterGroup";
	checks;
	annotations;
	constructor(checks, annotations = void 0) {
		super();
		this.checks = checks;
		this.annotations = annotations;
	}
	annotate(annotations) {
		return new FilterGroup(this.checks, {
			...this.annotations,
			...annotations
		});
	}
	and(other, annotations) {
		return new FilterGroup([this, other], annotations);
	}
};
function makeFilter$1(filter, annotations, aborted = false) {
	return new Filter((input, ast, options) => normalizeFilterOutput(ast, filter(input, ast, options), input, options), annotations, aborted);
}
function isFinite(annotations) {
	return makeFilter$1((n) => globalThis.Number.isFinite(n), {
		expected: "a finite number",
		representation: {
			id: "effect/schema/isFinite",
			payload: null
		},
		toJsonSchema: () => ({ type: "number" }),
		arbitraryConstraint: { number: "finite" },
		...annotations
	});
}
var numberToJson = new Link(new Union$1([appendChecks(number, [isFinite()]), nonFiniteLiterals]), new Transformation(Number$3(), transform$1((n) => globalThis.Number.isFinite(n) ? n : globalThis.String(n))));
function isPattern(regExp, annotations) {
	const copy = new globalThis.RegExp(regExp);
	const payload = {
		source: copy.source,
		flags: copy.flags
	};
	return makeFilter$1((s) => {
		copy.lastIndex = 0;
		return copy.test(s);
	}, {
		expected: `a string matching the RegExp ${payload.source}`,
		representation: {
			id: "effect/schema/isPattern",
			payload
		},
		toJsonSchema: () => [{}, true],
		arbitraryConstraint: { patterns: [payload] },
		...annotations
	});
}
var bodyOwners = new WeakMap();
function copy(ast, changes) {
	return Object.assign(Object.create(Object.getPrototypeOf(ast)), ast, changes);
}
function copyBody(ast, changes) {
	const out = copy(ast, changes);
	bodyOwners.set(out, getContextOwner(ast));
	return out;
}
function getContextOwner(ast) {
	const existing = bodyOwners.get(ast);
	if (existing !== void 0) return existing;
	if (ast.encoding === void 0) return ast;
	const owner = copy(ast, { encoding: void 0 });
	bodyOwners.set(ast, owner);
	return owner;
}
function replaceEncoding(ast, encoding) {
	return ast.encoding === encoding ? ast : copyBody(ast, { encoding });
}
function replaceContext(ast, context) {
	if (ast.context === context) return ast;
	const owner = getContextOwner(ast);
	if (owner.context === context && owner.encoding === ast.encoding) return owner;
	return copyBody(ast, { context });
}
function getLastEncoding(ast) {
	return ast.encoding ? getLastEncoding(ast.encoding[ast.encoding.length - 1].to) : ast;
}
function annotate(ast, annotations) {
	if (ast.checks) return replaceChecks(ast, mapLast(ast.checks, (check) => check.annotate(annotations)));
	return copy(ast, { annotations: {
		...ast.annotations,
		...annotations
	} });
}
function replaceChecks(ast, checks) {
	if (ast._tag === "Suspend" && checks) throw new Error("Cannot add checks to Suspend");
	if (ast.checks === checks) return ast;
	return copy(ast, { checks });
}
function appendChecks(ast, checks) {
	return replaceChecks(ast, combineChecks(ast.checks, checks));
}
function mapLink(link, f) {
	const to = f(link.to);
	return to === link.to ? link : new Link(to, link.transformation);
}
function mapLast(items, f) {
	const last = items[items.length - 1];
	const out = f(last);
	if (last === out) return items;
	const copy = [...items];
	copy[copy.length - 1] = out;
	return copy;
}
function updateLastLink(encoding, f) {
	return mapLast(encoding, (link) => mapLink(link, f));
}
function applyToSelfOrLastLinkEncodingIdempotent(f, options) {
	function out(ast) {
		if (ast.encoding) {
			const last = ast.encoding[ast.encoding.length - 1];
			return options?.stopAt?.(last) ? ast : replaceEncoding(ast, updateLastLink(ast.encoding, out));
		}
		return f(ast);
	}
	return memoizeIdempotent(out);
}
function appendTransformation(from, transformation, to) {
	const link = new Link(from, transformation);
	return replaceEncoding(to, to.encoding ? [...to.encoding, link] : [link]);
}
function mapOrSame(as, f) {
	let out;
	for (let i = 0; i < as.length; i++) {
		const a = as[i];
		const fa = f(a);
		if (out) out[i] = fa;
		else if (fa !== a) {
			out = new Array(as.length);
			for (let j = 0; j < i; j++) out[j] = as[j];
			out[i] = fa;
		}
	}
	return out ?? as;
}
function updateContext(ast, optional = isOptional(ast), mutable = isMutable(ast), constructorDefault = ast.context?.constructorDefault, annotations = ast.context?.annotations) {
	return replaceContext(ast, new Context(optional, mutable, constructorDefault, annotations));
}
function annotateKey(ast, annotations) {
	return updateContext(ast, void 0, void 0, void 0, ast.context ? {
		...ast.context.annotations,
		...annotations
	} : annotations);
}
function decodeTo$1(from, to, transformation) {
	return appendTransformation(from, transformation, to);
}
function parseParameter(ast) {
	const literals = [];
	const parameters = [];
	function addLiteral(literal) {
		if (!literals.includes(literal)) literals.push(literal);
	}
	function go(ast) {
		switch (ast._tag) {
			case "Literal":
				if (isPropertyKey(ast.literal)) addLiteral(ast.literal);
				return;
			case "UniqueSymbol":
				addLiteral(ast.symbol);
				return;
			case "Enum":
				for (const [, value] of ast.enums) addLiteral(value);
				return;
			case "Never": return;
			case "Union":
				for (let i = 0; i < ast.types.length; i++) go(ast.types[i]);
				return;
			default: parameters.push(ast);
		}
	}
	go(ast);
	return {
		literals,
		parameters
	};
}
function record(key, value) {
	const { literals, parameters: indexSignatures } = parseParameter(key);
	return new Objects(literals.map((literal) => new PropertySignature(literal, value)), indexSignatures.map((parameter) => new IndexSignature(parameter, value)));
}
function isOptional(ast) {
	return ast.context?.isOptional ?? false;
}
function isMutable(ast) {
	return ast.context?.isMutable ?? false;
}
function isStructuralCheck(check) {
	return check.annotations?.["~structural"] === true || check._tag === "FilterGroup" && check.checks.every(isStructuralCheck);
}
function extractStructuralChecks(checks) {
	function extract(check) {
		if (isStructuralCheck(check)) return [check];
		return check._tag === "FilterGroup" ? check.checks.flatMap(extract) : [];
	}
	const out = checks.flatMap(extract);
	return isArrayNonEmpty(out) ? out : void 0;
}
function everyNode(root, predicate, proven) {
	const nodes = new Set([root]);
	for (const ast of nodes) {
		if (proven?.has(ast)) continue;
		if (!predicate(ast)) return false;
		if (!isSuspend(ast) && "recur" in ast) ast.recur(visit);
	}
	if (proven) for (const ast of nodes) proven.add(ast);
	return true;
	function visit(child) {
		nodes.add(child);
		return child;
	}
}
var preservesShape = new WeakSet();
function projectChecks(ast, checks) {
	const structural = isArrays(ast) || isObjects(ast) || isDeclaration(ast) && ast.typeParameters.length > 0;
	if (structural && checks.every(isStructuralCheck) || everyNode(ast, (node) => !node.encoding && !isSuspend(node), preservesShape)) return checks;
	if (structural) return extractStructuralChecks(checks);
}
function hasDirectionalParser(ast) {
	return isDeclaration(ast) && ast.encodingRun !== void 0 && ast.encodingRun !== ast.run;
}
function canReuse(root, edge) {
	function same(ast) {
		if (isSuspend(ast)) return ast.thunk === edge;
		return !hasDirectionalParser(ast) && !("encodingChecks" in ast && ast.checks && projectChecks(ast, ast.checks) !== ast.checks);
	}
	return everyNode(root, same);
}
var types = new WeakMap();
var reversed = new WeakMap();
var encoded = new WeakSet();
var reprojected = new WeakSet();
var flippedFrom = new WeakMap();
var flippedThunks = new WeakMap();
var toType = (ast) => flippedFrom.has(ast) ? toFlippedType(ast) : stripEncoding(ast);
var toFlippedType = memoize((ast) => {
	const source = flippedFrom.get(ast);
	if (source && encoded.has(source)) return source;
	const out = stripEncoding(ast);
	if (source) encoded.add(out);
	return out;
});
function stripEncoding(ast) {
	const cached = types.get(ast);
	if (cached) return cached;
	const source = flippedFrom.get(ast);
	const wasProjected = source && types.get(source) === source;
	const out = source && reversed.get(source) || projectType(ast);
	if (wasProjected) reversed.set(source, out);
	types.set(ast, out);
	if (out !== ast) types.set(out, out);
	return out;
}
function projectOwner(ast, project) {
	const owner = getContextOwner(ast);
	if (owner !== ast) {
		const out = project(owner);
		return out === owner && !ast.encoding ? ast : replaceContext(out, ast.context);
	}
}
function projectType(ast) {
	const owned = projectOwner(ast, stripEncoding);
	if (owned) return owned;
	if (isSuspend(ast)) return flippedThunks.get(ast.thunk)?.project(ast) ?? ast.recur(stripEncoding);
	const type = "recur" in ast ? ast.recur(stripEncoding) : ast;
	if ("encodingChecks" in type && type.encodingChecks) return copy(type, {
		encodingChecks: void 0,
		checks: combineChecks(projectChecks(ast, type.encodingChecks), type.checks)
	});
	return type === ast && hasDirectionalParser(type) && flippedFrom.has(ast) ? copy(type, {}) : type;
}
var toEncoded = (ast) => toType(flip(ast));
function flipEncoding(ast, encoding) {
	let from = replaceEncoding(ast, void 0);
	const reversed = encoding.map((link) => {
		const out = new Link(flip(from), link.transformation.flip());
		from = link.to;
		return out;
	}).reverse();
	const to = flip(from);
	return replaceEncoding(to, to.encoding ? [...to.encoding, ...reversed] : reversed);
}
var flip = memoize((ast) => {
	const out = flipAST(ast);
	if (out !== ast) flippedFrom.set(out, ast);
	return out;
});
function flipAST(ast) {
	if (ast.encoding) return flipEncoding(ast, ast.encoding);
	const owned = projectOwner(ast, flip);
	if (owned) return owned;
	if (isSuspend(ast)) {
		const previous = flippedThunks.get(ast.thunk);
		if (previous) return copy(ast, { thunk: previous.source.thunk });
		const flipped = ast.recur(flip);
		flippedThunks.set(flipped.thunk, {
			source: ast,
			project(node) {
				const thunk = memoizeThunk(() => reverseBody(ast.thunk(), thunk));
				return copy(node, { thunk });
			}
		});
		return flipped;
	}
	return "flip" in ast ? ast.flip(flip) : ast;
}
function reverseBody(body, edge) {
	if (types.get(body) !== body) return stripEncoding(flip(body));
	const existing = reversed.get(body);
	if (existing) return existing;
	if (canReuse(body, edge)) {
		reversed.set(body, body);
		return body;
	}
	const out = stripEncoding(flip(body));
	if (reprojected.has(body) && !reversed.has(out)) reversed.set(out, body);
	reprojected.add(out);
	return out;
}
function fromConst(ast, value) {
	const succeed$7 = value === 0 ? sameExit : succeed(value);
	return (input, options) => {
		if (input === missing) return missingExit;
		if (input === value) return succeed$7;
		return fail$4(new InvalidType(ast, input, options));
	};
}
var refinements = new WeakMap();
function fromRefinement(ast, refinement) {
	const parser = (input, options) => {
		if (input === missing) return missingExit;
		if (refinement(input)) return sameExit;
		return fail$4(new InvalidType(ast, input, options));
	};
	refinements.set(parser, refinement);
	return parser;
}
var parameterFromPropertyKey = applyToSelfOrLastLinkEncodingIdempotent((ast) => {
	switch (ast._tag) {
		default: return ast;
		case "Number": return ast.toCodecStringTree();
		case "Union": return ast.recur(parameterFromPropertyKey);
	}
});
var isStringFiniteRegExp = new globalThis.RegExp(`^${FINITE_PATTERN}$`);
var isStringNumberRegExp = new globalThis.RegExp(`^(?:${FINITE_PATTERN}|Infinity|-Infinity|NaN)$`);
function isStringFinite(annotations) {
	return isPattern(isStringFiniteRegExp, {
		expected: "a string representing a finite number",
		representation: {
			id: "effect/schema/isStringFinite",
			payload: null
		},
		toJsonSchema: () => ({ pattern: isStringFiniteRegExp.source }),
		...annotations
	});
}
var finiteString = appendChecks(string, [isStringFinite()]);
var finiteToString = new Link(finiteString, numberFromString);
var numberToString = new Link(new Union$1([finiteString, nonFiniteLiterals]), numberFromString);
function collectIssues(checks, value, issues, ast, options) {
	for (let i = 0; i < checks.length; i++) {
		const check = checks[i];
		if (check._tag === "FilterGroup") {
			issues = collectIssues(check.checks, value, issues, ast, options);
			if (issues && (options.errors !== "all" || issues[issues.length - 1].filter.aborted)) return issues;
		} else {
			const issue = check.run(value, ast, options);
			if (issue) {
				const filter = new Filter$1(check, issue, value, options);
				if (issues) issues.push(filter);
				else issues = [filter];
				if (options.errors !== "all" || check.aborted) return issues;
			}
		}
	}
	return issues;
}
function getConstructorDescriptor(ast) {
	if (!isDeclaration(ast)) return void 0;
	const getDescriptor = ast.annotations?.[CONSTRUCTOR_ANNOTATION_KEY];
	return isFunction(getDescriptor) ? getDescriptor(ast.typeParameters) : void 0;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/interpreter.js
var flatMapTransformation = (result, current, f) => isSameExit(result) ? f(current) : flatMapEager(result, f);
function compileTransformation(transformation) {
	const apply = compileTransformationUnsafe(transformation);
	return (result, current, options) => {
		try {
			return apply(result, current, options);
		} catch (error) {
			return die(error);
		}
	};
}
function compileTransformationUnsafe(transformation) {
	if (transformation._tag === "Middleware") return (result, current, options) => {
		return fromOptionalEffect(isSameExit(result) ? transformation.decode(succeed(toOption(current)), options) : transformation.decode(mapEager(result, toOption), options));
	};
	const getter = transformation.decode;
	switch (getter._tag) {
		case "Passthrough": return (result, current) => isSameExit(result) ? succeed(current) : result;
		case "Transform": {
			const transform = (value) => value === missing ? missingExit : succeed(getter.transform(value));
			return (result, current) => flatMapTransformation(result, current, transform);
		}
		case "TransformOptional": {
			const transform = (value) => fromOptionExit(getter.transform(toOption(value)));
			return (result, current) => flatMapTransformation(result, current, transform);
		}
		case "TransformEffect": return (result, current, options) => flatMapTransformation(result, current, (value) => value === missing ? missingExit : getter.transform(value, options));
		case "TransformOptionalEffect": return (result, current, options) => flatMapTransformation(result, current, (value) => fromOptionalEffect(getter.transform(toOption(value), options)));
	}
}
var fromOptionalEffect = (effect) => flatMapEager(effect, fromOptionExit);
var wrapEncoding = (ast, input, options, effect) => catchCause(effect, (cause) => failCauseSync(() => map(cause, (issue) => new Encoding(ast, issue, input, options))));
function makeConstructorParser(descriptor, compile) {
	const transform = compileTransformation(descriptor.link.transformation);
	let sourceParser;
	return (input, options) => {
		if (input === missing) return missingExit;
		if (descriptor.isConstructed(input)) return sameExit;
		const result = (sourceParser ??= compile(descriptor.link.to))(input, options);
		return transform(result, input, options);
	};
}
function withDefault(ast, parser) {
	const defaultValue = ast.context.constructorDefault;
	return (input, options) => {
		if (input !== missing && input !== void 0) return parser(input, options);
		const result = defaultValue;
		if (effectIsExit(result) && result._tag === "Success") {
			const local = parser(result[args], options);
			return isSameExit(local) ? result : local;
		}
		return flatMapEager(wrapEncoding(ast, input, options, result), (value) => {
			const local = parser(value, options);
			return isSameExit(local) ? succeed(value) : local;
		});
	};
}
function compileField(ast, compile) {
	const parser = compile(ast);
	return ast.context?.constructorDefault === void 0 ? parser : withDefault(ast, parser);
}
function compile(ast, compile, compileField, base, specialize) {
	if (ast._tag === "Declaration") for (const parameter of ast.typeParameters) compile(parameter);
	const descriptor = compileField ? getConstructorDescriptor(ast) : void 0;
	const parser = descriptor ? makeConstructorParser(descriptor, compile) : base ?? ast.getParser(compile, compileField);
	const checks = ast.checks;
	const links = ast.encoding;
	const transformations = links?.map((link) => compileTransformation(link.transformation));
	const encodingChecks = ast.encodingChecks;
	if (!links && !checks && !encodingChecks) return parser;
	let encodingParsers;
	const parseChecks = (input, options) => {
		let result = parser(input, options);
		try {
			if (encodingChecks && !options.disableChecks) {
				if (effectIsExit(result)) {
					if (result._tag === "Success") {
						const output = isSameExit(result) ? input : result[args];
						if (input !== missing && output !== missing) {
							const issues = collectIssues(encodingChecks, input, void 0, ast, options);
							if (issues) result = fail$4(new Composite(ast, issues, input, options));
						}
					}
				} else result = flatMap(result, (value) => {
					if (input !== missing && value !== missing) {
						const issues = collectIssues(encodingChecks, input, void 0, ast, options);
						if (issues) return fail$4(new Composite(ast, issues, input, options));
					}
					return succeed$1(value);
				});
			}
			if (checks && !options.disableChecks) {
				if (effectIsExit(result)) {
					if (result._tag === "Success") {
						const value = isSameExit(result) ? input : result[args];
						if (value === missing) return result;
						const issues = collectIssues(checks, value, void 0, ast, options);
						if (issues) result = fail$4(new Composite(ast, issues, value, options));
					}
				} else result = flatMap(result, (value) => {
					if (value !== missing) {
						const issues = collectIssues(checks, value, void 0, ast, options);
						if (issues) return fail$4(new Composite(ast, issues, value, options));
					}
					return succeed$1(value);
				});
			}
			return result;
		} catch (error) {
			return die(error);
		}
	};
	const parseLocal = specialize === void 0 ? parseChecks : specialize(parseChecks);
	if (!links) return parseLocal;
	return (input, options) => {
		const parsers = encodingParsers ??= links.map((link) => compile(link.to));
		let current = input;
		let result = parsers[parsers.length - 1](input, options);
		for (let i = links.length - 1; i >= 0; i--) {
			result = transformations[i](result, current, options);
			if (i !== 0) {
				const next = parsers[i - 1];
				if (result._tag === "Success") {
					current = result[args];
					result = next(current, options);
				} else result = flatMapEager(result, (value) => {
					const nextResult = next(value, options);
					return isSameExit(nextResult) ? succeed(value) : nextResult;
				});
			}
		}
		if (result._tag === "Success") {
			const value = result[args];
			const local = parseLocal(value, options);
			return isSameExit(local) ? result : local;
		}
		result = wrapEncoding(ast, input, options, result);
		return flatMapEager(result, (value) => {
			const local = parseLocal(value, options);
			return isSameExit(local) ? succeed(value) : local;
		});
	};
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/compilerRegistry.js
var invalid = Symbol();
var cache = new WeakMap();
var compiler;
var compilerAdaptersEnabled = false;
var decodeChild = (ast) => compilerAdaptersEnabled ? lazyParser(resolve$1, ast, "parser") : resolve$1(ast).parser;
var makeChild = (ast) => compilerAdaptersEnabled ? lazyParser(resolve$1, ast, "makeEffect") : resolve$1(ast).makeEffect;
var makeField = (ast) => compileField(ast, makeChild);
var InterpretedEntry = class {
	ast;
	constructor(ast) {
		this.ast = ast;
	}
	get decodeEffect() {
		return this.cachedDecodeEffect ??= compile(this.ast, decodeChild);
	}
	get parser() {
		return this.decodeEffect;
	}
	get makeEffect() {
		return this.cachedMakeEffect ??= compile(this.ast, makeChild, makeField);
	}
};
var CompilerEntry = class extends InterpretedEntry {
	compiled;
	resolve;
	constructor(ast, compiled, resolve) {
		super(ast);
		this.compiled = compiled;
		this.resolve = resolve;
	}
	save(key, value) {
		Object.defineProperty(this, key, { value });
		return value;
	}
	operation(key) {
		const compiled = this.compiled;
		return typeof compiled === "function" ? compiled(this.ast, this.resolve, key) : compiled?.[key];
	}
	get is() {
		return this.save("is", this.operation("is"));
	}
	get decode() {
		return this.save("decode", this.operation("decode"));
	}
	get make() {
		return this.save("make", this.operation("make"));
	}
	get compiledMakeEffect() {
		return this.save("compiledMakeEffect", this.operation("makeEffect"));
	}
	get decodeEffect() {
		return this.save("decodeEffect", this.operation("decodeEffect") ?? compile(this.ast, (ast) => lazyParser(this.resolve, ast, "parser")));
	}
	get parser() {
		const decode = this.decode;
		return decode === void 0 ? this.decodeEffect : this.save("parser", withDecode(decode, () => this.decodeEffect));
	}
	get makeEffect() {
		const makeEffect = this.compiledMakeEffect;
		if (makeEffect !== void 0) return this.save("makeEffect", makeEffect);
		const child = (ast) => lazyParser(this.resolve, ast, "makeEffect");
		return this.save("makeEffect", compile(this.ast, child, (ast) => compileField(ast, child)));
	}
};
function withDecode(fastDecode, decodeEffect) {
	let detailed;
	return (input, options) => {
		if (input !== missing) try {
			const value = fastDecode(input, options);
			if (value !== invalid) return value === input ? sameExit : succeed(value);
		} catch (error) {
			return die(error);
		}
		return (detailed ??= decodeEffect())(input, options);
	};
}
function lazyParser(resolve, ast, operation) {
	const entry = resolve(ast);
	if (entry.compiled === void 0 || Object.hasOwn(entry, operation)) return entry[operation];
	let parser;
	return (input, options) => (parser ??= entry[operation])(input, options);
}
function resolve$1(ast) {
	const cached = cache.get(ast);
	if (cached !== void 0) return cached;
	const entry = compiler === void 0 ? new InterpretedEntry(ast) : new CompilerEntry(ast, compiler(ast, resolve$1), resolve$1);
	cache.set(ast, entry);
	return entry;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaParser.js
function makeEffect(schema) {
	const ast = schema.ast;
	let entry;
	return (input, options) => constructEffect(entry ??= resolve$1(toType(ast)), input, constructorParseOptions(options));
}
function makeOption(schema) {
	const parser = makeEffect(schema);
	return (input, options) => exitToOption(runSyncExit(parser(input, options)));
}
function make$3(schema) {
	return makeConstructorSync(toType(schema.ast));
}
function decodeUnknownEffect(schema, options) {
	return withParseOptions(run(schema.ast), options);
}
function decodeUnknownOption$1(schema, options) {
	return asOption(decodeUnknownEffect(schema, options));
}
function withParseOptions(parse, options) {
	return options === void 0 ? parse : (input, overrides) => parse(input, overrides ? {
		...options,
		...overrides
	} : options);
}
var getValue = (value) => {
	if (value === missing) return fail$4(new InvalidValue());
	return succeed$1(value);
};
function run(ast) {
	return runWithCompiler(normalCompiler, ast);
}
function parserResult(result, input) {
	if (isSameExit(result)) return succeed$1(input);
	if (!effectIsExit(result)) return flatMapEager(result, getValue);
	return result["~effect/Effect/args"] === missing ? getValue(missing) : result;
}
function runWithCompiler(compiler, ast) {
	let parser;
	return (input, options) => {
		return parserResult((parser ??= compiler(ast))(input, options ?? defaultParseOptions), input);
	};
}
function asExit(parser) {
	return (input, options) => runSyncExit(parser(input, options));
}
function asOption(parser) {
	const parserExit = asExit(parser);
	return (input, options) => {
		const exit = parserExit(input, options);
		if (isSuccess(exit)) return some(exit.value);
		getSchemaIssueOrThrow(exit.cause, "Option adapter can only return none for schema issues");
		return none();
	};
}
function exitToOption(exit) {
	if (isSuccess(exit)) return some(exit.value);
	getSchemaIssueOrThrow(exit.cause, "Option adapter can only return none for schema issues");
	return none();
}
function runSync(effect, message) {
	const exit = runSyncExit(effect);
	if (isSuccess(exit)) return exit.value;
	const issue = getSchemaIssueOrThrow(exit.cause, message);
	throw new Error("Schema validation failed", { cause: issue });
}
var constructorDefectMessage = "Constructor adapter can only throw schema issues";
function throwConstructorDefect(error) {
	throw new Error(constructorDefectMessage, { cause: die$1(error) });
}
function makeConstructorSync(ast) {
	let entry;
	return (input, options) => constructSync(entry ??= resolve$1(ast), input, options);
}
function constructorParseOptions(options) {
	return options?.disableChecks ? {
		...options.parseOptions,
		disableChecks: true
	} : options?.parseOptions ?? defaultParseOptions;
}
function constructEffect(entry, input, options) {
	return parserResult(entry.makeEffect(input, options), input);
}
function constructSync(entry, input, options) {
	const parseOptions = constructorParseOptions(options);
	const make = compilerAdaptersEnabled ? entry.make : void 0;
	if (make !== void 0 && input !== missing) {
		let output;
		try {
			output = make(input, parseOptions);
		} catch (error) {
			throwConstructorDefect(error);
		}
		if (output !== invalid && output !== missing) return output;
	}
	return runSync(constructEffect(entry, input, parseOptions), constructorDefectMessage);
}
var normalCompiler = (ast) => resolve$1(ast).parser;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/make.js
var TypeId$8 = "~effect/Schema/Schema";
var RebuildOptions = Symbol();
var SchemaProto = {
	[TypeId$8]: TypeId$8,
	get make() {
		const value = make$3(this);
		Object.defineProperty(this, "make", {
			value,
			enumerable: true
		});
		return value;
	},
	get makeEffect() {
		const value = makeEffect(this);
		Object.defineProperty(this, "makeEffect", {
			value,
			enumerable: true
		});
		return value;
	},
	get makeOption() {
		const value = makeOption(this);
		Object.defineProperty(this, "makeOption", {
			value,
			enumerable: true
		});
		return value;
	},
	pipe() {
		return pipeArguments(this, arguments);
	},
	annotate(annotations) {
		return this.rebuild(annotate(this.ast, annotations));
	},
	annotateKey(annotations) {
		return this.rebuild(annotateKey(this.ast, annotations));
	},
	check(...checks) {
		return this.rebuild(appendChecks(this.ast, checks));
	},
	rebuild(ast) {
		return make$2(ast, this[RebuildOptions]);
	}
};
function make$2(ast, options) {
	function Schema() {}
	const self = Object.setPrototypeOf(Schema, SchemaProto);
	if (options && (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__"))) Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }));
	else Object.assign(self, options);
	self[RebuildOptions] = options;
	self.ast = ast;
	return self;
}
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
var decodeUnknownOption = decodeUnknownOption$1;
var make$1 = make$2;
function Literal(literal) {
	const out = make$1(new Literal$1(literal), {
		literal,
		transform(to) {
			return out.pipe(decodeTo(Literal(to), {
				decode: transform$1(() => to),
				encode: transform$1(() => literal)
			}));
		}
	});
	return out;
}
var Unknown = make$1(unknown);
var String$1 = make$1(string);
function Record(key, value) {
	return make$1(record(key.ast, value.ast), {
		key,
		value
	});
}
function makeUnion(ast, members) {
	return make$1(ast, {
		members,
		mapMembers(f, options) {
			const members = f(this.members);
			return makeUnion(union(members, this.ast.options, options?.unsafePreserveChecks ? this.ast.checks : void 0), members);
		}
	});
}
function Union(members, options) {
	return makeUnion(union(members, options, void 0), members);
}
function Literals(literals) {
	const members = literals.map(Literal);
	return make$1(union(members, void 0, void 0), {
		literals,
		members,
		mapMembers(f) {
			return Union(f(this.members));
		},
		pick(literals) {
			return Literals(literals);
		},
		transform(to) {
			return Union(members.map((member, index) => member.transform(to[index])));
		}
	});
}
function decodeTo(to, transformation) {
	return (from) => {
		return make$1(decodeTo$1(from.ast, to.ast, transformation ? makeTransformation(transformation) : passthrough()), {
			from,
			to
		});
	};
}
globalThis.RegExp;
globalThis.URL;
var JsonString = String$1.annotate({ expected: "a string that will be decoded as JSON" });
function fromJsonString(schema, options) {
	return JsonString.pipe(decodeTo(schema, fromJsonString$1(options)));
}
globalThis.File;
globalThis.URLSearchParams;
globalThis.Uint8Array;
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
var fromTransform$1 = (transform) => {
	const self = Object.create(ChannelProto);
	self.transform = (upstream, scope) => catchCause(transform(upstream, scope), (cause) => succeed$1(failCause(cause)));
	return self;
};
var fromPull = (effect) => fromTransform$1((_, __) => effect);
var fail$2 = (error) => fromPull(succeed$1(fail$4(error)));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/PlatformError.js
var TypeId$4 = "~effect/PlatformError";
var BadArgument = class extends TaggedError("BadArgument") {
	get message() {
		return `${this.module}.${this.method}${this.description ? `: ${this.description}` : ""}`;
	}
};
var SystemError = class extends Error$1 {
	get message() {
		return `${this._tag}: ${this.module}.${this.method}${this.pathOrDescriptor !== void 0 ? ` (${this.pathOrDescriptor})` : ""}${this.description ? `: ${this.description}` : ""}`;
	}
};
var PlatformError = class extends TaggedError("PlatformError") {
	constructor(reason) {
		if ("cause" in reason) super({
			reason,
			cause: reason.cause
		});
		else super({ reason });
	}
	[TypeId$4] = TypeId$4;
	get message() {
		return this.reason.message;
	}
};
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
var fromTransform = (transform) => {
	const self = Object.create(SinkProto);
	self.transform = transform;
	return self;
};
var fromEffectEnd = (effect) => fromTransform(() => effect);
var fail$1 = (e) => fromEffectEnd(fail$4(e));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Stream.js
var fromChannel = fromChannel$1;
var fail = (error) => fromChannel(fail$2(error));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/FileSystem.js
var TypeId$1 = "~effect/FileSystem";
var FileSystem = Service("effect/FileSystem");
var notFound = (method, path) => systemError({
	module: "FileSystem",
	method,
	_tag: "NotFound",
	description: "No such file or directory",
	pathOrDescriptor: path
});
var makeNoop = (fileSystem) => FileSystem.of({
	[TypeId$1]: TypeId$1,
	access(path) {
		return fail$4(notFound("access", path));
	},
	chmod(path) {
		return fail$4(notFound("chmod", path));
	},
	chown(path) {
		return fail$4(notFound("chown", path));
	},
	copy(path) {
		return fail$4(notFound("copy", path));
	},
	copyFile(path) {
		return fail$4(notFound("copyFile", path));
	},
	glob(_, options) {
		return fail$4(notFound("glob", options?.root ?? "."));
	},
	exists() {
		return succeed$1(false);
	},
	link(path) {
		return fail$4(notFound("link", path));
	},
	lstat(path) {
		return fail$4(notFound("lstat", path));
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
		return fail$4(notFound("open", path));
	},
	readDirectory(path) {
		return fail$4(notFound("readDirectory", path));
	},
	readDirectoryEntries(path) {
		return fail$4(notFound("readDirectoryEntries", path));
	},
	readFile(path) {
		return fail$4(notFound("readFile", path));
	},
	readFileString(path) {
		return fail$4(notFound("readFileString", path));
	},
	readLink(path) {
		return fail$4(notFound("readLink", path));
	},
	realPath(path) {
		return fail$4(notFound("realPath", path));
	},
	remove() {
		return void_;
	},
	rename(oldPath) {
		return fail$4(notFound("rename", oldPath));
	},
	sink(path) {
		return fail$1(notFound("sink", path));
	},
	stat(path) {
		return fail$4(notFound("stat", path));
	},
	stream(path) {
		return fail(notFound("stream", path));
	},
	symlink(fromPath) {
		return fail$4(notFound("symlink", fromPath));
	},
	truncate(path) {
		return fail$4(notFound("truncate", path));
	},
	utimes(path) {
		return fail$4(notFound("utimes", path));
	},
	watch(path) {
		return fail(notFound("watch", path));
	},
	writeFile(path) {
		return fail$4(notFound("writeFile", path));
	},
	writeFileString(path) {
		return fail$4(notFound("writeFileString", path));
	},
	...fileSystem
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Path.js
var TypeId = "~effect/Path";
var Path = Service("effect/Path");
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
	if (url.protocol !== "file:") return fail$4(new BadArgument({
		module: "Path",
		method: "fromFileUrl",
		description: "URL must be of scheme file"
	}));
	else if (url.hostname !== "") return fail$4(new BadArgument({
		module: "Path",
		method: "fromFileUrl",
		description: "Invalid file URL host"
	}));
	const pathname = url.pathname;
	for (let n = 0; n < pathname.length; n++) if (pathname[n] === "%") {
		const third = pathname.codePointAt(n + 2) | 32;
		if (pathname[n + 1] === "2" && third === 102) return fail$4(new BadArgument({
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
	return succeed$1(outURL);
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
var posixImpl = make({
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
var layer = succeed$2(Path)(posixImpl);
decodeUnknownOption(fromJsonString(Unknown));
Literals([
	"auto",
	"atif_jsonl",
	"atif_json",
	"claude_jsonl",
	"codex_jsonl",
	"antigravity_jsonl",
	"openagents_json",
	"messages_json"
]);
decodeUnknownOption(fromJsonString(Record(String$1, Unknown)));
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
mergeAll(succeed$2(FileSystem, makeNoop({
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
var JsonRecordSchema = fromJsonString(Record(String$1, Unknown));
var JsonUnknownSchema$1 = fromJsonString(Unknown);
decodeUnknownOption(JsonRecordSchema);
decodeUnknownOption(JsonUnknownSchema$1);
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
mergeAll(succeed$2(FileSystem, makeNoop({
	exists: (p) => sync(() => syncStatOrNull(p) !== null),
	realPath: (p) => try_({
		try: () => node_fs.default.realpathSync(p),
		catch: (c) => toSyncFsError("realPath", p, c)
	}),
	stat: (p) => suspend(() => {
		const st = syncStatOrNull(p);
		if (!st) return fail$4(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)));
		return succeed$1({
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
var DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ ";
var DESKTOP_CHATS_CAPABILITY = "chats_read";
decodeUnknownOption(fromJsonString(Unknown));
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
