#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone desktop-host-bridge daemon from strict TypeScript source, #14322).
import nodePath from "node:path";
import fsp from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import http from "node:http";
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Pipeable.js
var pipeArguments = (self, args) => {
	let ret = self;
	for (let i = 0; i < args.length; i++) ret = args[i](ret);
	return ret;
};
var Prototype$1 = { pipe() {
	return pipeArguments(this, arguments);
} };
var Class$2 = function() {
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
var constTrue = constant(true);
var constFalse = constant(false);
var constUndefined = constant(void 0);
var constVoid = constUndefined;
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
	h = Math.imul(h, 0x85ebca6b);
	h ^= h >>> 13;
	h = Math.imul(h, 0xc2b2ae35);
	return h ^ h >>> 16;
};
var combine$1 = (self, b) => mix(Math.imul(self, 0x9e3779b1) + Math.imul(b, 0x85ebca6b));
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
				if (byReferenceInstances.has(self)) return random$1(self);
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
					else if (typeof self === "function") h = random$1(self);
					else if (kind >= 7) {
						const bytes = toBytes(self, kind);
						h = bytes === void 0 ? random$1(self) : hashIndexed(bytes);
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
var random$1 = (self) => {
	let h = randomHashCache.get(self);
	if (h === void 0) randomHashCache.set(self, h = optimize(Math.random() * 4294967296 | 0));
	return h;
};
var combine = dual(2, combine$1);
var optimize = (n) => n & 0xbfffffff | n >>> 1 & 0x40000000;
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
var asEquivalence = () => equals$1;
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
function isBoolean(input) {
	return typeof input === "boolean";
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
var isTagged = dual(2, (self, tag) => hasProperty(self, "_tag") && self["_tag"] === tag);
function isIterable(input) {
	return hasProperty(input, Symbol.iterator) || isString$1(input);
}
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
function formatPath(path) {
	return path.map((key) => `[${formatPropertyKey(key)}]`).join("");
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
function formatJson(input, options) {
	const ancestors = [];
	let sources;
	return JSON.stringify(input, function(key, value) {
		const original = Object.getOwnPropertyDescriptor(sources?.get(this) ?? this, key)?.value;
		const redacted = hasProperty$1(original, symbolRedactable) ? redact$2(original) : redact$2(value);
		if (typeof redacted === "bigint") return format$1(redacted);
		if (typeof redacted !== "object" || redacted === null) return redacted;
		const current = redacted instanceof Error && !hasProperty$1(redacted, "toJSON") ? {
			...redacted,
			name: redacted.name,
			message: redacted.message
		} : redacted;
		while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
		if (ancestors.includes(redacted)) return;
		ancestors.push(redacted);
		if (current !== redacted) ancestors.push(current);
		if (!hasGetter(current) || isJsonPrimitiveWrapper(current)) return current;
		const view = redactingView(current);
		(sources ??= new WeakMap()).set(view, current);
		ancestors.push(view);
		return view;
	}, options?.space) ?? "null";
}
var lookupGetter = Object.prototype.__lookupGetter__;
function hasGetter(object) {
	const keys = Object.getOwnPropertyNames(object);
	for (let i = 0; i < keys.length; i++) if ((lookupGetter !== void 0 ? lookupGetter.call(object, keys[i]) : Object.getOwnPropertyDescriptor(object, keys[i])?.get) !== void 0) return true;
	return false;
}
function redactingView(object) {
	const view = Array.isArray(object) ? [] : {};
	const keys = Array.isArray(object) ? Array.from({ length: object.length }, (_, i) => String(i)) : Object.keys(object);
	for (const key of keys) Object.defineProperty(view, key, {
		enumerable: true,
		get: () => {
			const value = Reflect.get(object, key);
			return Object.getOwnPropertyDescriptor(object, key)?.get !== void 0 ? redact$2(value) : value;
		}
	});
	return view;
}
function isJsonPrimitiveWrapper(object) {
	for (const valueOf of [
		Number.prototype.valueOf,
		Boolean.prototype.valueOf,
		String.prototype.valueOf
	]) try {
		Reflect.apply(valueOf, object, []);
		return true;
	} catch {}
	return false;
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
var toStringUnknown = (u, whitespace = 2) => {
	if (typeof u === "string") return u;
	try {
		return typeof u === "object" ? formatJson(u, { space: whitespace }) : format$1(u, { space: whitespace });
	} catch {
		return String(u);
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
var Class$1 = class {
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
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
var isEffect$1 = (u) => hasProperty$1(u, EffectTypeId);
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
		const hash$6 = hash(reason);
		const bucket = buckets.get(hash$6);
		if (bucket === void 0) buckets.set(hash$6, [reason]);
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
var causeEmpty = new CauseImpl([]);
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
		return isDieReason$1(that) && equals$1(this.defect, that.defect) && equals$1(this.annotations, that.annotations);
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
var isDieReason$1 = (self) => self._tag === "Die";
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
var withFiber$1 = makePrimitive({
	op: "WithFiber",
	[evaluate](fiber) {
		return this[args](fiber);
	}
});
var withFiberSucceed = makePrimitive({
	op: "WithFiberSucceed",
	[evaluate](fiber) {
		const value = this[args](fiber);
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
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
var Error$3 = function() {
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
var TaggedError$2 = (tag) => {
	class Base extends Error$3 {
		_tag = tag;
	}
	Base.prototype.name = tag;
	return Base;
};
var DoneTypeId = "~effect/Cause/Done";
var isDone$1 = (u) => hasProperty$1(u, DoneTypeId);
var DoneVoid = {
	[DoneTypeId]: DoneTypeId,
	_tag: "Done",
	value: void 0
};
var Done = (value) => {
	if (value === void 0) return DoneVoid;
	return {
		[DoneTypeId]: DoneTypeId,
		_tag: "Done",
		value
	};
};
var doneVoid = exitFail(DoneVoid);
var done$2 = (value) => {
	if (value === void 0) return doneVoid;
	return exitFail(Done(value));
};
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
var ParentSpanKey$1 = "effect/Tracer/ParentSpan";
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
	ParentSpanKey$1,
	CurrentLogLevelKey,
	MinimumLogLevelKey,
	CurrentStackFrameKey,
	FiberRuntimeMetricsKey,
	SupervisorKey,
	MaxOpsBeforeYieldKey,
	PreventSchedulerYieldKey
]);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Equivalence.js
var make$28 = (isEquivalent) => (self, that) => self === that || isEquivalent(self, that);
var isStrictEquivalent = (x, y) => x === y;
var strictEqual = () => isStrictEquivalent;
function Tuple$1(elements) {
	return make$28((self, that) => {
		if (self.length !== that.length) return false;
		for (let i = 0; i < self.length; i++) if (!elements[i](self[i], that[i])) return false;
		return true;
	});
}
function Array_(item) {
	return make$28((self, that) => {
		if (self.length !== that.length) return false;
		for (let i = 0; i < self.length; i++) if (!item(self[i], that[i])) return false;
		return true;
	});
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/option.js
var TypeId$39 = "~effect/Option";
var CommonProto$1 = {
	[TypeId$39]: { _A: (_) => _ },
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
var isOption = (input) => hasProperty(input, TypeId$39);
var isNone$1 = (fa) => fa._tag === "None";
var isSome$1 = (fa) => fa._tag === "Some";
var none$1 = Object.create(NoneProto);
var SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
var some$1 = (value) => new SomeImpl(value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/result.js
var TypeId$38 = "~effect/Result";
var CommonProto = {
	[TypeId$38]: {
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
		return isResult(that) && isFailure$2(that) && equals$1(this.failure, that.failure);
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
var isResult = (input) => hasProperty(input, TypeId$38);
var isFailure$2 = (result) => result._tag === "Failure";
var isSuccess$2 = (result) => result._tag === "Success";
var FailureImpl = function(failure) {
	this.failure = failure;
};
FailureImpl.prototype = FailureProto;
var fail$9 = (failure) => new FailureImpl(failure);
var SuccessImpl = function(success) {
	this.success = success;
};
SuccessImpl.prototype = SuccessProto;
var succeed$6 = (success) => new SuccessImpl(success);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Order.js
function make$27(compare) {
	return (self, that) => self === that ? 0 : compare(self, that);
}
var String$6 = make$27((self, that) => self < that ? -1 : 1);
var Number$4 = make$27((self, that) => {
	if (globalThis.Number.isNaN(self) && globalThis.Number.isNaN(that)) return 0;
	if (globalThis.Number.isNaN(self)) return -1;
	if (globalThis.Number.isNaN(that)) return 1;
	return self < that ? -1 : 1;
});
var mapInput = dual(2, (self, f) => make$27((b1, b2) => self(f(b1), f(b2))));
var isGreaterThan$1 = (O) => dual(2, (self, that) => O(self, that) === 1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Option.js
var none = () => none$1;
var some = some$1;
var isNone = isNone$1;
var isSome = isSome$1;
var match$3 = dual(2, (self, { onNone, onSome }) => isNone(self) ? onNone() : onSome(self.value));
var getOrElse = dual(2, (self, onNone) => isNone(self) ? onNone() : self.value);
var fromNullishOr = (a) => a == null ? none() : some(a);
var getOrUndefined$1 = getOrElse(constUndefined);
var flatMap$3 = dual(2, (self, f) => isNone(self) ? none() : f(self.value));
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
		return exitSucceed(get$1(fiber.context, this));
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
		return make$26(this, self);
	},
	use(f) {
		return withFiber$1((fiber) => f(get$1(fiber.context, this)));
	},
	useSync(f) {
		return withFiber$1((fiber) => exitSucceed(f(get$1(fiber.context, this))));
	}
});
var ReferenceTypeId = "~effect/Context/Reference";
var TypeId$37 = "~effect/Context";
var FlattenAfterBaseHits = 8;
var makeFlat = (cacheRoot, base, maxDepth) => {
	const self = Object.create(Proto$11);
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
var flatten$2 = (self) => {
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
var makeUnsafe$6 = (mapUnsafe, options) => {
	const maxDepth = options?.maxDepth;
	return makeFlat(void 0, mapUnsafe, Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8);
};
var Proto$11 = {
	get mapUnsafe() {
		return this.base;
	},
	...PipeInspectableProto,
	[TypeId$37]: { _Services: identity },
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
var OverlayProto = Object.create(Proto$11, { mapUnsafe: {
	get() {
		return flatten$2(this);
	},
	enumerable: true,
	configurable: true
} });
var hasSameCache = (self, that) => self.cacheRoot === that.cacheRoot;
var isContext = (u) => hasProperty$1(u, TypeId$37);
var isReference = (u) => !!u[ReferenceTypeId];
var empty$8 = () => emptyContext;
var emptyContext = makeUnsafe$6(new Map());
var make$26 = (key, service) => makeUnsafe$6(new Map([[key.key, service]]));
var add = dual(3, (self, key, service) => addUnsafe(self, key.key, service));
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
var getOrUndefined = dual(2, (self, key) => getOrUndefinedUnsafe(self, key.key));
var getOrUndefinedUnsafe = (self, key) => {
	const value = lookup(self, key);
	return value === notFound$1 ? void 0 : value;
};
var getUnsafe = dual(2, (self, service) => {
	const value = lookup(self, service.key);
	if (value === notFound$1) {
		if (isReference(service)) return getDefaultValue(service);
		throw serviceNotFoundError(service);
	}
	return value;
});
var get$1 = getUnsafe;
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
var merge$2 = dual(2, (self, that) => {
	const impl = self;
	if (impl.overlay === void 0 && impl.base.size === 0) return that;
	const right = that.mapUnsafe;
	if (right.size === 0) return self;
	let cacheRoot = isContext(impl.cacheRoot) ? void 0 : impl.cacheRoot;
	right.forEach((_, key) => {
		if (fiberCachedKeys.has(key)) cacheRoot = void 0;
	});
	if (right.size <= impl.maxDepth) {
		const entries = new Map();
		applyOverlays(entries, impl.overlay);
		right.forEach((value, key) => entries.set(key, value));
		let overlay;
		for (const [key, value] of entries) {
			if (entries.size > impl.maxDepth || impl.base.has(key)) {
				overlay = void 0;
				break;
			}
			overlay = {
				key,
				value,
				parent: overlay
			};
		}
		if (overlay) return makeOverlay(cacheRoot, impl.base, overlay, entries.size, impl.maxDepth);
	}
	const map = copyMap(impl);
	right.forEach((value, key) => map.set(key, value));
	return makeFlat(cacheRoot, map, impl.maxDepth);
});
var mergeAll$1 = (...ctxs) => {
	const map = new Map();
	for (let i = 0; i < ctxs.length; i++) ctxs[i].mapUnsafe.forEach((value, key) => {
		map.set(key, value);
	});
	return makeUnsafe$6(map);
};
var Reference = Service;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/array.js
var isArrayNonEmpty$1 = (self) => self.length > 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/count.js
var normalize$1 = (n) => n > 0 ? Math.floor(n) : 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Result.js
var succeed$5 = succeed$6;
var fail$8 = fail$9;
var try_$2 = (evaluate) => {
	if (isFunction(evaluate)) try {
		return succeed$5(evaluate());
	} catch (e) {
		return fail$8(e);
	}
	else try {
		return succeed$5(evaluate.try());
	} catch (e) {
		return fail$8(evaluate.catch(e));
	}
};
var isFailure$1 = isFailure$2;
var isSuccess$1 = isSuccess$2;
var map$5 = dual(2, (self, f) => isSuccess$1(self) ? succeed$5(f(self.success)) : self);
var match$2 = dual(2, (self, { onFailure, onSuccess }) => isFailure$1(self) ? onFailure(self.failure) : onSuccess(self.success));
var all$3 = (input) => {
	if (Symbol.iterator in input) {
		const out = [];
		for (const e of input) {
			if (isFailure$1(e)) return e;
			out.push(e.success);
		}
		return succeed$5(out);
	}
	const fields = input;
	const out = {};
	for (const key of ownEnumerableKeys(fields)) {
		const e = fields[key];
		if (isFailure$1(e)) return e;
		assignProperty(out, key, e.success);
	}
	return succeed$5(out);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Tuple.js
var makeEquivalence$2 = Tuple$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Iterable.js
var constEmpty = { [Symbol.iterator]() {
	return constEmptyIterator;
} };
var constEmptyIterator = { next() {
	return {
		done: true,
		value: void 0
	};
} };
var empty$7 = () => constEmpty;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Record.js
var has$2 = dual(2, (self, key) => Object.hasOwn(self, key));
var keys = (self) => Object.keys(self);
var isSubrecordBy = (equivalence) => dual(2, (self, that) => {
	for (const key of keys(self)) if (!has$2(that, key) || !equivalence(self[key], that[key])) return false;
	return true;
});
var makeEquivalence$1 = (equivalence) => {
	const is = isSubrecordBy(equivalence);
	return (self, that) => is(self, that) && is(that, self);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Array.js
var Array$1 = globalThis.Array;
var fromIterable$1 = (collection) => Array$1.isArray(collection) ? collection : Array$1.from(collection);
Array$1.isArray;
var isArrayNonEmpty = isArrayNonEmpty$1;
var isReadonlyArrayNonEmpty = isArrayNonEmpty$1;
function isCanonicalArrayIndex(key) {
	const index = Number(key);
	return String(index) === key && Number.isInteger(index) && index >= 0 && index < 2 ** 32 - 1;
}
var empty$6 = () => [];
var of = (a) => [a];
var map$4 = dual(2, (self, f) => self.map(f));
var makeEquivalence = Array_;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Duration.js
var TypeId$36 = "~effect/Duration";
var bigint0$3 = BigInt(0);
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
var fromNanosNumber = (nanos) => make$25(Number.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
var nanosToUnit = (nanos, divisor) => {
	const value = Number(nanos);
	if (Number.isFinite(value)) return value / divisor;
	const scale = BigInt(divisor);
	return Number(nanos / scale) + Number(nanos % scale) / divisor;
};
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
	const absolute = numerator < bigint0$3 ? -numerator : numerator;
	const rounded = absolute / denominator + (absolute % denominator * bigint2 >= denominator ? bigint1$2 : bigint0$3);
	return numerator < bigint0$3 ? -rounded : rounded;
};
var fromMillisString = (input, scale) => {
	const millis = Number(input) * scale;
	if (!Number.isFinite(millis)) return make$25(millis);
	const nanos = parseNanos(input, BigInt(scale) * bigint1e6);
	return make$25(Number.isInteger(millis) && BigInt(millis) * bigint1e6 === nanos ? millis : nanos);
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
			if (TypeId$36 in input) return input;
			if (Array.isArray(input)) {
				if (input.length !== 2 || !input.every(isNumber)) return invalid$2(input);
				if (Number.isNaN(input[0]) || Number.isNaN(input[1])) return zero$1;
				if (input[0] === -1e400 || input[1] === -1e400) return negativeInfinity;
				if (input[0] === 1e400 || input[1] === 1e400) return infinity;
				const nanos = input[0] * 1e9 + input[1];
				return Number.isFinite(nanos) && Number.isInteger(input[0]) && Number.isInteger(input[1]) ? make$25(BigInt(input[0]) * bigint1e9 + BigInt(input[1])) : fromNanosNumber(nanos);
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
				if (!Number.isFinite(millis)) return make$25(millis);
				const exact = sumObjectNanos(obj);
				return exact === void 0 || BigInt(millis) * bigint1e6 === exact ? make$25(millis) : make$25(exact);
			}
			const nanos = millis * 1e6 + (obj.microseconds ?? 0) * 1e3 + (obj.nanoseconds ?? 0);
			const exact = Number.isFinite(nanos) ? sumObjectNanos(obj) : void 0;
			return exact === void 0 ? fromNanosNumber(nanos) : make$25(exact);
		}
	}
	return invalid$2(input);
};
var isIntegerOrUnset = (n) => !n || Number.isInteger(n);
var sumObjectNanos = (obj) => {
	if (!isIntegerOrUnset(obj.weeks) || !isIntegerOrUnset(obj.days) || !isIntegerOrUnset(obj.hours) || !isIntegerOrUnset(obj.minutes) || !isIntegerOrUnset(obj.seconds) || !isIntegerOrUnset(obj.milliseconds) || !isIntegerOrUnset(obj.microseconds) || !isIntegerOrUnset(obj.nanoseconds)) return void 0;
	let nanos = bigint0$3;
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
	[TypeId$36]: TypeId$36,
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
var make$25 = (input) => {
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
	} else if (input === bigint0$3) duration.value = zeroDurationValue;
	else duration.value = {
		_tag: "Nanos",
		nanos: input
	};
	return duration;
};
var isDuration = (u) => hasProperty(u, TypeId$36);
var zero$1 = make$25(0);
var infinity = make$25(1e400);
var negativeInfinity = make$25(-1e400);
var nanos = (nanos) => make$25(nanos);
var millis = (millis) => make$25(millis);
var seconds = (seconds) => make$25(seconds * 1e3);
var toMillis = (self) => match$1(fromInputUnsafe$1(self), {
	onMillis: identity,
	onNanos: (nanos) => nanosToUnit(nanos, 1e6),
	onInfinity: () => 1e400,
	onNegativeInfinity: () => -1e400
});
var toNanosUnsafe = (input) => {
	const self = fromInputUnsafe$1(input);
	switch (self.value._tag) {
		case "Infinity":
		case "NegativeInfinity": throw new Error("Cannot convert infinite duration to nanos");
		case "Nanos": return self.value.nanos;
		case "Millis": return roundMillisToNanos(self.value.millis);
	}
};
var match$1 = dual(2, (self, options) => {
	switch (self.value._tag) {
		case "Millis": return options.onMillis(self.value.millis);
		case "Nanos": return options.onNanos(self.value.nanos);
		case "Infinity": return options.onInfinity();
		case "NegativeInfinity": return (options.onNegativeInfinity ?? options.onInfinity)();
	}
});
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
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Filter.js
var toPredicate = (self) => (input) => !isFailure$1(self(input));
var has$1 = (key) => (input) => input.has(key) ? succeed$5(input) : fail$8(input);
var compose = dual(2, (left, right) => (input) => {
	const leftOut = left(input);
	if (isFailure$1(leftOut)) return leftOut;
	return right(leftOut.success);
});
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
var Error$2 = Error$3;
var TaggedError$1 = TaggedError$2;
var random = (length) => {
	switch (length) {
		case 16: return random16();
		case 32: return random32();
		default: {
			let result = "";
			for (let i = length >>> 3; i > 0; i--) result += random8();
			return result;
		}
	}
};
var hexCharCodes = Uint8Array.from("0123456789abcdef", (c) => c.charCodeAt(0));
var randomWord = () => Math.random() * 4294967296 >>> 0;
var random8 = () => {
	const a = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15]);
};
var random16 = () => {
	const a = randomWord();
	const b = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15], hexCharCodes[b >>> 28], hexCharCodes[b >>> 24 & 15], hexCharCodes[b >>> 20 & 15], hexCharCodes[b >>> 16 & 15], hexCharCodes[b >>> 12 & 15], hexCharCodes[b >>> 8 & 15], hexCharCodes[b >>> 4 & 15], hexCharCodes[b & 15]);
};
var random32 = () => {
	const a = randomWord();
	const b = randomWord();
	const c = randomWord();
	const d = randomWord();
	return String.fromCharCode(hexCharCodes[a >>> 28], hexCharCodes[a >>> 24 & 15], hexCharCodes[a >>> 20 & 15], hexCharCodes[a >>> 16 & 15], hexCharCodes[a >>> 12 & 15], hexCharCodes[a >>> 8 & 15], hexCharCodes[a >>> 4 & 15], hexCharCodes[a & 15], hexCharCodes[b >>> 28], hexCharCodes[b >>> 24 & 15], hexCharCodes[b >>> 20 & 15], hexCharCodes[b >>> 16 & 15], hexCharCodes[b >>> 12 & 15], hexCharCodes[b >>> 8 & 15], hexCharCodes[b >>> 4 & 15], hexCharCodes[b & 15], hexCharCodes[c >>> 28], hexCharCodes[c >>> 24 & 15], hexCharCodes[c >>> 20 & 15], hexCharCodes[c >>> 16 & 15], hexCharCodes[c >>> 12 & 15], hexCharCodes[c >>> 8 & 15], hexCharCodes[c >>> 4 & 15], hexCharCodes[c & 15], hexCharCodes[d >>> 28], hexCharCodes[d >>> 24 & 15], hexCharCodes[d >>> 20 & 15], hexCharCodes[d >>> 16 & 15], hexCharCodes[d >>> 12 & 15], hexCharCodes[d >>> 8 & 15], hexCharCodes[d >>> 4 & 15], hexCharCodes[d & 15]);
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Tracer.js
var ParentSpanKey = "effect/Tracer/ParentSpan";
var ParentSpan = class extends Service()(ParentSpanKey) {};
var make$24 = (options) => options;
var DisablePropagation = Reference("effect/Tracer/DisablePropagation", { defaultValue: constFalse });
var CurrentTraceLevel = Reference("effect/Tracer/CurrentTraceLevel", { defaultValue: () => "Info" });
var MinimumTraceLevel = Reference("effect/Tracer/MinimumTraceLevel", { defaultValue: () => "All" });
var nativeTracer = make$24({ span: (options) => new NativeSpan(options) });
var NativeSpan = class {
	_tag = "Span";
	sampled;
	name;
	parent;
	annotations;
	links;
	startTime;
	kind;
	status;
	_traceId = void 0;
	_spanId = void 0;
	_attributes = void 0;
	_events = void 0;
	constructor(options) {
		this.name = options.name;
		this.parent = options.parent;
		this.annotations = options.annotations;
		this.links = options.links;
		this.startTime = options.startTime;
		this.kind = options.kind;
		this.sampled = options.sampled;
		this.status = {
			_tag: "Started",
			startTime: options.startTime
		};
	}
	get traceId() {
		return this._traceId ??= getOrUndefined$1(this.parent)?.traceId ?? random(32);
	}
	get spanId() {
		return this._spanId ??= random(16);
	}
	get attributes() {
		return this._attributes ??= new Map();
	}
	get events() {
		return this._events ??= [];
	}
	end(endTime, exit) {
		if (this.status._tag === "Ended") return;
		this.status = {
			_tag: "Ended",
			endTime,
			exit,
			startTime: this.status.startTime
		};
	}
	attribute(key, value) {
		if (this.status._tag === "Ended") return;
		this.attributes.set(key, value);
	}
	event(name, startTime, attributes) {
		if (this.status._tag === "Ended") return;
		this.events.push([
			name,
			startTime,
			attributes ?? {}
		]);
	}
	addLinks(links) {
		if (this.status._tag === "Ended") return;
		this.links.push(...links);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/references.js
var CurrentStackFrame = Reference(CurrentStackFrameKey, { defaultValue: constUndefined });
var TracerEnabled$1 = Reference(TracerEnabledKey, { defaultValue: () => true });
var TracerTimingEnabled$1 = Reference("effect/References/TracerTimingEnabled", { defaultValue: constTrue });
var TracerSpanAnnotations = Reference("effect/References/TracerSpanAnnotations", { defaultValue: () => ({}) });
var TracerSpanLinks = Reference("effect/References/TracerSpanLinks", { defaultValue: () => [] });
var CurrentLogAnnotations = Reference("effect/References/CurrentLogAnnotations", { defaultValue: () => ({}) });
var CurrentLogSpans = Reference("effect/References/CurrentLogSpans", { defaultValue: () => [] });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/tracer.js
var addSpanStackTrace = (options) => {
	if (options?.captureStackTrace === false) return options;
	else if (options?.captureStackTrace !== void 0 && typeof options.captureStackTrace !== "boolean") return options;
	const limit = getStackTraceLimit();
	if (limit === 0 && options?.captureStackTrace !== true) return {
		...options,
		captureStackTrace: false
	};
	setStackTraceLimit(3);
	const traceError = new Error();
	setStackTraceLimit(limit);
	return {
		...options,
		captureStackTrace: spanCleaner(() => traceError.stack)
	};
};
var makeStackCleaner = (line) => (stack) => {
	let cache;
	return () => {
		if (cache !== void 0) return cache;
		const trace = stack();
		if (!trace) return void 0;
		const lines = trace.split("\n");
		if (lines[line] !== void 0) {
			cache = lines[line].trim();
			return cache;
		}
	};
};
var spanCleaner = makeStackCleaner(3);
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
var findError = (self) => {
	for (let i = 0; i < self.reasons.length; i++) {
		const reason = self.reasons[i];
		if (reason._tag === "Fail") return succeed$5(reason.error);
	}
	return fail$8(self);
};
var hasDies = (self) => self.reasons.some(isDieReason$1);
var causeElectDefects = (self) => hasDies(self) && hasFails(self) ? causeFromReasons(self.reasons.map((reason) => reason._tag === "Fail" && !isDone$1(reason.error) ? new Die(reason.error, reason.annotations) : reason)) : self;
var findRecoverableError = (self) => hasDies(self) ? fail$8(causeElectDefects(self)) : findError(self);
var hasInterrupts$1 = (self) => self.reasons.some(isInterruptReason);
var causeFilterInterruptors = (self) => {
	let interruptors;
	for (let i = 0; i < self.reasons.length; i++) {
		const f = self.reasons[i];
		if (f._tag !== "Interrupt") continue;
		interruptors ??= new Set();
		if (f.fiberId !== void 0) interruptors.add(f.fiberId);
	}
	return interruptors ? succeed$5(interruptors) : fail$8(self);
};
var hasInterruptsOnly$1 = (self) => self.reasons.length > 0 && self.reasons.every(isInterruptReason);
var reasonAnnotations$1 = (self) => makeUnsafe$6(self.annotations);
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
var causeSquash = (self) => {
	let die;
	for (const reason of self.reasons) {
		if (reason._tag === "Fail") return reason.error;
		if (reason._tag === "Die") die ??= reason;
	}
	if (die !== void 0) return die.defect;
	if (self.reasons.length > 0) return new globalThis.Error("All fibers interrupted without error");
	return new globalThis.Error("Empty cause");
};
var causePrettyErrors = (self, options) => {
	const errors = [];
	const interrupts = [];
	if (self.reasons.length === 0) return errors;
	const prevStackLimit = getStackTraceLimit();
	if (prevStackLimit !== 0) setStackTraceLimit(1);
	try {
		for (const failure of self.reasons) {
			if (failure._tag === "Interrupt") {
				interrupts.push(failure);
				continue;
			}
			errors.push(causePrettyError(failure._tag === "Die" ? failure.defect : failure.error, failure.annotations, options));
		}
		if (errors.length === 0) {
			const cause = new Error("The fiber was interrupted by:");
			cause.name = "InterruptCause";
			cause.stack = interruptCauseStack(cause, interrupts);
			const error = new globalThis.Error("All fibers interrupted without error", { cause });
			error.name = "InterruptError";
			error.stack = `${error.name}: ${error.message}`;
			errors.push(causePrettyError(error, interrupts[0].annotations, options));
		}
	} finally {
		if (prevStackLimit !== 0) setStackTraceLimit(prevStackLimit);
	}
	return errors;
};
var causePrettyError = (original, annotations, options, seen = new Set()) => {
	const kind = typeof original;
	let error;
	if (original && kind === "object") {
		seen.add(original);
		const cause = original.cause;
		error = new globalThis.Error(causePrettyMessage(original), { cause: cause !== void 0 && !seen.has(cause) ? causePrettyError(cause, void 0, void 0, seen) : void 0 });
		if (typeof original.name === "string") error.name = original.name;
		if (typeof original.stack === "string") error.stack = cleanErrorStack(original.stack, error, annotations);
		else {
			const stack = `${error.name}: ${error.message}`;
			error.stack = annotations ? addStackAnnotations(stack, annotations) : stack;
		}
		if (options?.includeCauseInStack) error.stack = renderPrettyError(error);
		for (const key of Object.keys(original)) if (!(key in error)) error[key] = original[key];
	} else {
		error = new globalThis.Error(!original ? `Unknown error: ${original}` : kind === "string" ? original : formatJson(original));
		const stack = `${error.name}: ${error.message}`;
		error.stack = annotations ? addStackAnnotations(stack, annotations) : stack;
	}
	return error;
};
var causePrettyMessage = (u) => {
	if (typeof u.message === "string") return u.message;
	else if (typeof u.toString === "function" && u.toString !== Object.prototype.toString && u.toString !== Array.prototype.toString) try {
		return u.toString();
	} catch {}
	return formatJson(u);
};
var locationRegExp = /\((.*)\)/g;
var cleanErrorStack = (stack, error, annotations) => {
	const message = `${error.name}: ${error.message}`;
	const lines = (stack.startsWith(message) ? stack.slice(message.length) : stack).split("\n");
	const out = [message];
	for (let i = 1; i < lines.length; i++) {
		if (/Generator\.next|~effect\/(?:Effect|Utils)/.test(lines[i])) break;
		out.push(lines[i]);
	}
	return annotations ? addStackAnnotations(out.join("\n"), annotations) : out.join("\n");
};
var addStackAnnotations = (stack, annotations) => {
	const frame = annotations?.get(StackTraceKey);
	if (frame) stack = `${stack}\n${currentStackTrace(frame)}`;
	return stack;
};
var interruptCauseStack = (error, interrupts) => {
	const out = [`${error.name}: ${error.message}`];
	for (const current of interrupts) {
		const fiberId = current.fiberId !== void 0 ? `#${current.fiberId}` : "unknown";
		const frame = current.annotations.get(InterruptorStackTrace.key);
		out.push(`    at fiber (${fiberId})`);
		if (frame) out.push(currentStackTrace(frame));
	}
	return out.join("\n");
};
var currentStackTrace = (frame) => {
	const out = [];
	let current = frame;
	let i = 0;
	while (current && i < 10) {
		const stack = current.stack();
		if (stack) {
			const locationMatchAll = stack.matchAll(locationRegExp);
			let match = false;
			for (const [, location] of locationMatchAll) {
				match = true;
				out.push(`    at ${current.name} (${location})`);
			}
			if (!match) out.push(`    at ${current.name} (${stack.replace(/^at /, "")})`);
		} else out.push(`    at ${current.name}`);
		current = current.parent;
		i++;
	}
	return out.join("\n");
};
var causePretty = (cause) => causePrettyErrors(cause).map(renderPrettyError).join("\n");
var renderPrettyError = (e) => e.cause ? `${e.stack} {\n${renderErrorCause(e.cause, "  ")}\n}` : e.stack;
var renderErrorCause = (cause, prefix) => {
	const lines = cause.stack.split("\n");
	let stack = `${prefix}[cause]: ${lines[0]}`;
	for (let i = 1, len = lines.length; i < len; i++) stack += `\n${prefix}${lines[i]}`;
	if (cause.cause) stack += ` {\n${renderErrorCause(cause.cause, `${prefix}  `)}\n${prefix}}`;
	return stack;
};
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
			else this.evaluate(failCause$3(this._interruptedCause));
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
		this.context = empty$8();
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
					current = failCause$3(this._interruptedCause);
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
		span: get(ParentSpanKey$1),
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
		return failCause$3(fiber._interruptedCause);
	},
	[contE](_cause, fiber) {
		return failCause$3(fiber._interruptedCause);
	}
};
var maxInlineSteps = 32;
var fiberMiddleware = { interruptChildren: void 0 };
var fiberStackAnnotations = (fiber) => {
	if (!fiber.cache.stackFrame) return void 0;
	const annotations = new Map();
	annotations.set(InterruptorStackTrace.key, fiber.cache.stackFrame);
	return makeUnsafe$6(annotations);
};
var fiberInterruptChildren = (fiber, exit) => {
	if (fiber._children === void 0 || fiber._children.size === 0) return;
	return flatMap$1(fiberInterruptAll(fiber._children), () => exit);
};
var fiberAwait = (self) => {
	const impl = self;
	if (impl._exit) return succeed$4(impl._exit);
	return callbackNoSignal((resume) => {
		if (impl._exit) return resume(succeed$4(impl._exit));
		return sync$1(self.addObserver((exit) => resume(succeed$4(exit))));
	}, impl);
};
var fiberAwaitAll = (self) => suspend$3(() => {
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
var fiberJoin = (self) => {
	const impl = self;
	if (impl._exit) return impl._exit;
	return callbackNoSignal((resume) => {
		if (impl._exit) return resume(impl._exit);
		return sync$1(self.addObserver(resume));
	}, impl);
};
var fiberInterrupt = (self) => withFiber$1((fiber) => fiberInterruptAs(self, fiber.id));
var fiberInterruptAs = dual((args) => hasProperty$1(args[0], FiberTypeId), (self, fiberId, annotations) => withFiber$1((parent) => {
	let ann = fiberStackAnnotations(parent);
	ann = ann && annotations ? merge$2(ann, annotations) : ann ?? annotations;
	self.interruptUnsafe(fiberId, ann);
	return asVoid$1(fiberAwait(self));
}));
var fiberInterruptAll = (fibers) => withFiber$1((parent) => {
	const annotations = fiberStackAnnotations(parent);
	let fiberArr = empty$6();
	for (const fiber of fibers) {
		fiber.interruptUnsafe(parent.id, annotations);
		fiberArr.push(fiber);
	}
	return asVoid$1(fiberAwaitAll(fiberArr));
});
var succeed$4 = exitSucceed;
var failCause$3 = exitFailCause;
var fail$7 = exitFail;
var sync$1 = makePrimitive({
	op: "Sync",
	[evaluate](fiber) {
		const value = (0, this[args])();
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
	}
});
var suspend$3 = makePrimitive({
	op: "Suspend",
	[evaluate](_fiber) {
		return (0, this[args])();
	}
});
var fromResult$1 = match$2({
	onFailure: fail$7,
	onSuccess: succeed$4
});
var yieldNow = makePrimitive({
	op: "Yield",
	[evaluate](fiber) {
		return fiber.yieldNow(exitVoid, this["~effect/Effect/args"] ?? 0);
	}
})(0);
var succeedNone = succeed$4(none());
var failCauseSync$1 = (evaluate) => suspend$3(() => failCause$3(evaluate()));
var die$2 = (defect) => exitDie(defect);
var void_$2 = succeed$4(void 0);
var try_$1 = (options) => {
	const evaluate = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.try") : options.catch;
	return suspend$3(() => {
		try {
			return succeed$4(evaluate());
		} catch (err) {
			return fail$7(catcher(err));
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
		const failWithCatch = (cause) => suspend$3(() => {
			try {
				return fail$7(internalCall(() => catcher(cause)));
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
			const cancel = controller === void 0 ? onCancel : suspend$3(() => {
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
		return hasInterrupts$1(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$3(cause)) : failCause$3(cause);
	}
});
var callback$1 = (register, options) => callbackOptions(register, register.length >= 2, options?.blockedOn);
var callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
var never = (() => {
	const self = callback$1(constVoid);
	self.blockedOn = self;
	return self;
})();
var gen$1 = (...args) => {
	if (args.length === 1) {
		const body = args[0];
		return suspend$3(() => fromIteratorUnsafe(body()));
	}
	const [options, body] = args;
	return suspend$3(() => fromIteratorUnsafe(body.call(options.self)));
};
var fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
var fnUntraced$1 = (bodyOrOptions, ...pipeables) => {
	const body = fnBody(bodyOrOptions, pipeables);
	const fn = pipeables.length === 0 ? function() {
		return suspend$3(() => fromIteratorUnsafe(body.apply(this, arguments)));
	} : function(...args) {
		let effect = suspend$3(() => fromIteratorUnsafe(body.apply(this, args)));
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
				return suspend$3(() => {
					if (isFirstExecution) {
						isFirstExecution = false;
						return flatMap$1(state.value, (value) => fromIteratorUnsafe(iterator, value));
					} else return suspend$3(() => fromIteratorUnsafe(evaluate()));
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
var as$1 = dual(2, (self, value) => new ContImpl(self, returnPayload, succeed$4(value)));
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
var succeedPayload = function(_value, fiber) {
	return fiber.succeedWith(this.payload);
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
	return (0, this.payload)(value);
};
var tapCont = function(value) {
	return new ContImpl((0, this.payload)(value), succeedPayload, value);
};
var tapEffectCont = function(value) {
	return new ContImpl(this.payload, succeedPayload, value);
};
var asSome = (self) => map$3(self, some);
var andThen$1 = dual(2, (self, f) => new ContImpl(self, isEffect$1(f) ? returnPayload : andThenCont, f));
var tap$1 = dual(2, (self, f) => new ContImpl(self, isEffect$1(f) ? tapEffectCont : tapCont, f));
var asVoid$1 = (self) => new ContImpl(self, returnPayload, exitVoid);
var raceAllFirst = (all, options) => withFiber$1((parent) => {
	const fibers = new Set();
	onExitUnsafe(parent, () => fibers.size === 0 ? void 0 : fiberInterruptAll(fibers));
	return callbackNoSignal((resume) => {
		let done = false;
		let i = 0;
		for (const effect of all) {
			if (done) break;
			const index = i++;
			const fiber = new FiberImpl(parent.context);
			fibers.add(fiber);
			fiber.addObserver((exit) => {
				fibers.delete(fiber);
				const isWinner = !done;
				done = true;
				resume(exit);
				if (isWinner) {
					interruptRaceLosers(fibers, parent);
					options?.onWinner?.({
						fiber,
						index,
						parentFiber: parent
					});
				}
			});
			if (done) fiber.interruptUnsafe(parent.id, fiberStackAnnotations(parent));
			else fiber.evaluate(effect);
			if (done) break;
		}
	}, fibers);
});
var interruptRaceLosers = (fibers, parent) => {
	const annotations = fiberStackAnnotations(parent);
	for (const fiber of fibers) fiber.interruptUnsafe(parent.id, annotations);
};
var raceFirst = dual((args) => isEffect$1(args[1]), (self, that, options) => raceAllFirst([self, that], options));
var flatMap$1 = dual(2, (self, f) => new ContImpl(self, andThenCont, f));
var effectIsExit = (effect) => effect[ExitTypeId] !== void 0;
var flatMapEager$1 = dual(2, (self, f) => {
	if (effectIsExit(self)) return self._tag === "Success" ? f(self.value) : self;
	return flatMap$1(self, f);
});
var flatten$1 = (self) => flatMap$1(self, identity);
var map$3 = dual(2, (self, f) => new ContImpl(self, mapCont, f));
var mapEager$1 = dual(2, (self, f) => effectIsExit(self) ? exitMap(self, f) : map$3(self, f));
var catchEager$1 = dual(2, (self, f) => {
	if (effectIsExit(self)) {
		if (self._tag === "Success") return self;
		const error = findRecoverableError(self.cause);
		if (isFailure$1(error)) return exitFailCause(error.failure);
		return f(error.success);
	}
	return catch_$1(self, f);
});
var exitInterrupt$1 = (fiberId) => exitFailCause(causeInterrupt(fiberId));
var exitIsSuccess = (self) => self._tag === "Success";
var exitIsFailure = (self) => self._tag === "Failure";
var exitFilterCause = (self) => self._tag === "Failure" ? succeed$5(self.cause) : fail$8(self);
var exitHasInterrupts = (self) => self._tag === "Failure" && hasInterrupts$1(self.cause);
var exitVoid = exitSucceed(void 0);
var exitMap = dual(2, (self, f) => self._tag === "Success" ? exitSucceed(f(self.value)) : self);
var exitZipRight = dual(2, (self, that) => exitIsSuccess(self) ? that : self);
var exitAsVoidAll = (exits) => {
	const failures = [];
	for (const exit of exits) if (exit._tag === "Failure") failures.push(...exit.cause.reasons);
	return failures.length === 0 ? exitVoid : exitFailCause(causeFromReasons(failures));
};
var updateContext$2 = dual(2, (self, f) => withFiber$1((fiber) => {
	const prevContext = fiber.context;
	const nextContext = f(prevContext);
	if (prevContext === nextContext) return self;
	fiber.setContext(nextContext);
	onExitUnsafe(fiber, () => {
		fiber.setContext(prevContext);
	});
	return self;
}));
var updateService = dual(3, (self, service, f) => updateContext$2(self, (s) => {
	const prev = getUnsafe(s, service);
	const next = f(prev);
	if (prev === next) return s;
	return add(s, service, next);
}));
var context$1 = () => getContext;
var getContext = withFiber$1((fiber) => succeed$4(fiber.context));
var contextWith$1 = (f) => withFiber$1((fiber) => f(fiber.context));
var provideContext$1 = dual(2, (self, context) => {
	if (effectIsExit(self)) return self;
	return updateContext$2(self, merge$2(context));
});
var provideService$1 = function(first, second, third) {
	switch (arguments.length) {
		case 1: return dual(2, (self, implementation) => provideServiceImpl(self, first, implementation));
		case 2: return (self) => provideServiceImpl(self, first, second);
	}
	return provideServiceImpl(first, second, third);
};
var provideServiceImpl = (self, service, implementation) => updateContext$2(self, add(service, implementation));
var forever$2 = dual((args) => isEffect$1(args[0]), (self, options) => whileLoop$1({
	while: constTrue,
	body: constant(options?.disableYield ? self : flatMap$1(self, (_) => yieldNow)),
	step: constVoid
}));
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
var catchCauseFilter = dual(3, (self, filter, f) => catchCauseUnary(self, (cause) => {
	const eb = filter(cause);
	return isFailure$1(eb) ? failCause$3(eb.failure) : f(eb.success, cause);
}));
var catch_$1 = dual(2, (self, f) => catchCauseFilter(self, findRecoverableError, (e) => f(e)));
var tapCauseFilter = dual(3, (self, filter, f) => catchCauseUnary(self, (cause) => {
	const result = filter(cause);
	if (isFailure$1(result)) return failCause$3(cause);
	return andThen$1(f(result.success, cause), failCause$3(cause));
}));
var tapError$1 = dual(2, (self, f) => tapCauseFilter(self, findError, (e) => f(e)));
var mapError$1 = dual(2, (self, f) => catchCauseUnary(self, (cause) => failCause$3(causeMap(cause, f))));
var orDie$1 = (self) => catch_$1(self, die$2);
var orElseSucceed$1 = dual(2, (self, f) => catch_$1(self, (error) => sync$1(() => f(error))));
var option$2 = (self) => match(self, {
	onFailure: none,
	onSuccess: some
});
var result = (self) => matchEager(self, {
	onFailure: fail$8,
	onSuccess: succeed$5
});
var matchCauseEffect$1 = dual(2, (self, options) => new OnSuccessAndFailureImpl(self, options.onSuccess.length !== 1 ? (a) => options.onSuccess(a) : options.onSuccess, options.onFailure.length !== 1 ? (cause) => options.onFailure(cause) : options.onFailure));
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
var matchSuccess = function(value, fiber) {
	const handlers = this.payload;
	return fiber.succeedWith(continuationMarksStack ? handlers.onSuccess(value) : internalCall(() => handlers.onSuccess(value)));
};
var makeMatch = (op, onFailure) => {
	const Proto = makePrimitiveProto({
		op,
		[evaluate]: evaluateCont,
		[contA]: matchSuccess,
		[contE]: onFailure
	});
	const MatchImpl = function(self, handlers) {
		this[args] = self;
		this.payload = handlers;
	};
	MatchImpl.prototype = Proto;
	return MatchImpl;
};
var MatchImpl = makeMatch("Match", function(cause, fiber) {
	const error = findRecoverableError(cause);
	if (isFailure$1(error)) return failCause$3(error.failure);
	const handlers = this.payload;
	return fiber.succeedWith(continuationMarksStack ? handlers.onFailure(error.success) : internalCall(() => handlers.onFailure(error.success)));
});
var matchEffect$2 = dual(2, (self, options) => matchCauseEffect$1(self, {
	onFailure: (cause) => {
		const error = findRecoverableError(cause);
		return isFailure$1(error) ? failCause$3(error.failure) : options.onFailure(error.success);
	},
	onSuccess: options.onSuccess
}));
var match = dual(2, (self, options) => new MatchImpl(self, options));
var matchEager = dual(2, (self, options) => {
	if (effectIsExit(self)) {
		if (self._tag === "Success") return exitSucceed(options.onSuccess(self.value));
		const error = findRecoverableError(self.cause);
		if (isFailure$1(error)) return exitFailCause(error.failure);
		return exitSucceed(options.onFailure(error.success));
	}
	return match(self, options);
});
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
var timeoutOption$1 = dual(2, (self, duration) => raceFirst(asSome(self), as$1(sleep$1(duration), none())));
var ScopeTypeId = "~effect/Scope";
var ScopeCloseableTypeId = "~effect/Scope/Closeable";
var scopeTag = Service("effect/Scope");
var scopeClose = (self, exit_) => withFiber$1((fiber) => {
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
var combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : catchCauseUnary(finalizer, (cause) => failCause$3(causeElectDefects(causeCombine(exit_.cause, cause))));
var scopeCloseFinalizers = fnUntraced$1(function* (self, finalizers, exit_) {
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
var scopeAddFinalizerExit = (scope, finalizer) => {
	return suspend$3(() => {
		if (scope.state._tag === "Closed") return finalizer(scope.state.exit);
		scopeAddFinalizerUnsafe(scope, {}, finalizer);
		return void_$2;
	});
};
var scopeAddFinalizer = (scope, finalizer) => scopeAddFinalizerExit(scope, constant(finalizer));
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
var scopeMakeUnsafe = (finalizerStrategy) => makeScope(finalizerStrategy, void 0);
var makeScope = (finalizerStrategy = "sequential", parent) => ({
	[ScopeCloseableTypeId]: ScopeCloseableTypeId,
	[ScopeTypeId]: ScopeTypeId,
	strategy: finalizerStrategy,
	parent,
	state: constScopeEmpty
});
var constScopeEmpty = { _tag: "Empty" };
var scope = scopeTag;
var provideScope = provideService$1(scopeTag);
var scoped$1 = (self) => withFiber$1((fiber) => {
	const prev = fiber.context;
	const scope = scopeMakeUnsafe();
	fiber.setContext(add(fiber.context, scopeTag, scope));
	onExitUnsafe(fiber, (exit) => {
		fiber.setContext(prev);
		return scopeCloseUnsafe(scope, exit);
	});
	return self;
});
var scopedWith = (f) => suspend$3(() => {
	const scope = scopeMakeUnsafe();
	return onExit$2(f(scope), (exit) => suspend$3(() => scopeCloseUnsafe(scope, exit) ?? void_$2));
});
var acquireRelease$1 = (acquire, release, options) => contextWith$1((context) => uninterruptibleMask$1((restore) => flatMap$1(scope, (scope) => tap$1(options?.interruptible ? restore(acquire) : acquire, (a) => scopeAddFinalizerExit(scope, (exit) => provideContext$1(release(a, exit), context))))));
var addFinalizer$2 = (finalizer) => flatMap$1(scope, (scope) => contextWith$1((context) => scopeAddFinalizerExit(scope, (exit) => provideContext$1(finalizer(exit), context))));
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
var onExitPrimitive$1 = (effect, onExit, interruptible) => new OnExitImpl(effect, onExit, interruptible);
var onExitUnsafe = (fiber, f) => {
	fiber._stack.push(new OnExitImpl(void 0, f, void 0));
};
var onExit$2 = dual(2, onExitPrimitive$1);
var ensuring$3 = dual(2, (self, finalizer) => onExit$2(self, (_) => finalizer));
var onExitFilter = dual(3, (self, filter, f) => onExit$2(self, (exit) => {
	const b = filter(exit);
	return isFailure$1(b) ? void_$2 : f(b.success, exit);
}));
var onError$1 = dual(2, (self, f) => onExitFilter(self, exitFilterCause, f));
var onErrorFilter = dual(3, (self, filter, f) => onExit$2(self, (exit) => {
	if (exit._tag !== "Failure") return void_$2;
	const result = filter(exit.cause);
	return isFailure$1(result) ? void_$2 : f(result.success, exit.cause);
}));
var onInterrupt$1 = dual(2, (self, finalizer) => onErrorFilter(causeFilterInterruptors, finalizer)(self));
var acquireUseRelease$1 = (acquire, use, release) => uninterruptibleMask$1((restore) => flatMap$1(acquire, (a) => onExitPrimitive$1(suspend$3(() => restore(use(a))), (exit) => release(a, exit), true)));
var infiniteTTL = constant(1e400);
var makeCachedUnsafe = (self, ttlMillis) => {
	let expiresAt = 0;
	let exit;
	let current;
	const join = (fiber, run) => {
		run.awaiters++;
		onExitUnsafe(fiber, () => {
			if (--run.awaiters > 0 || run.done) return;
			if (current === run) current = void 0;
			return fiberInterrupt(run.fiber);
		});
		return fiberJoin(run.fiber);
	};
	return [withFiber$1((fiber) => {
		if (current !== void 0) return fiber === current.fiber ? fiberJoin(current.fiber) : join(fiber, current);
		if (exit !== void 0 && (expiresAt === 1e400 || fiber.getRef(ClockRef).currentTimeMillisUnsafe() < expiresAt)) return exit;
		exit = void 0;
		const clock = fiber.getRef(ClockRef);
		const run = {
			fiber: new FiberImpl(fiber.context, true, fiber),
			awaiters: 0,
			done: false
		};
		current = run;
		const joined = join(fiber, run);
		run.fiber.evaluate(onExitPrimitive$1(self, (exit_) => {
			run.done = true;
			if (current !== run) return;
			current = void 0;
			if (exitHasInterrupts(exit_)) return;
			const duration = ttlMillis(exit_);
			expiresAt = duration === 1e400 ? 1e400 : clock.currentTimeMillisUnsafe() + duration;
			exit = exit_;
		}));
		return run.fiber._exit ?? joined;
	}), sync$1(() => {
		current = void 0;
		exit = void 0;
	})];
};
var cached$1 = (self) => sync$1(() => makeCachedUnsafe(self, infiniteTTL)[0]);
var interrupt$2 = withFiber$1((fiber) => failCause$3(causeInterrupt(fiber.id)));
var uninterruptible = (self) => withFiber$1((fiber) => {
	if (!fiber.interruptible) return self;
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return self;
});
var setInterruptible = makePrimitive({
	op: "SetInterruptible",
	[contAll](fiber) {
		fiber.interruptible = this[args];
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$3(fiber._interruptedCause);
	}
});
var setInterruptibleTrue = setInterruptible(true);
var setInterruptibleFalse = setInterruptible(false);
var setFiberInterruptible = (fiber) => {
	fiber.interruptible = true;
	fiber._stack.push(setInterruptibleFalse);
	if (fiber._interruptedCause) return failCause$3(fiber._interruptedCause);
};
var fiberEnterUninterruptibleUnsafe = (fiber) => {
	const impl = fiber;
	if (!impl.interruptible) return;
	impl.interruptible = false;
	impl._stack.push(setInterruptibleTrue);
};
var interruptible = (self) => withFiber$1((fiber) => {
	if (fiber.interruptible) return self;
	return setFiberInterruptible(fiber) ?? self;
});
var uninterruptibleMask$1 = (f) => withFiber$1((fiber) => {
	if (!fiber.interruptible) return f(identity);
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return f(interruptible);
});
var all$2 = (arg, options) => {
	if (isIterable(arg)) return forEach(arg, options?.mode === "result" ? result : identity, options);
	const fields = arg;
	if (options?.discard) return forEach(ownEnumerableKeys(fields).map((key) => fields[key]), options.mode === "result" ? result : identity, options);
	const f = (effect) => options?.mode === "result" ? result(effect) : effect;
	return suspend$3(() => {
		const keys = ownEnumerableKeys(fields);
		return map$3(forEach(keys.map((key) => fields[key]), f, { concurrency: options?.concurrency }), (values) => {
			const out = {};
			for (let i = 0; i < keys.length; i++) {
				const key = keys[i];
				if (key in out) Object.defineProperty(out, key, {
					value: values[i],
					writable: true,
					enumerable: true,
					configurable: true
				});
				else out[key] = values[i];
			}
			return out;
		});
	});
};
var whileLoop$1 = makePrimitive({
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
var forEach = dual((args) => typeof args[1] === "function", (iterable, f, options) => suspend$3(() => {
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
	return eff ? as$1(eff, out) : succeed$4(out);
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
		loop = whileLoop$1({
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
		loop = whileLoop$1({
			while: () => !state.done,
			body: () => f(state.value, index++),
			step: (b) => {
				if (out) out.push(b);
				state = iterator.next();
			}
		});
	}
	return out ? as$1(loop, out) : loop;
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
						return suspend$3(() => {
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
var forkChild$1 = dual((args) => isEffect$1(args[0]), (self, options) => withFiberSucceed((fiber) => {
	interruptChildrenPatch();
	return forkUnsafe$1(fiber, self, options?.startImmediately, false, options?.uninterruptible ?? false);
}));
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
var fiberScopeFinalizer = (fiber) => () => withFiber$1((current) => current === fiber ? void_$2 : fiberInterrupt(fiber));
var forkIn$1 = dual((args) => isEffect$1(args[0]), (self, scope, options) => withFiber$1((parent) => {
	const fiber = scope.state._tag === "Closed" ? new FiberImpl(parent.context, true, parent) : forkUnsafe$1(parent, self, options?.startImmediately, true, options?.uninterruptible);
	if (!fiber._exit) {
		if (scope.state._tag !== "Closed") {
			scopeAddFinalizerUnsafe(scope, fiber, fiberScopeFinalizer(fiber));
			fiber.addObserver(() => scopeRemoveFinalizerUnsafe(scope, fiber));
		} else fiber.interruptUnsafe(parent.id, fiberStackAnnotations(parent));
	}
	return succeed$4(fiber);
}));
var forkScoped$1 = dual((args) => isEffect$1(args[0]), (self, options) => flatMap$1(scope, (scope) => forkIn$1(self, scope, options)));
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
var runForkWith$1 = (context) => (effect, options) => runFiber(options?.scheduler ? addUnsafe(context, SchedulerKey, options.scheduler) : context, effect, options);
var fiberRunIn = dual(2, (self, scope) => {
	if (self._exit) return self;
	else if (scope.state._tag === "Closed") {
		self.interruptUnsafe(self.id);
		return self;
	}
	scopeRemoveFinalizerUnsafe(scope, self);
	scopeAddFinalizerUnsafe(scope, self, fiberScopeFinalizer(self));
	self.addObserver(() => scopeRemoveFinalizerUnsafe(scope, self));
	return self;
});
var runFork$1 = (effect, options) => runFiber(options?.scheduler ? makeUnsafe$6(new Map([[SchedulerKey, options.scheduler]])) : empty$8(), effect, options);
var runCallbackWith$1 = (context) => {
	const runFork = runForkWith$1(context);
	return (effect, options) => {
		const fiber = runFork(effect, options);
		if (options?.onExit) fiber.addObserver(options.onExit);
		return (interruptor) => {
			return fiber.interruptUnsafe(interruptor);
		};
	};
};
var runCallback$1 = runCallbackWith$1(empty$8());
var runPromiseExitWith$1 = (context) => {
	const runFork = runForkWith$1(context);
	return (effect, options) => {
		const fiber = runFork(effect, options);
		return new Promise((resolve) => {
			fiber.addObserver((exit) => resolve(exit));
		});
	};
};
var runPromiseExit$1 = runPromiseExitWith$1(empty$8());
var runPromiseWith$1 = (context) => {
	const runPromiseExit = runPromiseExitWith$1(context);
	return (effect, options) => runPromiseExit(effect, options).then((exit) => {
		if (exit._tag === "Failure") throw causeSquash(exit.cause);
		return exit.value;
	});
};
var runPromise$1 = runPromiseWith$1(empty$8());
var runSyncExitWith$1 = (context) => {
	const runFork = runForkWith$1(context);
	return (effect) => {
		if (effectIsExit(effect)) return effect;
		const scheduler = new MixedScheduler("sync");
		const fiber = runFork(effect, { scheduler });
		fiber._dispatcher?.flush();
		return fiber._exit ?? exitDie(new AsyncFiberError(fiber));
	};
};
var runSyncExit$1 = runSyncExitWith$1(empty$8());
var runSyncWith$1 = (context) => {
	const runSyncExit = runSyncExitWith$1(context);
	return (effect) => {
		const exit = runSyncExit(effect);
		if (exit._tag === "Failure") throw causeSquash(exit.cause);
		return exit.value;
	};
};
var runSync$2 = runSyncWith$1(empty$8());
var succeedTrue = succeed$4(true);
var succeedFalse = succeed$4(false);
var LatchTypeId = "~effect/Latch";
var Latch = class {
	[LatchTypeId] = LatchTypeId;
	waiters = [];
	scheduled = void 0;
	_isOpen;
	constructor(isOpen) {
		this._isOpen = isOpen;
	}
	scheduleUnsafe(fiber) {
		if (this.waiters.length === 0) return succeedTrue;
		if (this.scheduled === void 0) {
			this.scheduled = this.waiters;
			fiber.currentDispatcher.scheduleTask(this.flushScheduled, 0);
		} else for (let i = 0; i < this.waiters.length; i++) this.scheduled.push(this.waiters[i]);
		this.waiters = [];
		return succeedTrue;
	}
	flushScheduled = () => {
		if (this.scheduled === void 0) return;
		const waiters = this.scheduled;
		this.scheduled = void 0;
		for (let i = 0; i < waiters.length; i++) waiters[i](exitVoid);
	};
	flushWaiters() {
		const waiters = this.waiters;
		this.waiters = [];
		this.flushScheduled();
		for (let i = 0; i < waiters.length; i++) waiters[i](exitVoid);
	}
	open = withFiber$1((fiber) => {
		if (this._isOpen) return succeedFalse;
		this._isOpen = true;
		return this.scheduleUnsafe(fiber);
	});
	release = withFiber$1((fiber) => this._isOpen ? succeedFalse : this.scheduleUnsafe(fiber));
	openUnsafe() {
		if (this._isOpen) return false;
		this._isOpen = true;
		this.flushWaiters();
		return true;
	}
	await = callbackNoSignal((resume) => {
		if (this._isOpen) return resume(void_$2);
		this.waiters.push(resume);
		return sync$1(() => {
			let index = this.waiters.indexOf(resume);
			if (index !== -1) this.waiters.splice(index, 1);
			else if (this.scheduled !== void 0) {
				index = this.scheduled.indexOf(resume);
				if (index !== -1) this.scheduled.splice(index, 1);
			}
		});
	}, this);
	closeUnsafe() {
		if (!this._isOpen) return false;
		this._isOpen = false;
		return true;
	}
	close = sync$1(() => this.closeUnsafe());
	whenOpen = (self) => flatMap$1(this.await, () => self);
	isOpen() {
		return this._isOpen;
	}
};
var makeLatchUnsafe = (open) => new Latch(open ?? false);
var bigint0$2 = BigInt(0);
var NoopSpanProto = {
	_tag: "Span",
	spanId: "noop",
	traceId: "noop",
	sampled: false,
	status: {
		_tag: "Ended",
		startTime: bigint0$2,
		endTime: bigint0$2,
		exit: exitVoid
	},
	attributes: new Map(),
	links: [],
	kind: "internal",
	attribute() {},
	event() {},
	end() {},
	addLinks() {}
};
var noopSpan = (options) => Object.assign(Object.create(NoopSpanProto), options);
var filterDisablePropagation = (span) => {
	if (!span) return none();
	return get$1(span.annotations, DisablePropagation) ? span._tag === "Span" ? filterDisablePropagation(getOrUndefined$1(span.parent)) : none() : some(span);
};
var makeSpanUnsafe = (fiber, name, options) => {
	const disablePropagation = !fiber.cache.tracerEnabled || options?.annotations && get$1(options.annotations, DisablePropagation);
	const parent = options?.parent !== void 0 ? some(options.parent) : options?.root ? none() : filterDisablePropagation(fiber.cache.span);
	let span;
	if (disablePropagation) span = noopSpan({
		name,
		parent,
		annotations: add(options?.annotations ?? empty$8(), DisablePropagation, true)
	});
	else {
		const tracer = fiber.cache.tracer ?? nativeTracer;
		const clock = fiber.getRef(ClockRef);
		const timingEnabled = fiber.getRef(TracerTimingEnabled$1);
		const annotationsFromEnv = fiber.getRef(TracerSpanAnnotations);
		const linksFromEnv = fiber.getRef(TracerSpanLinks);
		const level = options?.level ?? fiber.getRef(CurrentTraceLevel);
		const links = options?.links !== void 0 ? [...linksFromEnv, ...options.links] : linksFromEnv.length === 0 ? [] : linksFromEnv.slice();
		span = tracer.span({
			name,
			parent,
			annotations: options?.annotations ?? empty$8(),
			links,
			startTime: timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$2,
			kind: options?.kind ?? "internal",
			root: options?.root ?? false,
			sampled: options?.sampled ?? (isSome(parent) && parent.value.sampled === false ? false : !isLogLevelGreaterThan(fiber.getRef(MinimumTraceLevel), level))
		});
		for (const key in annotationsFromEnv) span.attribute(key, annotationsFromEnv[key]);
		if (options?.attributes !== void 0) for (const key in options.attributes) span.attribute(key, options.attributes[key]);
	}
	return span;
};
var provideSpanStackFrame = (name, stack) => {
	stack = typeof stack === "function" ? stack : constUndefined;
	return updateService(CurrentStackFrame, (parent) => ({
		name,
		stack,
		parent
	}));
};
var endSpanUnsafe = (span, exit, clock, timingEnabled) => {
	if (span.status._tag === "Ended") return;
	span.end(timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$2, exit);
};
var endSpan = (span, exit, clock, timingEnabled) => sync$1(() => endSpanUnsafe(span, exit, clock, timingEnabled));
var useSpan$1 = (name, ...args) => {
	const options = args.length === 1 ? void 0 : args[0];
	const evaluate = args[args.length - 1];
	return withFiber$1((fiber) => {
		const span = makeSpanUnsafe(fiber, name, options);
		const clock = fiber.getRef(ClockRef);
		const timingEnabled = fiber.getRef(TracerTimingEnabled$1);
		onExitUnsafe(fiber, (exit) => endSpan(span, exit, clock, timingEnabled));
		return evaluate(span);
	});
};
var provideParentSpan = provideService$1(ParentSpan);
var withParentSpan$1 = function() {
	const dataFirst = isEffect$1(arguments[0]);
	const span = dataFirst ? arguments[1] : arguments[0];
	let options = dataFirst ? arguments[2] : arguments[1];
	let provideStackFrame = identity;
	if (span._tag === "Span") {
		options = addSpanStackTrace(options);
		provideStackFrame = provideSpanStackFrame(span.name, options?.captureStackTrace);
	}
	if (dataFirst) return provideParentSpan(provideStackFrame(arguments[0]), span);
	return (self) => provideParentSpan(provideStackFrame(self), span);
};
var ClockRef = Reference("effect/Clock", { defaultValue: () => new ClockImpl() });
var MAX_TIMER_MILLIS = 2 ** 31 - 1;
var ClockImpl = class {
	currentTimeMillisUnsafe() {
		return Date.now();
	}
	currentTimeMillis = sync$1(() => this.currentTimeMillisUnsafe());
	currentTimeNanosUnsafe() {
		return wallTimeNanos();
	}
	currentTimeNanos = sync$1(() => this.currentTimeNanosUnsafe());
	monotonicTimeNanosUnsafe() {
		return monotonicNowNanos();
	}
	monotonicTimeNanos = sync$1(() => this.monotonicTimeNanosUnsafe());
	sleep(duration) {
		return this.sleepMillis(toMillis(duration));
	}
	sleepMillis(millis) {
		if (millis <= 0) return yieldNow;
		else if (!Number.isFinite(millis)) return never;
		return callbackNoSignal((resume) => {
			const continuation = millis > MAX_TIMER_MILLIS ? this.sleepMillis(millis - MAX_TIMER_MILLIS) : void_$2;
			const handle = setTimeout(() => resume(continuation), Math.min(millis, MAX_TIMER_MILLIS));
			return sync$1(() => clearTimeout(handle));
		});
	}
};
var nanosPerMilli = BigInt(1e6);
var monotonicNowNanos = function() {
	const processHrtime = globalThis.process?.hrtime;
	if (typeof processHrtime?.bigint === "function") return () => processHrtime.bigint();
	if (typeof performance !== "undefined" && typeof performance.now === "function") return () => BigInt(Math.round(performance.now() * 1e6));
	let previous = BigInt(0);
	return () => {
		const current = BigInt(Date.now()) * nanosPerMilli;
		if (current > previous) previous = current;
		return previous;
	};
}();
var wallTimeNanos = function() {
	const reanchorThresholdNanos = BigInt(1e9);
	let origin;
	return () => {
		const monotonic = monotonicNowNanos();
		const wall = BigInt(Date.now()) * nanosPerMilli;
		if (origin === void 0) origin = wall - monotonic;
		else {
			const projected = origin + monotonic;
			if ((wall > projected ? wall - projected : projected - wall) > reanchorThresholdNanos) origin = wall - monotonic;
		}
		return origin + monotonic;
	};
}();
var clockWith = (f) => withFiber$1((fiber) => f(fiber.getRef(ClockRef)));
var sleep$1 = (duration) => clockWith((clock) => clock.sleep(fromInputUnsafe$1(duration)));
var currentTimeMillis$1 = clockWith((clock) => clock.currentTimeMillis);
var AsyncFiberErrorTypeId = "~effect/Cause/AsyncFiberError";
var AsyncFiberError = class extends TaggedError$2("AsyncFiberError") {
	[AsyncFiberErrorTypeId] = AsyncFiberErrorTypeId;
	constructor(fiber) {
		super({
			message: "An asynchronous Effect was executed with Effect.runSync",
			fiber
		});
	}
};
var UnknownErrorTypeId = "~effect/Cause/UnknownError";
var UnknownError = class extends TaggedError$2("UnknownError") {
	[UnknownErrorTypeId] = UnknownErrorTypeId;
	constructor(cause, message) {
		super({
			message,
			cause
		});
	}
};
var ConsoleRef = Reference("effect/Console", { defaultValue: () => globalThis.console });
var logLevelToOrder = (level) => {
	switch (level) {
		case "All": return Number.MIN_SAFE_INTEGER;
		case "Fatal": return 5e4;
		case "Error": return 4e4;
		case "Warn": return 3e4;
		case "Info": return 2e4;
		case "Debug": return 1e4;
		case "Trace": return 0;
		case "None": return Number.MAX_SAFE_INTEGER;
	}
};
var isLogLevelGreaterThan = isGreaterThan$1(mapInput(Number$4, logLevelToOrder));
var CurrentLoggers = Reference("effect/Logger/CurrentLoggers", { defaultValue: () => new Set([defaultLogger, tracerLogger]) });
var LogToStderr = Reference("effect/Logger/LogToStderr", { defaultValue: constFalse });
var LoggerProto = {
	["~effect/Logger"]: {
		_Message: identity,
		_Output: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var loggerMake = (log) => {
	const self = Object.create(LoggerProto);
	self.log = log;
	return self;
};
var formatLabel = (key) => key.replace(/[\s="]/g, "_");
var formatLogSpan = (self, now) => {
	return `${formatLabel(self[0])}=${now - self[1]}ms`;
};
var logWithLevel = (level) => (...message) => {
	let cause = void 0;
	for (let i = 0, len = message.length; i < len; i++) {
		const msg = message[i];
		if (isCause(msg)) {
			if (cause) message.splice(i, 1);
			else message = message.slice(0, i).concat(message.slice(i + 1));
			cause = cause ? causeFromReasons(cause.reasons.concat(msg.reasons)) : msg;
			i--;
		}
	}
	if (cause === void 0) cause = causeEmpty;
	return withFiber$1((fiber) => {
		const logLevel = level ?? fiber.cache.logLevel;
		if (isLogLevelGreaterThan(fiber.cache.minimumLogLevel, logLevel)) return void_$2;
		const clock = fiber.getRef(ClockRef);
		const loggers = fiber.getRef(CurrentLoggers);
		if (loggers.size > 0) {
			const date = new Date(clock.currentTimeMillisUnsafe());
			for (const logger of loggers) logger.log({
				cause,
				fiber,
				date,
				logLevel,
				message
			});
		}
		return void_$2;
	});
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
var defaultDateFormat = (date) => `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}:${date.getSeconds().toString().padStart(2, "0")}.${date.getMilliseconds().toString().padStart(3, "0")}`;
var defaultLogger = loggerMake(({ cause, date, fiber, logLevel, message }) => {
	const message_ = Array.isArray(message) ? message.slice() : [message];
	if (cause.reasons.length > 0) message_.push(causePretty(cause));
	const now = date.getTime();
	const spans = fiber.getRef(CurrentLogSpans);
	let spanString = "";
	for (const span of spans) spanString += ` ${formatLogSpan(span, now)}`;
	const annotations = fiber.getRef(CurrentLogAnnotations);
	if (Object.keys(annotations).length > 0) message_.push(annotations);
	const console = fiber.getRef(ConsoleRef);
	(fiber.getRef(LogToStderr) ? console.error : console.log)(`[${defaultDateFormat(date)}] ${logLevel.toUpperCase()} (#${fiber.id})${spanString}:`, ...message_);
});
var tracerLogger = loggerMake(({ cause, fiber, logLevel, message }) => {
	const clock = fiber.getRef(ClockRef);
	const annotations = fiber.getRef(CurrentLogAnnotations);
	const span = fiber.cache.span;
	if (span === void 0 || span._tag === "ExternalSpan" || span.status._tag === "Ended") return;
	const attributes = {};
	for (const [key, value] of Object.entries(annotations)) assignProperty(attributes, key, value);
	attributes["effect.fiberId"] = fiber.id;
	attributes["effect.logLevel"] = logLevel.toUpperCase();
	if (cause.reasons.length > 0) attributes["effect.cause"] = causePretty(cause);
	span.event(toStringUnknown(Array.isArray(message) && message.length === 1 ? message[0] : message), clock.currentTimeNanosUnsafe(), attributes);
});
function interruptChildrenPatch() {
	fiberMiddleware.interruptChildren ??= fiberInterruptChildren;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Cause.js
var isFailReason = isFailReason$1;
var isDieReason = isDieReason$1;
var fromReasons = causeFromReasons;
var fail$6 = causeFail;
var die$1 = causeDie;
var makeFailReason = (error) => new Fail(error);
var makeDieReason = (defect) => new Die(defect);
var hasInterruptsOnly = hasInterruptsOnly$1;
var map$2 = causeMap;
var squash = causeSquash;
var hasInterrupts = hasInterrupts$1;
var filterInterruptors = causeFilterInterruptors;
var isDone = isDone$1;
var done$1 = done$2;
var reasonAnnotations = reasonAnnotations$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Exit.js
var succeed$3 = exitSucceed;
var failCause$2 = exitFailCause;
var fail$5 = exitFail;
var void_$1 = exitVoid;
var isSuccess = exitIsSuccess;
var isFailure = exitIsFailure;
var DeferredProto = {
	["~effect/Deferred"]: {
		_A: identity,
		_E: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var DeferredImpl = function() {
	this.resumes = void 0;
	this.effect = void 0;
};
DeferredImpl.prototype = DeferredProto;
var makeUnsafe$5 = () => new DeferredImpl();
var make$23 = () => sync$1(() => makeUnsafe$5());
var _await = (self) => callbackNoSignal((resume) => {
	if (self.effect) return resume(self.effect);
	self.resumes ??= [];
	self.resumes.push(resume);
	return sync$1(() => {
		const resumes = self.resumes;
		if (resumes === void 0) return;
		const index = resumes.indexOf(resume);
		if (index >= 0) resumes.splice(index, 1);
	});
}, self);
var done = dual(2, (self, effect) => sync$1(() => doneUnsafe(self, effect)));
var doneUnsafe = (self, effect) => {
	if (self.effect) return false;
	self.effect = effect;
	if (self.resumes) {
		const resumes = self.resumes;
		self.resumes = void 0;
		for (let i = 0; i < resumes.length; i++) resumes[i](effect);
	}
	return true;
};
var into = dual(2, (self, deferred) => uninterruptibleMask$1((restore) => flatMap$1(exit$1(restore(self)), (exit) => done(deferred, exit))));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/References.js
var TracerEnabled = TracerEnabled$1;
var TracerTimingEnabled = TracerTimingEnabled$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Scope.js
var makeUnsafe$4 = scopeMakeUnsafe;
var provide$3 = provideScope;
var addFinalizerExit = scopeAddFinalizerExit;
var addFinalizer$1 = scopeAddFinalizer;
var forkUnsafe = scopeForkUnsafe;
var close = scopeClose;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Layer.js
var TypeId$34 = "~effect/Layer";
var MemoMapTypeId = "~effect/Layer/MemoMap";
var makeMemoMapEntry = (memoMap, layer) => {
	const entry = {
		observers: 0,
		deferred: makeUnsafe$5(),
		scope: makeUnsafe$4(),
		finalizer: (exit) => suspend$3(() => {
			if (--entry.observers > 0) return void_$2;
			memoMap.map.delete(layer);
			return close(entry.scope, exit);
		})
	};
	return entry;
};
var memoMapObserve = (entry, scope) => {
	if (scope.state._tag === "Closed") return false;
	entry.observers++;
	scopeAddFinalizerUnsafe(scope, {}, entry.finalizer);
	return true;
};
var LayerProto = {
	[TypeId$34]: {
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
	return onExit$2(build(memoMap, layerScope), (exit) => exit._tag === "Failure" ? close(layerScope, exit) : void_$2);
});
var fromBuildMemo = (build) => {
	const self = fromBuild((memoMap, scope) => memoMap.getOrElseMemoize(self, scope, build));
	return self;
};
var MemoMapImpl = class {
	get [MemoMapTypeId]() {
		return MemoMapTypeId;
	}
	parent;
	fresh;
	constructor(parent, fresh) {
		this.parent = parent;
		this.fresh = fresh;
	}
	map = new Map();
	get(layer, scope) {
		const local = this.map.get(layer);
		if (local) {
			memoMapObserve(local, scope);
			return local.deferred.effect ?? _await(local.deferred);
		}
		if (this.fresh?.has(layer)) return void 0;
		return this.parent?.get(layer, scope);
	}
	getOrElseMemoize(layer, scope, build) {
		return suspend$3(() => {
			let deferred;
			return onExitPrimitive$1(suspend$3(() => {
				const existing = this.get(layer, scope);
				if (existing) return existing;
				const entry = makeMemoMapEntry(this, layer);
				if (!memoMapObserve(entry, scope)) return build(this, scope);
				deferred = entry.deferred;
				this.map.set(layer, entry);
				return build(this, entry.scope);
			}), (exit) => {
				if (deferred) doneUnsafe(deferred, exit);
			});
		});
	}
};
var makeMemoMapUnsafe = () => new MemoMapImpl();
var forkMemoMapUnsafe = (parent, options) => new MemoMapImpl(parent, options?.fresh ? new Set(options.fresh) : void 0);
var CurrentMemoMap = class CurrentMemoMap extends Service()("effect/Layer/CurrentMemoMap") {
	static forkOrCreate(self, options) {
		const current = getOrUndefined(self, CurrentMemoMap);
		return current ? forkMemoMapUnsafe(current, options) : makeMemoMapUnsafe();
	}
};
var buildWithMemoMap = dual(3, (self, memoMap, scope) => provideService$1(map$3(suspend$3(() => self.build(memoMap, scope)), add(CurrentMemoMap, memoMap)), CurrentMemoMap, memoMap));
var buildWithScope = dual(2, (self, scope) => withFiber$1((fiber) => buildWithMemoMap(self, CurrentMemoMap.forkOrCreate(fiber.context), scope)));
var succeed$2 = function() {
	if (arguments.length === 1) return (resource) => succeedContext(make$26(arguments[0], resource));
	return succeedContext(make$26(arguments[0], arguments[1]));
};
var succeedContext = (context) => fromBuildUnsafe(constant(succeed$4(context)));
var effect = function() {
	if (arguments.length === 1) return (effect) => effectImpl(arguments[0], effect);
	return effectImpl(arguments[0], arguments[1]);
};
var effectImpl = (service, effect) => effectContext(map$3(effect, (value) => make$26(service, value)));
var effectContext = (effect) => fromBuildMemo((_, scope) => provide$3(effect, scope));
var mergeAllEffect = (layers, memoMap, scope) => {
	const parentScope = forkUnsafe(scope, "parallel");
	return forEach(layers, (layer) => layer.build(memoMap, forkUnsafe(parentScope, "sequential")), { concurrency: layers.length }).pipe(map$3((context) => mergeAll$1(...context)));
};
var mergeAll = (...layers) => fromBuildMemo((memoMap, scope) => mergeAllEffect(layers, memoMap, scope));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Clock.js
var Clock = ClockRef;
var currentTimeMillis = currentTimeMillis$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/dateTime.js
var TypeId$33 = "~effect/DateTime";
var TimeZoneTypeId = "~effect/DateTime/TimeZone";
var Proto$10 = {
	[TypeId$33]: TypeId$33,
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
	...Proto$10,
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
	...Proto$10,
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
var isDateTime$1 = (u) => hasProperty(u, TypeId$33);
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
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Pull.js
var catchDone = dual(2, (effect, f) => catchCauseFilter(effect, filterDoneLeftover, (l) => f(l)));
var isDoneCause = (cause) => cause.reasons.some(isDoneFailure);
var isDoneFailure = (failure) => failure._tag === "Fail" && isDone(failure.error);
var filterDone = (cause) => {
	let done;
	let hasFailure = false;
	for (const reason of cause.reasons) if (isDoneFailure(reason)) done ??= reason.error;
	else if (reason._tag !== "Interrupt") hasFailure = true;
	if (done === void 0) return fail$8(cause);
	return hasFailure ? fail$8(fromReasons(cause.reasons.filter((reason) => !isDoneFailure(reason)))) : succeed$5(done);
};
var filterDoneLeftover = (cause) => {
	const done = filterDone(cause);
	return isFailure$1(done) ? done : succeed$5(done.success.value);
};
var doneExitFromCause = (cause) => {
	const halt = filterDone(cause);
	return !isFailure$1(halt) ? succeed$3(halt.success.value) : failCause$2(halt.failure);
};
var matchEffect$1 = dual(2, (self, options) => matchCauseEffect$1(self, {
	onSuccess: options.onSuccess,
	onFailure: (cause) => {
		const halt = filterDone(cause);
		return !isFailure$1(halt) ? options.onDone(halt.success.value) : options.onFailure(halt.failure);
	}
}));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Schedule.js
var TypeId$32 = "~effect/Schedule";
var CurrentMetadata = Reference("effect/Schedule/CurrentMetadata", { defaultValue: constant({
	input: void 0,
	output: void 0,
	duration: zero$1,
	attempt: 0,
	start: 0,
	now: 0,
	elapsed: 0,
	elapsedSincePrevious: 0
}) });
var ScheduleProto = {
	[TypeId$32]: {
		_Out: identity,
		_In: identity,
		_Env: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var isSchedule = (u) => hasProperty(u, TypeId$32);
var fromStep = (step) => {
	const self = Object.create(ScheduleProto);
	self.step = step;
	return self;
};
var metadataFn = () => {
	let n = 0;
	let previous;
	let start;
	return (now, input) => {
		if (start === void 0) start = now;
		const elapsed = now - start;
		const elapsedSincePrevious = previous === void 0 ? 0 : now - previous;
		previous = now;
		return {
			input,
			attempt: ++n,
			start,
			now,
			elapsed,
			elapsedSincePrevious
		};
	};
};
var fromStepWithMetadata = (step) => fromStep(map$3(step, (f) => {
	const meta = metadataFn();
	return (now, input) => f(meta(now, input));
}));
var toStep = (schedule) => catchCause$1(schedule.step, (cause) => succeed$4(() => failCause$3(cause)));
var toStepWithMetadata = (schedule) => clockWith((clock) => map$3(toStep(schedule), (step) => {
	const metaFn = metadataFn();
	return (input) => suspend$3(() => {
		const now = clock.currentTimeMillisUnsafe();
		return flatMap$1(step(now, input), ([output, duration]) => {
			const meta = metaFn(now, input);
			meta.output = output;
			meta.duration = duration;
			return as$1(sleep$1(duration), meta);
		});
	});
}));
var passthrough$2 = (self) => fromStep(map$3(toStep(self), (step) => (now, input) => matchEffect$1(step(now, input), {
	onSuccess: (result) => succeed$4([input, result[1]]),
	onFailure: failCause$3,
	onDone: () => done$1(input)
})));
var spaced = (duration) => {
	const decoded = fromInputUnsafe$1(duration);
	return fromStepWithMetadata(succeed$4((meta) => succeed$4([meta.attempt - 1, decoded])));
};
var while_ = dual(2, (self, predicate) => fromStep(map$3(toStep(self), (step) => {
	const meta = metadataFn();
	return (now, input) => flatMap$1(step(now, input), (result) => {
		const [output, duration] = result;
		const eff = predicate({
			...meta(now, input),
			output,
			duration
		});
		return flatMap$1(isEffect$1(eff) ? eff : succeed$4(eff), (check) => check ? succeed$4(result) : done$1(output));
	});
})));
var forever$1 = spaced(zero$1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/layer.js
var provideLayer = (self, layer, options) => scopedWith((scope) => flatMap$1(options?.local ? buildWithMemoMap(layer, makeMemoMapUnsafe(), scope) : buildWithScope(layer, scope), (context) => provideContext$1(self, context)));
var provide$2 = dual((args) => isEffect$1(args[0]), (self, source, options) => isContext(source) ? provideContext$1(self, source) : provideLayer(self, Array.isArray(source) ? mergeAll(...source) : source, options));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schedule.js
var repeatOrElse = dual(3, (self, schedule, orElse) => flatMap$1(toStepWithMetadata(schedule), (step) => {
	let meta = CurrentMetadata.defaultValue();
	const loop = (input) => matchEffect$1(step(input), {
		onSuccess(meta_) {
			meta = meta_;
			return flatMap$1(provideService$1(self, CurrentMetadata, meta), loop);
		},
		onFailure: failCause$3,
		onDone: succeed$4
	});
	return catchCauseFilter(flatMap$1(provideService$1(self, CurrentMetadata, meta), loop), findRecoverableError, (error) => orElse(error, meta.attempt === 0 ? none() : some(meta)));
}));
var repeat$1 = dual(2, (self, options) => {
	return repeatOrElse(self, typeof options === "function" ? options(identity) : isSchedule(options) ? options : buildFromOptions(options), fail$7);
});
var passthroughForever = passthrough$2(forever$1);
var buildFromOptions = (options) => {
	let schedule = options.schedule ? passthrough$2(options.schedule) : passthroughForever;
	if (options.while) schedule = while_(schedule, ({ input }) => {
		const applied = options.while(input);
		return isEffect$1(applied) ? applied : succeed$4(applied);
	});
	if (options.until) schedule = while_(schedule, ({ input }) => {
		const applied = options.until(input);
		return isEffect$1(applied) ? map$3(applied, (b) => !b) : succeed$4(!applied);
	});
	if (options.times !== void 0) schedule = while_(schedule, ({ attempt }) => succeed$4(attempt <= options.times));
	return schedule;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/MutableHashMap.js
var TypeId$31 = "~effect/MutableHashMap";
var MutableHashMapProto = {
	[TypeId$31]: TypeId$31,
	[Symbol.iterator]() {
		return this.backing[Symbol.iterator]();
	},
	toString() {
		return `MutableHashMap(${format$1(Array.from(this))})`;
	},
	toJSON() {
		return {
			_id: "MutableHashMap",
			values: toJson(Array.from(this))
		};
	},
	[NodeInspectSymbol]() {
		return this.toJSON();
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var empty$5 = () => {
	const self = Object.create(MutableHashMapProto);
	self.backing = new Map();
	self.buckets = new Map();
	return self;
};
var get = dual(2, (self, key) => {
	if (self.backing.has(key)) return some(self.backing.get(key));
	else if (isSimpleKey(key)) return none();
	const hash$2 = hash(key);
	const bucket = self.buckets.get(hash$2);
	if (bucket === void 0) return none();
	return getFromBucket(self, bucket, key);
});
var isSimpleKey = (u) => typeof u !== "object" && typeof u !== "function";
var getFromBucket = (self, bucket, key) => {
	for (let i = 0, len = bucket.length; i < len; i++) if (equals$1(key, bucket[i])) {
		const refKey = bucket[i];
		return some(self.backing.get(refKey));
	}
	return none();
};
var has = dual(2, (self, key) => isSome(get(self, key)));
var set$1 = dual(3, (self, key, value) => {
	if (self.backing.has(key) || isSimpleKey(key)) {
		self.backing.set(key, value);
		return self;
	}
	const hash$4 = hash(key);
	const bucket = self.buckets.get(hash$4);
	if (bucket === void 0) {
		self.buckets.set(hash$4, [key]);
		self.backing.set(key, value);
		return self;
	}
	let refKey = getRefKey(bucket, key);
	if (refKey === void 0) {
		bucket.push(key);
		refKey = key;
	}
	self.backing.set(refKey, value);
	return self;
});
var getRefKey = (bucket, key) => {
	for (let i = 0, len = bucket.length; i < len; i++) if (equals$1(key, bucket[i])) return bucket[i];
};
var remove$1 = dual(2, (self, key_) => {
	if (isSimpleKey(key_)) {
		self.backing.delete(key_);
		return self;
	}
	const hash$1 = hash(key_);
	const bucket = self.buckets.get(hash$1);
	if (bucket === void 0) return self;
	for (let i = 0, len = bucket.length; i < len; i++) {
		const bkey = bucket[i];
		if (bkey === key_ || equals$1(key_, bkey)) {
			self.backing.delete(bkey);
			bucket.splice(i, 1);
			break;
		}
	}
	if (bucket.length === 0) self.buckets.delete(hash$1);
	return self;
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Effect.js
var isEffect = isEffect$1;
var all$1 = all$2;
var whileLoop = whileLoop$1;
var promise = promise$1;
var tryPromise = tryPromise$1;
var succeed$1 = succeed$4;
var suspend$2 = suspend$3;
var sync = sync$1;
var void_ = void_$2;
var callback = callback$1;
var gen = gen$1;
var fail$4 = fail$7;
var failCause$1 = failCause$3;
var failCauseSync = failCauseSync$1;
var die = die$2;
var try_ = try_$1;
var withFiber = withFiber$1;
var fromResult = fromResult$1;
var flatMap = flatMap$1;
var flatten = flatten$1;
var andThen = andThen$1;
var tap = tap$1;
var option$1 = option$2;
var exit = exit$1;
var map$1 = map$3;
var as = as$1;
var asVoid = asVoid$1;
var catch_ = catch_$1;
var catchCause = catchCause$1;
var mapError = mapError$1;
var orDie = orDie$1;
var tapError = tapError$1;
var orElseSucceed = orElseSucceed$1;
var timeoutOption = timeoutOption$1;
var sleep = sleep$1;
var matchCauseEffect = matchCauseEffect$1;
var matchEffect = matchEffect$2;
var context = context$1;
var contextWith = contextWith$1;
var provide$1 = provide$2;
var provideContext = provideContext$1;
var updateContext$1 = updateContext$2;
var provideService = provideService$1;
var scoped = scoped$1;
var acquireRelease = acquireRelease$1;
var acquireUseRelease = acquireUseRelease$1;
var addFinalizer = addFinalizer$2;
var ensuring$2 = ensuring$3;
var onError = onError$1;
var onExitPrimitive = onExitPrimitive$1;
var onExit$1 = onExit$2;
var cached = cached$1;
var interrupt$1 = interrupt$2;
var onInterrupt = onInterrupt$1;
var uninterruptibleMask = uninterruptibleMask$1;
var forever = forever$2;
var repeat = repeat$1;
var useSpan = useSpan$1;
var withParentSpan = withParentSpan$1;
var forkChild = forkChild$1;
var forkIn = forkIn$1;
var forkScoped = forkScoped$1;
var runFork = runFork$1;
var runForkWith = runForkWith$1;
var runCallbackWith = runCallbackWith$1;
var runCallback = runCallback$1;
var runPromise = runPromise$1;
var runPromiseWith = runPromiseWith$1;
var runPromiseExit = runPromiseExit$1;
var runPromiseExitWith = runPromiseExitWith$1;
var runSync$1 = runSync$2;
var runSyncWith = runSyncWith$1;
var runSyncExit = runSyncExit$1;
var runSyncExitWith = runSyncExitWith$1;
var fnUntraced = fnUntraced$1;
var logWarning = logWithLevel("Warn");
var logError = logWithLevel("Error");
var logInfo = logWithLevel("Info");
var logDebug = logWithLevel("Debug");
var mapEager = mapEager$1;
var flatMapEager = flatMapEager$1;
var catchEager = catchEager$1;
var fnUntracedEager = fnUntracedEager$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Fiber.js
var await_ = fiberAwait;
var interrupt = fiberInterrupt;
var interruptAll = fiberInterruptAll;
var runIn = fiberRunIn;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/MutableList.js
var Empty$1 = Symbol.for("effect/MutableList/Empty");
var make$21 = () => ({
	head: void 0,
	tail: void 0,
	length: 0
});
var compactHead = (self) => {
	const head = self.head;
	if (head.offset >= 1024 && head === self.tail && head.mutable && (head.array.length - head.offset) * 8 <= head.offset) self.head = self.tail = {
		array: head.array.slice(head.offset),
		mutable: true,
		offset: 0,
		next: void 0
	};
};
var emptyBucket = () => ({
	array: [],
	mutable: true,
	offset: 0,
	next: void 0
});
var append = (self, message) => {
	if (!self.tail) self.head = self.tail = emptyBucket();
	else if (!self.tail.mutable) {
		self.tail.next = emptyBucket();
		self.tail = self.tail.next;
	}
	self.tail.array.push(message);
	self.length++;
};
var clear = (self) => {
	self.head = self.tail = void 0;
	self.length = 0;
};
var takeNVoid = (self, n) => {
	n = normalize$1(n);
	if (n <= 0 || !self.head) return;
	n = Math.min(n, self.length);
	if (n === self.length && self.head?.offset === 0 && !self.head.next) {
		clear(self);
		return;
	}
	let count = 0;
	let chunk = self.head;
	while (chunk) {
		const size = chunk.array.length - chunk.offset;
		if (count + size > n) {
			chunk.offset += n - count;
			self.head = chunk;
			self.length -= n;
			compactHead(self);
			return;
		}
		count += size;
		chunk = chunk.next;
	}
	clear(self);
};
var take$1 = (self) => {
	if (!self.head) return Empty$1;
	const message = self.head.array[self.head.offset];
	if (self.head.mutable) self.head.array[self.head.offset] = void 0;
	self.head.offset++;
	self.length--;
	if (self.head.offset === self.head.array.length) {
		if (self.head.next) self.head = self.head.next;
		else clear(self);
	} else compactHead(self);
	return message;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Queue.js
var TypeId$30 = "~effect/Queue";
var EnqueueTypeId = "~effect/Queue/Enqueue";
var DequeueTypeId = "~effect/Queue/Dequeue";
var variance = {
	_A: identity,
	_E: identity
};
var QueueProto = {
	[TypeId$30]: variance,
	[EnqueueTypeId]: variance,
	[DequeueTypeId]: variance,
	...PipeInspectableProto,
	toJSON() {
		return {
			_id: "effect/Queue",
			state: this.state._tag,
			size: sizeUnsafe(this)
		};
	}
};
var make$20 = (options) => withFiber$1((fiber) => {
	const self = Object.create(QueueProto);
	self.dispatcher = fiber.currentDispatcher;
	self.capacity = options?.capacity ?? Number.POSITIVE_INFINITY;
	self.strategy = options?.strategy ?? "suspend";
	self.messages = make$21();
	self.scheduleRunning = false;
	self.state = {
		_tag: "Open",
		takers: new Set(),
		offers: new Set(),
		awaiters: new Set()
	};
	return succeed$4(self);
});
var bounded = (capacity) => make$20({ capacity });
var offer = dual(2, (self, message) => self.strategy === "suspend" ? offerOrWait(self, message) : suspend$3(() => offerUnsafe(self, message) ? exitTrue : exitFalse));
var offerUnsafe = (self, message) => {
	if (self.state._tag !== "Open") return false;
	else if (self.messages.length >= self.capacity) {
		if (self.capacity <= 0 && self.state.takers.size > (self.strategy === "sliding" ? 0 : self.messages.length)) {
			append(self.messages, message);
			if (self.strategy === "sliding") takeNVoid(self.messages, self.messages.length - self.state.takers.size);
			releaseTakers(self);
			return true;
		} else if (self.strategy === "sliding") {
			if (self.capacity > 0) {
				take$1(self.messages);
				append(self.messages, message);
			}
			return true;
		}
		return false;
	}
	append(self.messages, message);
	scheduleReleaseTaker(self);
	return true;
};
var failCause = dual(2, (self, cause) => sync$1(() => failCauseUnsafe(self, cause)));
var failCauseUnsafe = (self, cause) => {
	if (self.state._tag !== "Open") return false;
	const fail = exitZipRight(exitFailCause(cause), exitFailDone);
	if (self.state.offers.size === 0 && self.messages.length === 0) {
		finalize(self, fail);
		return true;
	}
	self.state = {
		...self.state,
		_tag: "Closing",
		exit: fail
	};
	scheduleReleaseTaker(self);
	return true;
};
var shutdown = (self) => sync$1(() => shutdownUnsafe(self));
var shutdownUnsafe = (self) => {
	if (self.state._tag === "Done") return false;
	clear(self.messages);
	const offers = self.state.offers;
	finalize(self, self.state._tag === "Open" ? exitInterrupt : self.state.exit);
	for (const entry of offers) resumeUnoffered(entry);
	return true;
};
var take = makePrimitive({
	op: "QueueTake",
	[evaluate](fiber) {
		const self = this[args];
		const exit = takeUnsafe(self);
		return exit !== void 0 ? exit[evaluate](fiber) : andThen$1(awaitTake(self, () => canTake(self, 1)), take(self));
	}
});
var takeUnsafe = (self) => {
	if (self.state._tag === "Done") return self.state.exit;
	if (self.messages.length > 0) {
		const message = take$1(self.messages);
		releaseCapacity(self);
		return exitSucceed(message);
	} else if (self.capacity <= 0 && self.state.offers.size > 0) {
		const message = takeOfferUnsafe(self.state.offers);
		releaseCapacity(self);
		return exitSucceed(message);
	}
};
var sizeUnsafe = (self) => self.state._tag === "Done" ? 0 : self.messages.length;
var exitFalse = exitSucceed(false);
var exitTrue = exitSucceed(true);
var exitFailDone = exitFail(Done());
var exitInterrupt = exitInterrupt$1();
var releaseTakers = (self) => {
	if (self.state._tag === "Done" || self.state.takers.size === 0) return;
	for (const taker of self.state.takers) {
		if (!taker.ready()) continue;
		self.state.takers.delete(taker);
		taker.resume(exitVoid);
		if (self.messages.length === 0) break;
	}
};
var scheduleReleaseTaker = (self) => {
	if (self.scheduleRunning || self.state._tag === "Done" || self.state.takers.size === 0) return;
	self.scheduleRunning = true;
	self.dispatcher.scheduleTask(() => {
		self.scheduleRunning = false;
		releaseTakers(self);
	}, 0);
};
var canTake = (self, min) => self.messages.length >= (self.state._tag === "Closing" ? 1 : Math.min(min, self.capacity || 1)) || self.capacity <= 0 && self.state._tag !== "Done" && self.state.offers.size > 0;
var awaitTake = (self, ready) => callbackNoSignal((resume) => {
	if (self.state._tag === "Done") return resume(self.state.exit);
	if (ready()) return resume(exitVoid);
	const taker = {
		ready,
		resume
	};
	self.state.takers.add(taker);
	return sync$1(() => {
		if (self.state._tag !== "Done") self.state.takers.delete(taker);
	});
}, self);
var offerOrWait = (self, message) => callbackNoSignal((resume) => offerUnsafe(self, message) ? resume(exitTrue) : waitToOffer(self, {
	_tag: "Single",
	message,
	resume
}), self);
var waitToOffer = (self, entry) => {
	if (self.state._tag !== "Open") return resumeUnoffered(entry);
	const offers = self.state.offers;
	offers.add(entry);
	return sync$1(() => {
		if (self.state._tag === "Done") return;
		offers.delete(entry);
		if (self.state._tag === "Closing" && offers.size === 0 && self.messages.length === 0) finalize(self, self.state.exit);
	});
};
var resumeUnoffered = (entry) => entry._tag === "Single" ? entry.resume(exitFalse) : entry.resume(exitSucceed(entry.remaining.slice(entry.offset)));
var takeOfferUnsafe = (offers) => {
	const entry = offers.values().next().value;
	if (entry._tag === "Single") {
		offers.delete(entry);
		entry.resume(exitTrue);
		return entry.message;
	}
	const message = entry.remaining[entry.offset++];
	if (entry.offset === entry.remaining.length) {
		offers.delete(entry);
		entry.resume(exitSucceed([]));
	}
	return message;
};
var releaseCapacity = (self) => {
	if (self.state._tag === "Done") return isDoneCause(self.state.exit.cause);
	else if (self.state.offers.size === 0) {
		if (self.state._tag === "Closing" && self.messages.length === 0) {
			finalize(self, self.state.exit, true);
			return isDoneCause(self.state.exit.cause);
		}
		return false;
	}
	for (const entry of self.state.offers) {
		let n = self.capacity - self.messages.length;
		if (n <= 0) break;
		else if (entry._tag === "Single") {
			append(self.messages, entry.message);
			self.state.offers.delete(entry);
			entry.resume(exitTrue);
		} else {
			for (; entry.offset < entry.remaining.length; entry.offset++) {
				if (n === 0) return false;
				append(self.messages, entry.remaining[entry.offset]);
				n--;
			}
			self.state.offers.delete(entry);
			entry.resume(exitSucceed([]));
		}
		const state = self.state;
		if (state._tag === "Done") return isDoneCause(state.exit.cause);
	}
	return false;
};
var finalize = (self, exit, deferNotify = false) => {
	if (self.state._tag === "Done") return;
	const openState = self.state;
	self.state = {
		_tag: "Done",
		exit
	};
	if (openState.takers.size === 0 && openState.awaiters.size === 0) return;
	const notify = () => {
		for (const taker of openState.takers) taker.resume(exit);
		openState.takers.clear();
		for (const awaiter of openState.awaiters) awaiter(exit);
		openState.awaiters.clear();
	};
	if (deferNotify) self.dispatcher.scheduleTask(notify, 0);
	else notify();
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Semaphore.js
var firstAvailableWaiter = (self) => {
	if (self.free < self.waiterPermitsLowerBound) return void 0;
	for (const waiter of self.waiters) if (waiter.permits <= self.free) return waiter;
};
var takePermits = (self, n, onAcquire, restore = identity, spanName, options) => withFiber$1((fiber) => {
	if (self.free >= n && firstAvailableWaiter(self) === void 0) {
		self.taken += n;
		return onAcquire(fiber);
	}
	const span = spanName === void 0 ? void 0 : makeSpanUnsafe(fiber, spanName, options);
	const waiter = {
		permits: n,
		resume: void 0
	};
	const remove = (exit) => {
		if (self.waiters.delete(waiter)) {
			if (self.waiters.size === 0) self.waiterPermitsLowerBound = 1e400;
			self.releaseUnsafe(fiber, 0);
			if (span) endSpanUnsafe(span, exit, fiber.getRef(ClockRef), fiber.getRef(TracerTimingEnabled$1));
		}
	};
	self.waiters.add(waiter);
	if (n < self.waiterPermitsLowerBound) self.waiterPermitsLowerBound = n;
	onExitUnsafe(fiber, remove);
	const wait = restore(callbackNoSignal((resume) => {
		if (firstAvailableWaiter(self) === waiter) resume(void_$2);
		else waiter.resume = resume;
	}, self));
	const claim = withFiber$1(() => {
		if (firstAvailableWaiter(self) !== waiter) return loop;
		self.taken += n;
		const acquired = onAcquire(fiber);
		remove(exitVoid);
		return acquired;
	});
	const loop = flatMap$1(wait, () => claim);
	return loop;
});
var TypeId$29 = "~effect/Semaphore";
var withPermitsImpl = (self, n, spanName, options) => (effect) => uninterruptibleMask$1((restore) => takePermits(self, n, (fiber) => {
	onExitUnsafe(fiber, () => {
		self.releaseUnsafe(fiber, n);
	});
	return restore(effect);
}, restore, spanName, options));
var SemaphoreImpl = class {
	[TypeId$29] = TypeId$29;
	waiters = new Set();
	waiterPermitsLowerBound = 1e400;
	taken = 0;
	permits;
	constructor(permits) {
		this.permits = permits;
	}
	get free() {
		return this.permits - this.taken;
	}
	take(n) {
		return takePermits(this, n, () => succeed$4(n));
	}
	takeScoped(n) {
		return uninterruptibleMask$1((restore) => flatMap$1(scope, (scope) => takePermits(this, n, () => scopeAddFinalizer(scope, this.release(n)), restore)));
	}
	takeIfAvailable(n) {
		return suspend$3(() => {
			if (this.free < n) return succeed$4(false);
			this.taken += n;
			return succeed$4(true);
		});
	}
	releaseUnsafe(fiber, n) {
		this.taken -= n;
		if (this.waiters.size > 0) fiber.currentDispatcher.scheduleTask(() => {
			let remaining = this.free;
			const woken = [];
			for (const waiter of this.waiters) {
				if (remaining < this.waiterPermitsLowerBound) break;
				if (waiter.permits > remaining) continue;
				remaining -= waiter.permits;
				woken.push(waiter);
			}
			for (const waiter of woken) {
				if (!this.waiters.has(waiter)) continue;
				const resume = waiter.resume;
				waiter.resume = void 0;
				resume?.(void_$2);
			}
		}, 0);
		return this.free;
	}
	resize(permits) {
		return withFiber$1((fiber) => {
			this.permits = permits;
			if (this.free < 0) return void_$2;
			this.releaseUnsafe(fiber, 0);
			return void_$2;
		});
	}
	release(n) {
		return withFiber$1((fiber) => succeed$4(this.releaseUnsafe(fiber, n)));
	}
	get releaseAll() {
		return withFiber$1((fiber) => succeed$4(this.releaseUnsafe(fiber, this.taken)));
	}
	withPermits(n) {
		return withPermitsImpl(this, n);
	}
	withPermit = this.withPermits(1);
	withPermitsIfAvailable(n) {
		return (self) => uninterruptibleMask$1((restore) => {
			if (this.free < n) return succeedNone;
			this.taken += n;
			return onExitPrimitive$1(restore(asSome(self)), () => {
				this.releaseUnsafe(getCurrentFiber(), n);
			}, true);
		});
	}
};
var make$19 = (permits) => sync$1(() => new SemaphoreImpl(permits));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/BigDecimal.js
var TypeId$28 = "~effect/BigDecimal";
var BigDecimalProto = {
	[TypeId$28]: TypeId$28,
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
var isBigDecimal = (u) => hasProperty(u, TypeId$28);
var make$18 = (value, scale) => {
	if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`);
	const o = Object.create(BigDecimalProto);
	o.value = value;
	o.scale = scale;
	return o;
};
var makeNormalized = (value, scale) => {
	const o = make$18(value, scale);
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
	return String$6(selfDigits.padEnd(length, "0"), thatDigits.padEnd(length, "0"));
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
var make$17 = (value) => value;
var invalid$1 = (message) => {
	throw new Error(`Invalid ByteSize: ${message}`);
};
var fromNumber = (input) => {
	if (!Number.isSafeInteger(input) || input < 0) return invalid$1(`expected a non-negative safe integer, received ${input}`);
	return make$17(BigInt(input));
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
	return make$17(value);
};
var fromInputUnsafe = (input) => {
	switch (typeof input) {
		case "bigint":
			if (input < bigint0) return invalid$1(`expected a non-negative bigint, received ${input}`);
			return make$17(input);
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
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/Cookies.js
var TypeId$27 = "~effect/http/Cookies";
var CookieTypeId = "~effect/http/Cookies/Cookie";
var Proto$9 = {
	[TypeId$27]: TypeId$27,
	...BaseProto,
	toJSON() {
		return {
			_id: "effect/Cookies",
			cookies: this.cookies.map((cookie) => cookie.toJSON())
		};
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var make$15 = (cookies) => {
	const self = Object.create(Proto$9);
	self.cookies = cookies;
	return self;
};
var fromIterable = (cookies) => setAllCookie(empty$4, cookies);
var fromSetCookie = (headers) => {
	const arrayHeaders = typeof headers === "string" ? [headers] : headers;
	const cookies = [];
	for (const header of arrayHeaders) {
		const cookie = parseSetCookie(header.trim());
		if (cookie) cookies.push(cookie);
	}
	return fromIterable(cookies);
};
var cookieDomain = (cookie) => cookie.options?.domain?.replace(/^\./, "").toLowerCase() || void 0;
function parseSetCookie(header) {
	const parts = header.split(";").map((_) => _.trim()).filter((_) => _ !== "");
	if (parts.length === 0) return;
	const firstEqual = parts[0].indexOf("=");
	if (firstEqual === -1) return;
	const name = parts[0].slice(0, firstEqual).replace(cookieWhitespaceRegExp, "");
	if (!cookieNameRegExp.test(name)) return;
	const valueEncoded = parts[0].slice(firstEqual + 1).replace(cookieWhitespaceRegExp, "");
	const value = tryDecodeURIComponent(valueEncoded);
	if (parts.length === 1) return Object.assign(Object.create(CookieProto), {
		name,
		value,
		valueEncoded
	});
	const options = {};
	for (let i = 1; i < parts.length; i++) {
		const part = parts[i];
		const equalIndex = part.indexOf("=");
		const key = equalIndex === -1 ? part : part.slice(0, equalIndex).trim();
		const value = equalIndex === -1 ? void 0 : part.slice(equalIndex + 1).trim();
		switch (key.toLowerCase()) {
			case "domain": {
				if (value === void 0) break;
				const domain = value.trim().replace(/^\./, "");
				if (domain) options.domain = domain;
				break;
			}
			case "expires": {
				if (value === void 0) break;
				const date = new Date(value);
				if (!isNaN(date.getTime())) options.expires = date;
				break;
			}
			case "max-age":
				if (value === void 0 || !maxAgeRegExp.test(value)) break;
				options.maxAge = seconds(parseInt(value, 10));
				break;
			case "path":
				if (value === void 0) break;
				if (value[0] === "/") options.path = value;
				break;
			case "priority":
				if (value === void 0) break;
				switch (value.toLowerCase()) {
					case "low":
						options.priority = "low";
						break;
					case "medium":
						options.priority = "medium";
						break;
					case "high": options.priority = "high";
				}
				break;
			case "httponly":
				options.httpOnly = true;
				break;
			case "secure":
				options.secure = true;
				break;
			case "partitioned":
				options.partitioned = true;
				break;
			case "samesite":
				if (value === void 0) break;
				switch (value.toLowerCase()) {
					case "lax":
						options.sameSite = "lax";
						break;
					case "strict":
						options.sameSite = "strict";
						break;
					case "none": options.sameSite = "none";
				}
		}
	}
	return Object.assign(Object.create(CookieProto), {
		name,
		value,
		valueEncoded,
		options: Object.keys(options).length > 0 ? options : void 0
	});
}
var empty$4 = make$15([]);
var cookieNameRegExp = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
var cookieWhitespaceRegExp = /^[\t ]+|[\t ]+$/g;
var maxAgeRegExp = /^-?[0-9]+$/;
var CookieProto = {
	[CookieTypeId]: CookieTypeId,
	...BaseProto,
	toJSON() {
		return {
			_id: "effect/Cookies/Cookie",
			name: this.name,
			value: this.value,
			options: this.options
		};
	}
};
var setAllCookie = dual(2, (self, cookies) => {
	const result = self.cookies.slice();
	for (const cookie of cookies) {
		const domain = cookieDomain(cookie);
		const path = cookie.options?.path;
		const index = result.findIndex((existing) => existing.name === cookie.name && existing.options?.path === path && cookieDomain(existing) === domain);
		if (index !== -1) result.splice(index, 1);
		result.push(cookie);
	}
	return make$15(result);
});
var tryDecodeURIComponent = (str) => {
	try {
		return decodeURIComponent(str);
	} catch (_) {
		return str;
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/redacted.js
var redactedRegistry = new WeakMap();
var value$1 = (self) => {
	if (redactedRegistry.has(self)) return redactedRegistry.get(self);
	else throw new Error("Unable to get redacted value" + (self.label ? ` with label: "${self.label}"` : ""));
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Redacted.js
var TypeId$26 = "~effect/Redacted";
var isRedacted = (u) => hasProperty(u, TypeId$26);
var make$14 = (value, options) => {
	const self = Object.create(Proto$8);
	if (options?.label) self.label = options.label;
	redactedRegistry.set(self, value);
	return self;
};
var Proto$8 = {
	[TypeId$26]: { _A: (_) => _ },
	label: void 0,
	...PipeInspectableProto,
	toJSON() {
		return this.toString();
	},
	toString() {
		return `<redacted${isString$1(this.label) ? ":" + this.label : ""}>`;
	},
	[symbol$1]() {
		return hash(redactedRegistry.get(this));
	},
	[symbol](that) {
		return isRedacted(that) && equals$1(redactedRegistry.get(this), redactedRegistry.get(that));
	}
};
var value = value$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/Headers.js
var TypeId$25 = Symbol.for("~effect/http/Headers");
var Proto$7 = Object.defineProperties(Object.create(null), {
	[TypeId$25]: { value: TypeId$25 },
	[symbolRedactable]: { value(context) {
		return redact$1(this, get$1(context, CurrentRedactedNames$1));
	} },
	toJSON: { value() {
		return redact$2(this);
	} },
	[symbol]: { value(that) {
		return Equivalence$2(this, that);
	} },
	[symbol$1]: { value() {
		return structure(this);
	} },
	toString: { value: BaseProto.toString },
	[NodeInspectSymbol]: { value: BaseProto[NodeInspectSymbol] }
});
var make$13 = (input) => Object.assign(Object.create(Proto$7), input);
var Equivalence$2 = makeEquivalence$1(strictEqual());
var empty$3 = Object.create(Proto$7);
var fromInput$1 = (input) => {
	if (input === void 0) return empty$3;
	else if (Symbol.iterator in input) {
		const out = Object.create(Proto$7);
		for (const [k, v] of input) {
			const key = k.toLowerCase();
			out[key] = key in out ? `${out[key]}, ${v}` : v;
		}
		return out;
	}
	const out = Object.create(Proto$7);
	for (const [k, v] of Object.entries(input)) if (Array.isArray(v)) out[k.toLowerCase()] = v.join(", ");
	else if (v !== void 0) out[k.toLowerCase()] = v;
	return out;
};
var fromRecordUnsafe = (input) => Object.setPrototypeOf(input, Proto$7);
var set = dual(3, (self, key, value) => {
	const out = make$13(self);
	out[key.toLowerCase()] = value;
	return out;
});
var setAll$1 = dual(2, (self, headers) => make$13({
	...self,
	...fromInput$1(headers)
}));
var merge$1 = dual(2, (self, headers) => {
	const out = make$13(self);
	Object.assign(out, headers);
	return out;
});
var remove = dual(2, (self, key) => {
	const out = make$13(self);
	delete out[key.toLowerCase()];
	return out;
});
var redact$1 = dual(2, (self, key) => {
	const out = { ...self };
	const modify = (key) => {
		if (typeof key === "string") {
			const k = key.toLowerCase();
			if (k in self) out[k] = make$14(self[k]);
		} else for (const name in self) if (name.search(key) !== -1) out[name] = make$14(self[name]);
	};
	if (Array.isArray(key)) for (let i = 0; i < key.length; i++) modify(key[i]);
	else modify(key);
	return out;
});
var isRedactedName$1 = (name, patterns) => {
	for (let i = 0; i < patterns.length; i++) {
		const pattern = patterns[i];
		if (typeof pattern === "string" ? equalsIgnoreCase(pattern, name) : name.search(pattern) !== -1) return true;
	}
	return false;
};
var equalsIgnoreCase = (a, b) => {
	const length = Math.min(a.length, b.length);
	for (let i = 0; i < length; i++) {
		const x = a.charCodeAt(i);
		const y = b.charCodeAt(i);
		if (x !== y) {
			if ((x | y) > 127) return a.toLowerCase() === b.toLowerCase();
			const lower = x | 32;
			if (lower !== (y | 32) || lower < 97 || lower > 122) return false;
		}
	}
	return a.length === b.length;
};
var CurrentRedactedNames$1 = Reference("effect/Headers/CurrentRedactedNames", { defaultValue: () => [
	"authorization",
	"cookie",
	"set-cookie",
	"x-api-key"
] });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/urlParams.js
var unwrap = (value$6) => typeof value$6 === "string" ? value$6 : value(value$6);
var stripSearchAndHash = (url) => {
	const queryIndex = url.indexOf("?");
	const hashIndex = url.indexOf("#");
	if (queryIndex === -1) return hashIndex === -1 ? url : url.slice(0, hashIndex);
	if (hashIndex === -1) return url.slice(0, queryIndex);
	return url.slice(0, Math.min(queryIndex, hashIndex));
};
var bodyDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
var fromBody = (bytes) => new URLSearchParams(bodyDecoder.decode(bytes).replace(/^\?/, "%3F"));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/UrlParams.js
var TypeId$24 = "~effect/http/UrlParams";
var isUrlParams = (u) => hasProperty(u, TypeId$24);
var Proto$6 = {
	...PipeInspectableProto,
	[TypeId$24]: TypeId$24,
	[Symbol.iterator]() {
		return this.params[Symbol.iterator]();
	},
	[symbolRedactable](context) {
		return {
			_id: "UrlParams",
			params: Object.fromEntries(redact(this, get$1(context, CurrentRedactedNames)))
		};
	},
	toJSON() {
		return redact$2(this);
	},
	[symbol](that) {
		return Equivalence$1(this, that);
	},
	[symbol$1]() {
		return array(this.params.flat());
	}
};
var make$12 = (params) => {
	const self = Object.create(Proto$6);
	self.params = params;
	return self;
};
var fromInput = (input) => {
	if (isUrlParams(input)) return input;
	const parsed = fromInputNested(input);
	const out = [];
	for (let i = 0; i < parsed.length; i++) if (Array.isArray(parsed[i][0])) {
		const [keys, value] = parsed[i];
		out.push([`${keys[0]}[${keys.slice(1).join("][")}]`, value]);
	} else out.push(parsed[i]);
	return make$12(out);
};
var fromInputNested = (input) => {
	const entries = typeof input[Symbol.iterator] === "function" ? fromIterable$1(input) : Object.entries(input);
	const out = [];
	for (const [key, value] of entries) if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) if (value[i] !== void 0) out.push([key, coerce(value[i])]);
	} else if (value !== null && typeof value === "object" && !isRedacted(value)) {
		const nested = fromInputNested(value);
		for (const [k, v] of nested) out.push([[key, ...typeof k === "string" ? [k] : k], v]);
	} else if (value !== void 0) out.push([key, coerce(value)]);
	return out;
};
var coerce = (value) => isRedacted(value) ? value : String(value);
var Equivalence$1 = make$28((a, b) => arrayEquivalence(a.params, b.params));
var arrayEquivalence = makeEquivalence(makeEquivalence$2([strictEqual(), asEquivalence()]));
var empty$2 = make$12([]);
var setAll = dual(2, (self, input) => {
	const params = fromInput(input).params.slice();
	const keys = new Set();
	for (let i = 0; i < params.length; i++) keys.add(params[i][0]);
	for (let i = 0; i < self.params.length; i++) {
		if (keys.has(self.params[i][0])) continue;
		params.push(self.params[i]);
	}
	return make$12(params);
});
var redact = dual(2, (self, key) => {
	const patterns = Array.isArray(key) ? key : [key];
	return self.params.map(([name, value]) => [name, typeof value === "string" && isRedactedName(name, patterns) ? make$14(value) : value]);
});
var isRedactedName = isRedactedName$1;
var redactUrl = (url, redactedNames = currentRedactedNames()) => {
	if (url.includes("@")) url = redactUserinfo(url);
	const queryStart = url.indexOf("?");
	if (queryStart === -1 || redactedNames.length === 0) return url;
	const hashStart = url.indexOf("#");
	if (hashStart !== -1 && hashStart < queryStart) return url;
	const queryEnd = hashStart === -1 ? url.length : hashStart;
	return url.slice(0, queryStart + 1) + redactQuery(url.slice(queryStart + 1, queryEnd), redactedNames) + url.slice(queryEnd);
};
var authorityStart = /^(?:(https?|ftp|wss?):[/\\]*|[a-z][a-z\d+.-]*:\/\/|[/\\]{2,})/i;
var specialAuthorityEnd = /[/\\?#]/;
var authorityEnd = /[/?#]/;
var redactUserinfo = (url) => {
	let normalized = "";
	const offsets = [];
	for (let i = 0; i < url.length; i++) {
		const code = url.charCodeAt(i);
		if (code === 9 || code === 10 || code === 13 || normalized === "" && code <= 32) continue;
		normalized += url[i];
		offsets.push(i);
	}
	const authority = authorityStart.exec(normalized);
	if (authority === null) return url;
	const start = authority[0].length;
	const special = authority[1] !== void 0 || !authority[0].includes(":");
	const rest = normalized.slice(start);
	const end = rest.search(special ? specialAuthorityEnd : authorityEnd);
	const userinfoEnd = (end === -1 ? rest : rest.slice(0, end)).lastIndexOf("@");
	return userinfoEnd === -1 ? url : url.slice(0, offsets[start]) + "REDACTED:REDACTED" + url.slice(offsets[start + userinfoEnd]);
};
var redactQuery = (query, redactedNames) => query.split("&").map((part) => {
	const index = part.indexOf("=");
	return index !== -1 && isRedactedName(decodeQueryKey(part.slice(0, index)), redactedNames) ? part.slice(0, index + 1) + "REDACTED" : part;
}).join("&");
var decodeQueryKey = (key) => {
	if (!key.includes("%") && !key.includes("+")) return key;
	try {
		return decodeURIComponent(key.replace(/\+/g, " "));
	} catch {
		return key;
	}
};
var currentRedactedNames = () => get$1(globalThis["~effect/Fiber/currentFiber"]?.context ?? empty$8(), CurrentRedactedNames);
var CurrentRedactedNames = Reference("effect/http/UrlParams/CurrentRedactedNames", { defaultValue: () => [
	"X-Amz-Signature",
	"X-Amz-Credential",
	"X-Amz-Security-Token",
	"AWSAccessKeyId",
	"Signature",
	"sig",
	"X-Goog-Signature"
] });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/annotations.js
function resolve$1(ast) {
	return ast.checks ? ast.checks[ast.checks.length - 1].annotations : ast.annotations;
}
var SENTINELS_ANNOTATION_KEY = "~sentinels";
var CONSTRUCTOR_ANNOTATION_KEY = "~constructor";
var getExpected = memoize((ast) => {
	const identifier = resolve$1(ast)?.identifier;
	if (typeof identifier === "string") return identifier;
	return ast.getExpected(getExpected);
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/parser.js
var missing = Symbol.for("effect/schema/parser/missing");
var succeed = succeed$3;
var missingExit = succeed(missing);
var sameExit = Object.assign(succeed(missing), { [missing]: true });
var isSameExit = (result) => result[missing] === true;
var toOption = (value) => value === missing ? none() : some(value);
var fromOptionExit = (option) => option._tag === "None" ? missingExit : succeed(option.value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaIssue.js
var TypeId$23 = "~effect/SchemaIssue/Issue";
function isIssue(u) {
	return hasProperty(u, TypeId$23) && u[TypeId$23] === TypeId$23;
}
function hasInput(issue) {
	return Object.hasOwn(issue, "input");
}
var IssueNodeImpl = class {
	[TypeId$23] = TypeId$23;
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
		return out.length === 1 ? makeFilterIssue(out[0], input, options) : new Composite(ast, map$4(out, (entry) => makeFilterIssue(entry, input, options)), input, options);
	}
	return makeSingle(out, input, options);
}
var defaultLeafHook = (issue) => {
	const message = findMessage(issue);
	if (message !== void 0) return message;
	switch (issue._tag) {
		case "InvalidType": return getExpectedMessage(getExpected(issue.ast), issue);
		case "InvalidValue": {
			const expected = findExpected(issue);
			if (expected !== void 0) return getExpectedMessage(expected, issue);
			const input = formatInput(issue);
			return input === void 0 ? "Expected a valid value" : `Invalid data ${input}`;
		}
		case "MissingKey": return "Missing key";
		case "UnexpectedKey": {
			const input = formatInput(issue);
			return input === void 0 ? "Expected no excess property" : `Unexpected key with value ${input}`;
		}
		case "Forbidden": return "Forbidden operation";
		case "OneOf": {
			const input = formatInput(issue);
			return input === void 0 ? "Expected exactly one member to match" : `Expected exactly one member to match the input ${input}`;
		}
	}
};
var defaultCheckHook = (issue) => findMessage(issue) ?? findMessage(issue.issue);
function formatInput(issue) {
	return hasInput(issue) ? format$1(issue.input) : void 0;
}
function findExpected(issue) {
	const expected = issue.annotations?.expected;
	return typeof expected === "string" ? expected : void 0;
}
function getExpectedMessage(expected, issue) {
	const input = formatInput(issue);
	return input === void 0 ? `Expected ${expected}` : `Expected ${expected}, got ${input}`;
}
function getFilterMessage(issue, checkHook) {
	const message = checkHook(issue);
	if (message !== void 0 || issue.issue._tag !== "InvalidValue") return message;
	const expected = findExpected(issue.issue);
	return expected === void 0 ? getExpectedMessage(formatCheck(issue.filter), issue) : getExpectedMessage(expected, issue.issue);
}
function formatCheck(check) {
	const expected = check.annotations?.expected;
	if (typeof expected === "string") return expected;
	switch (check._tag) {
		case "Filter": return "<filter>";
		case "FilterGroup": return check.checks.map((check) => formatCheck(check)).join(" & ");
	}
}
function makeFormatterDefault() {
	return (issue) => formatIssue(issue, "");
}
var defaultFormatter = makeFormatterDefault();
function formatIssue(issue, path, messageOverride) {
	let message;
	switch (issue._tag) {
		case "Filter": return formatIssue(issue.issue, path, messageOverride ?? getFilterMessage(issue, defaultCheckHook));
		case "Encoding": return formatIssue(issue.issue, path, messageOverride);
		case "Pointer": return formatIssue(issue.issue, path + formatPath(issue.path), messageOverride);
		case "Composite":
		case "AnyOf":
			if (issue._tag === "Composite" || issue.issues.length > 0) return issue.issues.map((issue) => formatIssue(issue, path, messageOverride)).join("\n");
			message = messageOverride ?? findMessage(issue) ?? getExpectedMessage(getExpected(issue.ast), issue);
			break;
		default: message = messageOverride ?? defaultLeafHook(issue);
	}
	return path ? `${message}\n  at ${path}` : message;
}
function findMessage(issue) {
	if (issue._tag === "Pointer" || issue._tag === "Composite") return;
	if (issue._tag === "Encoding") return findMessage(issue.issue);
	const message = (issue._tag === "Filter" ? issue.filter.annotations : "annotations" in issue ? issue.annotations : issue.ast.annotations)?.[issue._tag === "MissingKey" ? "messageMissingKey" : issue._tag === "UnexpectedKey" ? "messageUnexpectedKey" : "message"];
	if (typeof message === "string") return message;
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
function String$4() {
	return transform$1(globalThis.String);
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
var Middleware = class extends Class$2 {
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
var TypeId$22 = "~effect/SchemaTransformation/Transformation";
var Transformation = class extends Class$2 {
	[TypeId$22] = TypeId$22;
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
	return hasProperty(u, TypeId$22) && u[TypeId$22] === TypeId$22;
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
var TypeId$21 = "~effect/Schema";
var ASTNodeImpl = class {
	[TypeId$21] = TypeId$21;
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
var Declaration = class extends ASTNodeImpl {
	_tag = "Declaration";
	typeParameters;
	run;
	encodingChecks;
	encodingRun;
	constructor(typeParameters, run, annotations, checks, encoding, context, encodingChecks, encodingRun) {
		super(annotations, checks, encoding, context);
		this.typeParameters = typeParameters;
		this.run = run;
		this.encodingChecks = encodingChecks;
		this.encodingRun = encodingRun;
	}
	getParser() {
		let run;
		return (input, options) => {
			if (input === missing) return missingExit;
			run ??= this.run(this.typeParameters);
			try {
				return run(input, this, options);
			} catch (error) {
				return die(error);
			}
		};
	}
	recur(recur) {
		const typeParameters = mapOrSame(this.typeParameters, recur);
		return typeParameters === this.typeParameters ? this : copy(this, {
			typeParameters,
			encoding: void 0
		});
	}
	flip(recur) {
		const out = flipChecks(this.recur(recur));
		return this.run === this.encodingRun ? out : copy(out, {
			run: this.encodingRun ?? this.run,
			encodingRun: this.run,
			encoding: void 0
		});
	}
	getExpected() {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		return "<Declaration>";
	}
};
var Null$1 = class extends ASTNodeImpl {
	_tag = "Null";
	getParser() {
		return fromConst(this, null);
	}
	getExpected() {
		return "null";
	}
};
var null_ = new Null$1();
var Undefined$1 = class extends ASTNodeImpl {
	_tag = "Undefined";
	getParser() {
		return fromConst(this, void 0);
	}
	toCodecJson() {
		return replaceEncoding(this, [undefinedToNull]);
	}
	getExpected() {
		return "undefined";
	}
};
var undefinedToNull = new Link(null_, new Transformation(transform$1(() => void 0), transform$1(() => null)));
var undefined_ = new Undefined$1();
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
var String$3 = class extends ASTNodeImpl {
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
var string = new String$3();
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
var Boolean$2 = class extends ASTNodeImpl {
	_tag = "Boolean";
	getParser() {
		return fromRefinement(this, isBoolean);
	}
	getExpected() {
		return "boolean";
	}
};
var boolean = new Boolean$2();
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
			return suspend$2(() => {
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
	if (issue === void 0) return failCause$2(map$2(exit.cause, (issue) => new Composite(ast, [new Pointer([key], issue)], s.input, s.options)));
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
					const keyPairs = empty$6();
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
function struct(fields, checks, annotations) {
	return new Objects(ownEnumerableKeys(fields).map((key) => {
		return new PropertySignature(key, fields[key].ast);
	}), [], annotations, checks);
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
		const encoded = toCandidate(types[i]);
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
	if (!issue) return failCause$2(cause);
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
	return suspend$2(() => {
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
var Filter = class extends Class$2 {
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
var FilterGroup = class extends Class$2 {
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
function applyToLastLink(f) {
	return (ast) => ast.encoding ? replaceEncoding(ast, updateLastLink(ast.encoding, f)) : ast;
}
function replaceContextLastLink(ast, context) {
	return applyToLastLink((ast) => replaceContext(ast, context))(ast);
}
function applyToSelfOrLastLinkEncoding(f) {
	function out(ast) {
		return ast.encoding ? replaceEncoding(ast, updateLastLink(ast.encoding, out)) : f(ast);
	}
	return memoize(out);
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
function setContextFlag(key) {
	const optional = key === "isOptional" ? true : void 0;
	const mutable = key === "isMutable" ? true : void 0;
	const set = memoizeIdempotent((ast) => last(ast.context?.[key] ? ast : updateContext(ast, optional, mutable)));
	const last = applyToLastLink(set);
	return set;
}
function annotateKey(ast, annotations) {
	return updateContext(ast, void 0, void 0, void 0, ast.context ? {
		...ast.context.annotations,
		...annotations
	} : annotations);
}
var optionalKey$1 = setContextFlag("isOptional");
var optional$1 = memoize((ast) => optionalKey$1(new Union$1([ast, undefined_])));
function withConstructorDefault$1(ast, defaultValue) {
	return updateContext(ast, void 0, void 0, defaultValue);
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
var parameterFromString = applyToSelfOrLastLinkEncodingIdempotent((ast) => {
	switch (ast._tag) {
		default: return ast;
		case "Symbol":
		case "UniqueSymbol": return ast.toCodecStringTree();
		case "Union": return ast.recur(parameterFromString);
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
function isStringTreeLeaf(u) {
	return u === void 0 || typeof u === "string";
}
function isTree(u, isLeaf) {
	const cache = new WeakMap();
	const stack = [];
	outer: while (true) {
		if (typeof u !== "object" || u === null) {
			if (!isLeaf(u)) return false;
		} else {
			const value = u;
			const cached = cache.get(value);
			if (cached === false) return false;
			if (cached === void 0) {
				const isArray = Array.isArray(value);
				if (!isArray) {
					const prototype = Object.getPrototypeOf(value);
					if (prototype !== null && prototype !== Object.prototype && Object.getPrototypeOf(prototype) !== null) return false;
				}
				cache.set(value, false);
				stack.push({
					value,
					keys: isArray ? value.length : Object.keys(value),
					index: 0
				});
			}
		}
		while (stack.length > 0) {
			const frame = stack[stack.length - 1];
			const keys = frame.keys;
			if (typeof keys === "number") {
				if (frame.index < keys) {
					u = frame.value[frame.index++];
					continue outer;
				}
			} else if (frame.index < keys.length) {
				u = frame.value[keys[frame.index++]];
				continue outer;
			}
			cache.set(frame.value, true);
			stack.pop();
		}
		return true;
	}
}
function isStringTree(u) {
	return isTree(u, isStringTreeLeaf);
}
var unknownToStringTree = new Link(new Declaration([], () => (input, ast, options) => isStringTree(input) ? sameExit : fail$4(new InvalidType(ast, input, options)), {
	expected: "StringTree",
	toCodecStringTree: () => void 0
}), passthrough());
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
var wrapEncoding = (ast, input, options, effect) => catchCause(effect, (cause) => failCauseSync(() => map$2(cause, (issue) => new Encoding(ast, issue, input, options))));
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
function withDefault$1(ast, parser) {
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
	return ast.context?.constructorDefault === void 0 ? parser : withDefault$1(ast, parser);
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
var compilerAdaptersEnabled = false;
var decodeChild = (ast) => compilerAdaptersEnabled ? lazyParser(resolve, ast, "parser") : resolve(ast).parser;
var makeChild = (ast) => compilerAdaptersEnabled ? lazyParser(resolve, ast, "makeEffect") : resolve(ast).makeEffect;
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
function lazyParser(resolve, ast, operation) {
	const entry = resolve(ast);
	if (entry.compiled === void 0 || Object.hasOwn(entry, operation)) return entry[operation];
	let parser;
	return (input, options) => (parser ??= entry[operation])(input, options);
}
function resolve(ast) {
	const cached = cache.get(ast);
	if (cached !== void 0) return cached;
	const entry = new InterpretedEntry(ast);
	cache.set(ast, entry);
	return entry;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaParser.js
function makeEffect(schema) {
	const ast = schema.ast;
	let entry;
	return (input, options) => constructEffect(entry ??= resolve(toType(ast)), input, constructorParseOptions(options));
}
function makeOption(schema) {
	const parser = makeEffect(schema);
	return (input, options) => exitToOption(runSyncExit(parser(input, options)));
}
function make$11(schema) {
	return makeConstructorSync(toType(schema.ast));
}
function decodeUnknownEffect$1(schema, options) {
	return withParseOptions(run$1(schema.ast), options);
}
function decodeUnknownOption$1(schema, options) {
	return asOption(decodeUnknownEffect$1(schema, options));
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
function run$1(ast) {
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
	return (input, options) => constructSync(entry ??= resolve(ast), input, options);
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
function makeClassSync(ast, input, options, construct) {
	const entry = resolve(ast);
	const descriptor = getConstructorDescriptor(ast);
	if (descriptor === void 0 || entry.make !== void 0 || entry.compiledMakeEffect !== void 0) return constructSync(entry, input, options);
	if (descriptor.isConstructed(input)) return input;
	const fields = constructSync((entry.resolve ?? resolve)(descriptor.link.to), input, options);
	try {
		return construct(fields);
	} catch (error) {
		throwConstructorDefect(error);
	}
}
var normalCompiler = (ast) => resolve(ast).parser;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/make.js
var TypeId$20 = "~effect/Schema/Schema";
var RebuildOptions = Symbol();
var SchemaProto = {
	[TypeId$20]: TypeId$20,
	get make() {
		const value = make$11(this);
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
		return make$10(ast, this[RebuildOptions]);
	}
};
function make$10(ast, options) {
	function Schema() {}
	const self = Object.setPrototypeOf(Schema, SchemaProto);
	if (options && (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__"))) Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }));
	else Object.assign(self, options);
	self[RebuildOptions] = options;
	self.ast = ast;
	return self;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/toCodec.js
function makeCodecDerivation(step, options) {
	const deriveBody = memoize((owner) => {
		const body = replaceContext(owner, void 0);
		const out = step(body, recur);
		return out === body ? null : out;
	});
	const recur = applyToSelfOrLastLinkEncodingIdempotent((ast) => {
		const derived = deriveBody(getContextOwner(ast));
		if (derived === null) return ast;
		const out = replaceContext(derived, ast.context);
		return ast.context === void 0 ? out : replaceContextLastLink(out, withoutConstructorDefault(ast.context));
	}, options);
	return recur;
}
function withoutConstructorDefault(context) {
	return context.constructorDefault === void 0 ? context : new Context(context.isOptional, context.isMutable, void 0, context.annotations);
}
function validateCanonicalObjectPropertyNames(ast) {
	if (ast.propertySignatures.some((ps) => typeof ps.name !== "string")) throw new globalThis.Error("Objects property names must be strings", { cause: ast });
}
function makeReorder(getPriority) {
	return (types) => {
		const sortedTypes = [...types].sort((a, b) => getPriority(toEncoded(a)) - getPriority(toEncoded(b)));
		if (!sortedTypes.some((ast, index) => ast !== types[index])) return types;
		return sortedTypes;
	};
}
function toCodecStringTree$1(schema) {
	return make$10(toCodecStringTreeAST(schema.ast), { schema });
}
var toStringTreeReorder = makeReorder((ast) => {
	switch (ast._tag) {
		case "Null":
		case "Boolean":
		case "Number":
		case "BigInt":
		case "Symbol":
		case "UniqueSymbol": return 0;
		default: return 1;
	}
});
function toCodecStringTreeASTStep(ast, recur, onMissingAnnotation) {
	switch (ast._tag) {
		case "Declaration": {
			const typeParameters = ast.typeParameters.map((tp) => make$10(recur(toEncoded(tp))));
			const getStringTreeLink = ast.annotations?.toCodecStringTree;
			if (isFunction(getStringTreeLink)) {
				const link = getStringTreeLink(typeParameters);
				if (link === void 0) return ast;
				return replaceEncoding(ast, [mapLink(link, recur)]);
			}
			const getJsonLink = ast.annotations?.toCodecJson;
			const jsonLink = isFunction(getJsonLink) ? getJsonLink(typeParameters) : void 0;
			const getLink = jsonLink === void 0 ? ast.annotations?.toCodec : void 0;
			const link = jsonLink ?? (isFunction(getLink) ? getLink(typeParameters) : void 0);
			return link === void 0 ? onMissingAnnotation(ast) : replaceEncoding(ast, [mapLink(link, recur)]);
		}
		case "Null": return replaceEncoding(ast, [nullToString]);
		case "Boolean": return replaceEncoding(ast, [booleanToString]);
		case "Unknown":
		case "ObjectKeyword": return replaceEncoding(ast, [unknownToStringTree]);
		case "Enum":
		case "Number":
		case "Literal":
		case "UniqueSymbol":
		case "Symbol":
		case "BigInt": return ast.toCodecStringTree();
		case "Objects":
			validateCanonicalObjectPropertyNames(ast);
			return ast.recur(recur, parameterFromString);
		case "Union": {
			const sortedTypes = toStringTreeReorder(ast.types);
			if (sortedTypes !== ast.types) return new Union$1(sortedTypes, ast.options, ast.annotations, ast.checks, ast.encoding, ast.context, ast.encodingChecks).recur(recur);
			return ast.recur(recur);
		}
		case "Arrays":
		case "Suspend": return ast.recur(recur);
	}
	return ast;
}
var nullToString = new Link(new Literal$1("null"), new Transformation(transform$1(() => null), transform$1(() => "null")));
var booleanToString = new Link(new Union$1([new Literal$1("true"), new Literal$1("false")]), new Transformation(transform$1((s) => s === "true"), String$4()));
var arrayFromSingleTransformation = new Transformation(transform$1((input) => typeof input === "string" ? [input] : input), passthrough$1());
var isCodecArrayFromSingleLink = (link) => link.transformation === arrayFromSingleTransformation;
var toCodecStringTreeAST = makeCodecDerivation((ast, recur) => toCodecStringTreeASTStep(ast, recur, (ast) => {
	throw new globalThis.Error("Missing structural codec for StringTree", { cause: ast });
}), { stopAt: isCodecArrayFromSingleLink });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Struct.js
var lambda = (f) => f;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schemaError.js
var SchemaErrorTypeId = "~effect/Schema/SchemaError";
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Schema.js
var TypeId$17 = TypeId$20;
var SchemaError = class extends TaggedError$1("SchemaError") {
	[SchemaErrorTypeId] = SchemaErrorTypeId;
	constructor(issue) {
		const stackTraceLimit = getStackTraceLimit();
		setStackTraceLimit(0);
		try {
			super({ issue });
		} finally {
			setStackTraceLimit(stackTraceLimit);
		}
	}
	get message() {
		return defaultFormatter(this.issue);
	}
	toJSON() {
		return {
			_tag: this._tag,
			message: this.message
		};
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	toString() {
		return `SchemaError(${this.message})`;
	}
};
var decodeUnknownOption = decodeUnknownOption$1;
var make$9 = make$10;
function isSchema(u) {
	return hasProperty(u, TypeId$17) && u[TypeId$17] === TypeId$17;
}
var optionalKey = lambda((schema) => make$9(optionalKey$1(schema.ast), { schema }));
var optional = lambda((self) => {
	const schema = UndefinedOr(self);
	return make$9(optional$1(self.ast), { schema });
});
function Literal(literal) {
	const out = make$9(new Literal$1(literal), {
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
var Unknown = make$9(unknown);
var Null = make$9(null_);
var Undefined = make$9(undefined_);
var String$2 = make$9(string);
var Number$1 = make$9(number);
var Boolean$1 = make$9(boolean);
function makeStruct(ast, fields) {
	return make$9(ast, {
		fields,
		mapFields(f, options) {
			const fields = f(this.fields);
			return makeStruct(struct(fields, options?.unsafePreserveChecks ? this.ast.checks : void 0), fields);
		}
	});
}
function Struct(fields) {
	return makeStruct(struct(fields, void 0), fields);
}
function Record(key, value) {
	return make$9(record(key.ast, value.ast), {
		key,
		value
	});
}
var ArraySchema = lambda((schema) => make$9(new Arrays(false, [], [schema.ast]), { value: schema }));
function makeUnion(ast, members) {
	return make$9(ast, {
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
	return make$9(union(members, void 0, void 0), {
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
var NullOr = lambda((self) => Union([self, Null]));
var UndefinedOr = lambda((self) => Union([self, Undefined]));
function decodeTo(to, transformation) {
	return (from) => {
		return make$9(decodeTo$1(from.ast, to.ast, transformation ? makeTransformation(transformation) : passthrough()), {
			from,
			to
		});
	};
}
function withConstructorDefault(defaultValue) {
	return (schema) => make$9(withConstructorDefault$1(schema.ast, defaultValue), { schema });
}
function tag(literal) {
	return Literal(literal).pipe(withConstructorDefault(succeed$1(literal)));
}
function TaggedStruct(value, fields) {
	return Struct({
		_tag: tag(value),
		...fields
	});
}
var makeFilter = makeFilter$1;
function isInt(annotations) {
	return makeFilter((n) => globalThis.Number.isSafeInteger(n), {
		expected: "an integer",
		representation: {
			id: "effect/schema/isInt",
			payload: null
		},
		toJsonSchema: () => ({
			type: "integer",
			minimum: globalThis.Number.MIN_SAFE_INTEGER,
			maximum: globalThis.Number.MAX_SAFE_INTEGER
		}),
		arbitraryConstraint: { number: "integer" },
		...annotations
	});
}
var Int = Number$1.check(isInt());
globalThis.RegExp;
globalThis.URL;
var JsonString = String$2.annotate({ expected: "a string that will be decoded as JSON" });
function fromJsonString(schema, options) {
	return JsonString.pipe(decodeTo(schema, fromJsonString$1(options)));
}
globalThis.File;
globalThis.URLSearchParams;
globalThis.Uint8Array;
var immerable = globalThis.Symbol.for("immer-draftable");
var payloadToken = {};
function makeClass(Inherited, identifier, struct$1, annotations, proto) {
	const getClassSchema = getClassSchemaFactory(struct$1, identifier, annotations);
	const ClassTypeId = getClassTypeId(identifier);
	const out = class extends Inherited {
		constructor(...[input, options]) {
			const payload = options?.["~payload"];
			const value = payload?.token === payloadToken ? payload.value : struct$1.make(input ?? {}, options);
			super(value, {
				...options,
				disableChecks: true,
				"~payload": {
					token: payloadToken,
					value
				}
			});
		}
		static [TypeId$17] = TypeId$17;
		get [ClassTypeId]() {
			return ClassTypeId;
		}
		static [immerable] = true;
		static identifier = identifier;
		static fields = struct$1.fields;
		static get ast() {
			return getClassSchema(this).ast;
		}
		static pipe() {
			return pipeArguments(this, arguments);
		}
		static rebuild(ast) {
			return getClassSchema(this).rebuild(ast);
		}
		static make(input, options) {
			return makeClassSync(toType(getClassSchema(this).ast), input ?? {}, options, (fields) => makeClassTrusted(this, fields));
		}
		static makeOption(input, options) {
			return makeOption(getClassSchema(this))(input ?? {}, options);
		}
		static makeEffect(input, options) {
			return getClassSchema(this).makeEffect(input ?? {}, options);
		}
		static annotate(annotations) {
			return this.rebuild(annotate(this.ast, annotations));
		}
		static annotateKey(annotations) {
			return this.rebuild(annotateKey(this.ast, annotations));
		}
		static check(...checks) {
			return this.rebuild(appendChecks(this.ast, checks));
		}
		static extend(identifier) {
			return (schema, annotations) => {
				const extension = isStruct(schema) ? schema : Struct(schema);
				const fields = {
					...struct$1.fields,
					...extension.fields
				};
				const ast = struct(fields, struct$1.ast.checks, { identifier });
				return makeClass(this, identifier, makeStruct(appendChecks(ast, extension.ast.checks), fields), annotations, proto);
			};
		}
		static mapFields(f, options) {
			return struct$1.mapFields(f, options);
		}
	};
	if (proto !== void 0) Object.assign(out.prototype, proto(identifier));
	return out;
}
function makeClassTrusted(self, fields) {
	return new self(fields, { "~payload": {
		token: payloadToken,
		value: fields
	} });
}
function getClassTransformation(self) {
	return new Transformation(transform$1((input) => makeClassTrusted(self, input)), passthrough$1());
}
function getClassTypeId(identifier) {
	return `~effect/Schema/Class/${identifier}`;
}
function getClassSchemaFactory(from, identifier, annotations) {
	let memo;
	return (self) => {
		if (memo !== void 0) return memo;
		const ClassTypeId = getClassTypeId(identifier);
		const isClassValue = (input) => input instanceof self || hasProperty(input, ClassTypeId);
		const transformation = getClassTransformation(self);
		return memo = decodeTo(make$9(new Declaration([from.ast], () => (input, ast, options) => {
			return isClassValue(input) ? succeed$1(input) : fail$4(new InvalidType(ast, input, options));
		}, {
			identifier,
			[CONSTRUCTOR_ANNOTATION_KEY]: ([from]) => ({
				isConstructed: isClassValue,
				link: new Link(from, transformation)
			}),
			toCodec: ([from]) => new Link(from.ast, transformation),
			toEquivalence: ([from]) => from,
			toFormatter: ([from]) => (t) => `${self.identifier}(${from(t)})`,
			[SENTINELS_ANNOTATION_KEY]: collectSentinels(from.ast),
			...annotations
		})), transformation)(from);
	};
}
function isStruct(schema) {
	return isSchema(schema);
}
var Error$1 = (identifier) => (schema, annotations) => {
	return makeClass(Error$3, identifier, isStruct(schema) ? schema : Struct(schema), annotations, (identifier) => ({ name: identifier }));
};
var TaggedError = (identifier) => {
	return (tagValue, schema, annotations) => {
		const struct = isStruct(schema) ? schema.mapFields((fields) => ({
			_tag: tag(tagValue),
			...fields
		}), { unsafePreserveChecks: true }) : TaggedStruct(tagValue, schema);
		return Error$1(identifier ?? tagValue)(struct, annotations);
	};
};
var toCodecStringTree = toCodecStringTree$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Latch.js
var makeUnsafe$1 = makeLatchUnsafe;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/MutableRef.js
var TypeId$16 = "~effect/MutableRef";
var MutableRefProto = {
	[TypeId$16]: TypeId$16,
	...PipeInspectableProto,
	toJSON() {
		return {
			_id: "MutableRef",
			current: toJson(this.current)
		};
	}
};
var make$8 = (value) => {
	const ref = Object.create(MutableRefProto);
	ref.current = value;
	return ref;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Channel.js
var TypeId$15 = "~effect/Channel";
var isChannel = (u) => hasProperty(u, TypeId$15);
var ChannelProto = {
	[TypeId$15]: {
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
	self.transform = (upstream, scope) => catchCause(transform(upstream, scope), (cause) => succeed$1(failCause$1(cause)));
	return self;
};
var transformPull = (self, f) => fromTransform$1((upstream, scope) => flatMap(toTransform(self)(upstream, scope), (pull) => f(pull, scope)));
var fromPull = (effect) => fromTransform$1((_, __) => effect);
var fromTransformBracket = (f) => fromTransform$1(fnUntraced(function* (upstream, scope) {
	const closableScope = forkUnsafe(scope);
	const onCause = (cause) => close(closableScope, doneExitFromCause(cause));
	return onError(yield* onError(f(upstream, scope, closableScope), onCause), onCause);
}));
var toTransform = (channel) => channel.transform;
var suspend$1 = (evaluate) => fromTransform$1((upstream, scope) => suspend$2(() => toTransform(evaluate())(upstream, scope)));
var fail$2 = (error) => fromPull(succeed$1(fail$4(error)));
var fromReadableStream$1 = (options) => fromTransform$1((_, scope) => readableStreamToPullUnsafe({
	scope,
	readable: options.evaluate(),
	onError: options.onError,
	releaseLockOnEnd: options.releaseLockOnEnd
}));
var readableStreamToPullUnsafe = (options) => {
	const reader = options.readable.getReader();
	const exit = options.exit ?? make$8(void 0);
	const pull = suspend$2(() => {
		if (exit.current) return exit.current;
		return matchCauseEffect(tryPromise({
			try: () => reader.read(),
			catch: options.onError
		}), {
			onFailure: (cause) => exit.current ?? failCause$1(cause),
			onSuccess: ({ done, value }) => {
				if (exit.current) return exit.current;
				return done ? done$1() : succeed$1(of(value));
			}
		});
	});
	return as(addFinalizer$1(options.scope, options.releaseLockOnEnd ? sync(() => reader.releaseLock()) : promise(() => reader.cancel().catch((error) => reader.closed.then(() => Promise.reject(error), constVoid))).pipe(ensuring$2(sync(() => reader.releaseLock())))), pull);
};
var merge = dual((args) => isChannel(args[0]) && isChannel(args[1]), (left, right, options) => fromTransformBracket(fnUntraced(function* (upstream, _scope, forkedScope) {
	const strategy = options?.haltStrategy ?? "both";
	const queue = yield* bounded(0);
	yield* addFinalizer$1(forkedScope, shutdown(queue));
	let done = 0;
	function onExit(side, cause) {
		done++;
		if (!isDoneCause(cause)) return failCause(queue, cause);
		switch (strategy) {
			case "both": return done === 2 ? failCause(queue, cause) : void_;
			case "left":
			case "right": return side === strategy ? failCause(queue, cause) : void_;
			case "either": return failCause(queue, cause);
		}
	}
	const runSide = (side, channel, scope) => toTransform(channel)(upstream, scope).pipe(flatMap((pull) => pull.pipe(flatMap((value) => offer(queue, value)), forever)), onError((cause) => onExitPrimitive(doneExitFromCause(cause), (exit) => close(scope, exit)).pipe(matchCauseEffect({
		onFailure: (cause) => onExit(side, cause),
		onSuccess: () => onExit(side, cause)
	}))), forkIn(forkedScope, { startImmediately: true }));
	yield* runSide("left", left, forkUnsafe(forkedScope));
	yield* runSide("right", right, forkUnsafe(forkedScope));
	return take(queue);
})));
var interruptWhen$1 = dual(2, (self, effect) => merge(self, fromPull(succeed$1(flatMap(effect, done$1))), { haltStrategy: "either" }));
var onExit = dual(2, (self, finalizer) => fromTransformBracket((upstream, scope, forkedScope) => addFinalizerExit(forkedScope, finalizer).pipe(andThen(toTransform(self)(upstream, scope)))));
var ensuring$1 = dual(2, (self, finalizer) => onExit(self, (_) => finalizer));
var runWith = (self, f, onHalt) => suspend$2(() => {
	const scope = makeUnsafe$4();
	return catchDone(flatMap(toTransform(self)(done$1(), scope), f), onHalt ? onHalt : succeed$1).pipe(onExit$1((exit) => close(scope, exit)));
});
var runForEach = dual(2, (self, f) => runWith(self, (pull) => forever(flatMap(pull, f), { disableYield: true })));
var mkUint8Array = (self) => map$1(runFold(self, () => ({
	bytes: 0,
	arrays: []
}), (acc, chunk) => {
	for (let i = 0; i < chunk.length; i++) {
		acc.bytes += chunk[i].length;
		acc.arrays.push(chunk[i]);
	}
	return acc;
}), ({ arrays, bytes }) => {
	const result = new Uint8Array(bytes);
	let offset = 0;
	for (let i = 0; i < arrays.length; i++) {
		const array = arrays[i];
		result.set(array, offset);
		offset += array.length;
	}
	return result;
});
var runFold = dual(3, (self, initial, f) => suspend$2(() => {
	let state = initial();
	return runWith(self, (pull) => whileLoop({
		while: constTrue,
		body: () => pull,
		step: (value) => {
			state = f(state, value);
		}
	}), () => succeed$1(state));
}));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/PlatformError.js
var TypeId$14 = "~effect/PlatformError";
var BadArgument = class extends TaggedError$1("BadArgument") {
	get message() {
		return `${this.module}.${this.method}${this.description ? `: ${this.description}` : ""}`;
	}
};
var SystemError = class extends Error$2 {
	get message() {
		return `${this._tag}: ${this.module}.${this.method}${this.pathOrDescriptor !== void 0 ? ` (${this.pathOrDescriptor})` : ""}${this.description ? `: ${this.description}` : ""}`;
	}
};
var PlatformError = class extends TaggedError$1("PlatformError") {
	constructor(reason) {
		if ("cause" in reason) super({
			reason,
			cause: reason.cause
		});
		else super({ reason });
	}
	[TypeId$14] = TypeId$14;
	get message() {
		return this.reason.message;
	}
};
var systemError = (options) => new PlatformError(new SystemError(options));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/stream.js
var TypeId$13 = "~effect/Stream";
var streamVariance = {
	_R: identity,
	_E: identity,
	_A: identity
};
var Stream = function(channel) {
	this.channel = channel;
};
Stream.prototype = {
	[TypeId$13]: streamVariance,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
var fromChannel$1 = (channel) => new Stream(channel);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Sink.js
var TypeId$12 = "~effect/Sink";
var sinkVariance = {
	_A: identity,
	_In: identity,
	_L: identity,
	_E: identity,
	_R: identity
};
var SinkProto = {
	[TypeId$12]: sinkVariance,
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
var TypeId$11 = "~effect/Stream";
var isStream = (u) => hasProperty(u, TypeId$11);
var fromChannel = fromChannel$1;
var suspend = (stream) => {
	const suspended = fromChannel(suspend$1(() => stream().channel));
	suspendedStreams.set(suspended, stream);
	return suspended;
};
var suspendedStreams = new WeakMap();
var fail = (error) => fromChannel(fail$2(error));
var fromReadableStream = (options) => fromChannel(fromReadableStream$1(options));
var interruptWhen = dual(2, (self, effect) => fromChannel(interruptWhen$1(self.channel, effect)));
var ensuring = dual(2, (self, finalizer) => fromChannel(ensuring$1(self.channel, finalizer)));
var mkArrayBuffer = (self) => map$1(mkUint8Array(self.channel), (bytes) => bytes.buffer);
var toReadableStreamWith = dual((args) => isStream(args[0]), (self, context, options) => {
	let currentResolve = void 0;
	let fiber = void 0;
	let cancelled = false;
	const latch = makeUnsafe$1(false);
	const signal = options?.signal;
	const onAbort = () => fiber.interruptUnsafe();
	return new ReadableStream({
		start(controller) {
			fiber = runFork(provideContext(runForEach(transformPull(self.channel, (pull) => succeed$1(latch.whenOpen(pull))), (chunk) => sync(() => {
				latch.closeUnsafe();
				for (let i = 0; i < chunk.length; i++) controller.enqueue(chunk[i]);
				currentResolve();
				currentResolve = void 0;
			})), context));
			fiber.addObserver((exit) => {
				signal?.removeEventListener("abort", onAbort);
				if (cancelled) return;
				if (exit._tag === "Failure" && signal?.aborted !== true) controller.error(squash(exit.cause));
				else controller.close();
			});
			if (signal !== void 0 && fiber.pollUnsafe() === void 0) {
				if (signal.aborted) onAbort();
				else signal.addEventListener("abort", onAbort, { once: true });
			}
		},
		pull() {
			return new Promise((resolve) => {
				currentResolve = resolve;
				latch.openUnsafe();
			});
		},
		cancel() {
			if (!fiber) return;
			cancelled = true;
			return runPromise(asVoid(interrupt(fiber)));
		}
	}, options?.strategy);
});
var toReadableStreamEffect = dual((args) => isStream(args[0]), (self, options) => map$1(context(), (context) => toReadableStreamWith(self, context, options)));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/FileSystem.js
var TypeId$10 = "~effect/FileSystem";
var FileSystem = Service("effect/FileSystem");
var notFound = (method, path) => systemError({
	module: "FileSystem",
	method,
	_tag: "NotFound",
	description: "No such file or directory",
	pathOrDescriptor: path
});
var makeNoop = (fileSystem) => FileSystem.of({
	[TypeId$10]: TypeId$10,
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
var TypeId$9 = "~effect/Path";
var Path = Service("effect/Path");
var make$7 = (impl) => Path.of({
	...impl,
	[TypeId$9]: TypeId$9,
	resolveWithin(root, input) {
		if (impl.parse(input).root !== "") return none();
		const base = impl.resolve(root);
		const candidate = impl.resolve(base, input);
		const relative = impl.relative(base, candidate);
		return relative === ".." || relative.startsWith(`..${impl.sep}`) || impl.isAbsolute(relative) ? none() : some(candidate);
	}
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/ConfigProvider.js
function makeValue(value) {
	return {
		_tag: "Value",
		value
	};
}
function makeRecord(keys, value) {
	return {
		_tag: "Record",
		keys,
		value
	};
}
function makeArray(length, value) {
	return {
		_tag: "Array",
		length,
		value
	};
}
var ConfigProvider = Reference("effect/ConfigProvider", { defaultValue: () => fromEnv() });
var Proto$5 = {
	...PipeInspectableProto,
	toJSON() {
		return { _id: "ConfigProvider" };
	}
};
var identityPath = (path) => path;
function makeProvider(load, mapInput) {
	const self = Object.create(Proto$5);
	self.load = load;
	self.mapInput = mapInput;
	return self;
}
function makeSource(get, transform) {
	return makeProvider((path) => get(transform(path)), (f) => makeSource(get, (path) => f(transform(path))));
}
function make$6(get) {
	return makeSource(get, identityPath);
}
function emptyStringAsMissing(value, preserveEmptyStrings) {
	return value === "" && !preserveEmptyStrings ? void 0 : value;
}
function fromEnvRecord(env, options) {
	const preserveEmptyStrings = options?.preserveEmptyStrings === true;
	const trie = buildEnvTrie(env);
	return make$6((path) => succeed$1(nodeAtEnv(trie, env, path, preserveEmptyStrings)));
}
function fromEnv(options) {
	if (options?.env !== void 0) return fromEnvRecord(options.env, options);
	let provider;
	return make$6((path) => suspend$2(() => (provider ??= fromEnvRecord({
		...globalThis.process?.env,
		"BASE_URL": "/",
		"DEV": false,
		"MODE": "production",
		"PROD": true,
		"SSR": true
	}, options)).load(path)));
}
function buildEnvTrie(env) {
	const trie = {};
	for (const [name, value] of Object.entries(env)) {
		if (value === void 0) continue;
		const segments = name.split("_");
		let node = trie;
		for (const seg of segments) {
			const children = node.children ??= Object.create(null);
			node = children[seg] ??= {};
		}
	}
	return trie;
}
function nodeAtEnv(trie, env, path, preserveEmptyStrings) {
	const key = path.map(String).join("_");
	const leafValue = emptyStringAsMissing(Object.hasOwn(env, key) ? env[key] : void 0, preserveEmptyStrings);
	const trieNode = trieNodeAt(trie, path);
	const children = trieNode?.children ? Object.keys(trieNode.children) : [];
	if (children.length === 0) return leafValue === void 0 ? void 0 : makeValue(leafValue);
	if (children.every(isCanonicalArrayIndex)) return makeArray(Math.max(...children.map((k) => parseInt(k, 10))) + 1, leafValue);
	return makeRecord(new Set(children), leafValue);
}
function trieNodeAt(root, path) {
	if (path.length === 0) return root;
	let node = root;
	for (const seg of path) {
		node = node?.children?.[String(seg)];
		if (!node) return void 0;
	}
	return node;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Config.js
var TypeId$8 = "~effect/Config";
var ConfigError = class {
	_tag = "ConfigError";
	name = "ConfigError";
	cause;
	constructor(cause) {
		this.cause = cause;
		Object.defineProperty(this, "message", {
			value: cause.toString(),
			enumerable: false,
			configurable: true
		});
	}
	toString() {
		return `ConfigError(${this.message})`;
	}
};
var Proto$4 = {
	...Prototype({
		label: "Config",
		evaluate(fiber) {
			return this.parse(fiber.getRef(ConfigProvider));
		}
	}),
	[TypeId$8]: TypeId$8,
	toJSON() {
		return { _id: "Config" };
	}
};
function make$5(evaluator) {
	const self = Object.create(Proto$4);
	self.evaluator = evaluator;
	self.parse = (provider) => flatMapEager(evaluator(provider, []), fromResult);
	return self;
}
var evaluateAt = (self, provider, pathPrefix) => self.evaluator(provider, pathPrefix);
var map = dual(2, (self, f) => {
	return make$5((provider, pathPrefix) => map$1(evaluateAt(self, provider, pathPrefix), map$5(f)));
});
function all(arg) {
	const configs = globalThis.Array.isArray(arg) ? arg : Symbol.iterator in arg ? [...arg] : arg;
	return make$5((provider, pathPrefix) => globalThis.Array.isArray(configs) ? mapEager(all$1(configs.map((config) => evaluateAt(config, provider, pathPrefix))), all$3) : mapEager(all$1(Object.fromEntries(ownEnumerableKeys(configs).map((key) => [key, evaluateAt(configs[key], provider, pathPrefix)]))), all$3));
}
var withDefault = dual(2, (self, defaultValue) => {
	return make$5((provider, pathPrefix) => mapEager(evaluateAt(self, provider, pathPrefix), (resolution) => isFailure$1(resolution) ? succeed$5(defaultValue) : resolution));
});
var option = (self) => self.pipe(map(some), withDefault(none()));
var isSourceError = (u) => isTagged(u, "SourceError");
var cursorToString = () => "<configuration>";
var mapReasons = (f) => (self) => catchCause(self, (cause) => failCause$1(fromReasons(cause.reasons.map(f))));
var loadCursor = (provider, path) => provider.load(path).pipe(mapReasons((reason) => isFailReason(reason) ? makeDieReason(reason.error).annotate(reasonAnnotations(reason)) : reason), mapEager((node) => ({
	provider,
	path,
	node,
	toString: cursorToString
})));
var loadChildCursor = (cursor, segment) => loadCursor(cursor.provider, [...cursor.path, segment]);
var decodeFromCursor = (ast, decode) => decodeTo$1(unknown, ast, new Transformation(transformEffect$1((input) => decode(input)), passthrough$1()));
var isScalarInput = (ast) => {
	switch (ast._tag) {
		case "Union": return ast.types.every(isScalarInput);
		case "Objects":
		case "Arrays":
		case "Suspend": return false;
		default: return true;
	}
};
var hasProviderInput = (ast, node) => {
	switch (ast._tag) {
		case "Objects": return node?._tag === "Record";
		case "Arrays": return node?._tag === "Array";
		case "Union": return ast.types.some((ast) => hasProviderInput(ast, node));
		case "Suspend": return hasProviderInput(ast.thunk(), node);
		default: return node?.value !== void 0;
	}
};
var toConfigCursorAST = memoize((root) => {
	const seen = new WeakSet();
	const recur = applyToSelfOrLastLinkEncoding((ast) => {
		seen.add(ast);
		switch (ast._tag) {
			case "Objects": {
				const materialize = fnUntraced(function* (cursor) {
					if (cursor.node?._tag !== "Record") return;
					const node = cursor.node;
					const keys = new Set();
					for (const property of ast.propertySignatures) if (typeof property.name === "string") keys.add(property.name);
					if (ast.indexSignatures.length > 0) {
						const input = {};
						for (const key of node.keys) assignProperty(input, key, void 0);
						for (const is of ast.indexSignatures) for (const key of getIndexSignatureKeys(input, is.parameter)) if (typeof key === "string") keys.add(key);
					}
					const out = {};
					for (const key of keys) {
						const child = yield* loadChildCursor(cursor, key);
						if (child.node !== void 0) assignProperty(out, key, child);
					}
					return out;
				});
				return decodeFromCursor(ast.recur(recur, (ast) => ast), materialize);
			}
			case "Arrays": {
				const materialize = fnUntraced(function* (cursor) {
					if (cursor.node?._tag !== "Array") return;
					const out = [];
					for (let i = 0; i < cursor.node.length; i++) out.push(yield* loadChildCursor(cursor, i));
					return out;
				});
				return decodeFromCursor(ast.recur(recur), materialize);
			}
			case "Union":
				for (const member of ast.types) recur(member);
				if (!isScalarInput(ast)) return ast.recur(recur);
				break;
			case "Suspend": {
				const target = ast.thunk();
				if (!seen.has(target)) recur(target);
				return ast.recur(recur);
			}
			case "Declaration":
			case "Any": throw new globalThis.Error("Config.schema does not support opaque StringTree encodings", { cause: ast });
		}
		return decodeFromCursor(ast, (cursor) => succeed$1(cursor.node?.value));
	});
	return recur(root);
});
function schema(codec, path) {
	const codecStringTree = toCodecStringTree(codec);
	const encodedAst = toEncoded(codecStringTree.ast);
	const decodeCursor = decodeUnknownEffect$1(make$9(toConfigCursorAST(codecStringTree.ast)));
	const localPath = typeof path === "string" ? [path] : path ?? [];
	return make$5((provider, pathPrefix) => {
		const fullPath = [...pathPrefix, ...localPath];
		return loadCursor(provider, fullPath).pipe(flatMapEager((cursor) => decodeCursor(cursor).pipe(mapEager(succeed$5), catchEager((issue) => {
			const error = new ConfigError(new SchemaError(fullPath.length > 0 ? new Pointer(fullPath, issue) : issue));
			return hasProviderInput(encodedAst, cursor.node) ? fail$4(error) : succeed$1(fail$8(error));
		}))), mapReasons((reason) => isDieReason(reason) && isSourceError(reason.defect) ? makeFailReason(new ConfigError(reason.defect)).annotate(reasonAnnotations(reason)) : reason));
	});
}
function String$1(name) {
	return schema(String$2, name);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/FiberMap.js
var TypeId$7 = "~effect/FiberMap";
var isFiberMap = (u) => hasProperty(u, TypeId$7);
var Proto$3 = {
	[TypeId$7]: TypeId$7,
	[Symbol.iterator]() {
		if (this.state._tag === "Closed") return empty$7();
		return this.state.backing[Symbol.iterator]();
	},
	...PipeInspectableProto,
	toJSON() {
		return {
			_id: "FiberMap",
			state: this.state
		};
	}
};
var makeUnsafe = (backing, deferred) => {
	const self = Object.create(Proto$3);
	self.state = {
		_tag: "Open",
		backing,
		fibers: new Set()
	};
	self.deferred = deferred;
	return self;
};
var make$4 = () => acquireRelease(sync(() => makeUnsafe(empty$5(), makeUnsafe$5())), (map) => suspend$2(() => {
	const state = map.state;
	if (state._tag === "Closed") return void_;
	map.state = { _tag: "Closed" };
	return interruptAll(state.fibers).pipe(into(map.deferred));
}));
var internalFiberId = -1;
var isInternalInterruption = toPredicate(compose(filterInterruptors, has$1(internalFiberId)));
var setUnsafe = dual((args) => isFiberMap(args[0]), (self, key, fiber, options) => {
	if (self.state._tag === "Closed") {
		fiber.interruptUnsafe(internalFiberId);
		return;
	}
	const previous = get(self.state.backing, key);
	if (previous._tag === "Some") {
		if (previous.value === fiber) return;
		else if (options?.onlyIfMissing === true) {
			fiber.interruptUnsafe(internalFiberId);
			return;
		}
	}
	set$1(self.state.backing, key, fiber);
	self.state.fibers.add(fiber);
	if (previous._tag === "Some") previous.value.interruptUnsafe(internalFiberId);
	fiber.addObserver((exit) => {
		if (self.state._tag === "Closed") return;
		self.state.fibers.delete(fiber);
		const current = get(self.state.backing, key);
		if (isSome(current) && fiber === current.value) remove$1(self.state.backing, key);
		if (isFailure(exit) && (options?.propagateInterruption === true ? !isInternalInterruption(exit.cause) : !hasInterruptsOnly(exit.cause))) doneUnsafe(self.deferred, exit);
	});
});
var hasUnsafe = dual(2, (self, key) => self.state._tag === "Closed" ? false : has(self.state.backing, key));
var constInterruptedFiber = function() {
	let fiber = void 0;
	return () => {
		if (fiber === void 0) fiber = runFork(interrupt$1);
		return fiber;
	};
}();
var run = function() {
	const self = arguments[0];
	if (isEffect(arguments[2])) return runImpl(self, arguments[1], arguments[2], arguments[3]);
	const key = arguments[1];
	const options = arguments[2];
	return (effect) => runImpl(self, key, effect, options);
};
var runImpl = (self, key, effect, options) => withFiber((parent) => {
	if (self.state._tag === "Closed") return interrupt$1;
	else if (options?.onlyIfMissing === true && hasUnsafe(self, key)) return sync(constInterruptedFiber);
	const fiber = forkUnsafe$1(parent, effect, options?.startImmediately ?? true, true);
	setUnsafe(self, key, fiber, options);
	return succeed$1(fiber);
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/ManagedRuntime.js
var TypeId$6 = "~effect/ManagedRuntime";
var DisposingRuntimes = Reference("effect/ManagedRuntime/DisposingRuntimes", { defaultValue: () => new Set() });
var make$3 = (layer, options) => {
	const memoMap = options?.memoMap ?? makeMemoMapUnsafe();
	const scope = makeUnsafe$4("sequential");
	const layerScope = forkUnsafe(scope, "sequential");
	const fiberScope = forkUnsafe(scope, "parallel");
	const managedFibers = new WeakSet();
	const disposingFibers = new WeakSet();
	const defaultRunOptions = { onFiberStart(fiber) {
		managedFibers.add(fiber);
		if (disposingFibers.has(fiber)) return;
		runIn(fiber, fiberScope);
	} };
	const mergeRunOptions = (options) => options ? {
		...options,
		onFiberStart: options.onFiberStart ? (fiber) => {
			defaultRunOptions.onFiberStart(fiber);
			options.onFiberStart(fiber);
		} : defaultRunOptions.onFiberStart
	} : defaultRunOptions;
	let buildFiber;
	let disposed;
	const contextEffect = withFiber((fiber) => {
		if (!buildFiber) buildFiber = runFork(tap(buildWithMemoMap(layer, memoMap, layerScope), (context) => sync(() => {
			self.cachedContext = context;
		})), {
			scheduler: fiber.cache.scheduler,
			onFiberStart(fiber) {
				managedFibers.add(fiber);
				runIn(fiber, fiberScope);
			}
		});
		return flatten(await_(buildFiber));
	});
	const self = {
		[TypeId$6]: TypeId$6,
		memoMap,
		scope,
		contextEffect,
		cachedContext: void 0,
		context() {
			return self.cachedContext === void 0 ? runPromise(self.contextEffect) : Promise.resolve(self.cachedContext);
		},
		dispose() {
			return runPromise(self.disposeEffect);
		},
		[Symbol.asyncDispose]() {
			return self.dispose();
		},
		disposeEffect: withFiber((fiber) => {
			if (disposed !== void 0) {
				if (fiber.getRef(DisposingRuntimes).has(self)) return void_;
				for (let current = fiber; current; current = current._parent) if (managedFibers.has(current)) return void_;
				return _await(disposed);
			}
			fiberEnterUninterruptibleUnsafe(fiber);
			const done$3 = disposed = makeUnsafe$5();
			for (let current = fiber; current; current = current._parent) {
				disposingFibers.add(current);
				scopeRemoveFinalizerUnsafe(fiberScope, current);
			}
			self.contextEffect = die("ManagedRuntime disposed");
			self.cachedContext = void 0;
			return close(self.scope, void_$1).pipe(provideService(DisposingRuntimes, new Set(fiber.getRef(DisposingRuntimes)).add(self)), ensuring$2(done(done$3, void_$1)));
		}),
		runFork(effect, options) {
			return self.cachedContext === void 0 ? runFork(provide(self, effect), mergeRunOptions(options)) : runForkWith(self.cachedContext)(effect, mergeRunOptions(options));
		},
		runCallback(effect, options) {
			return self.cachedContext === void 0 ? runCallback(provide(self, effect), mergeRunOptions(options)) : runCallbackWith(self.cachedContext)(effect, mergeRunOptions(options));
		},
		runSyncExit(effect) {
			return self.cachedContext === void 0 ? runSyncExit(provide(self, effect)) : runSyncExitWith(self.cachedContext)(effect);
		},
		runSync(effect) {
			return self.cachedContext === void 0 ? runSync$1(provide(self, effect)) : runSyncWith(self.cachedContext)(effect);
		},
		runPromiseExit(effect, options) {
			return self.cachedContext === void 0 ? runPromiseExit(provide(self, effect), mergeRunOptions(options)) : runPromiseExitWith(self.cachedContext)(effect, mergeRunOptions(options));
		},
		runPromise(effect, options) {
			return self.cachedContext === void 0 ? runPromise(provide(self, effect), mergeRunOptions(options)) : runPromiseWith(self.cachedContext)(effect, mergeRunOptions(options));
		}
	};
	return self;
};
function provide(managed, effect) {
	return flatMap(managed.contextEffect, (context) => provideContext(effect, context));
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpBody.js
var TypeId$5 = "~effect/http/HttpBody";
var Proto$2 = class {
	[TypeId$5];
	constructor() {
		this[TypeId$5] = TypeId$5;
	}
	[NodeInspectSymbol]() {
		return this.toJSON();
	}
	toString() {
		return format$1(this, { ignoreToString: true });
	}
};
var Empty = class extends Proto$2 {
	_tag = "Empty";
	toJSON() {
		return {
			_id: "effect/HttpBody",
			_tag: "Empty"
		};
	}
};
var empty$1 = new Empty();
globalThis.Buffer;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/clientPath.js
var CurrentClientPath = Reference("effect/http/internal/clientPath/CurrentClientPath", { defaultValue: () => void 0 });
var currentClientPath = () => get$1(globalThis["~effect/Fiber/currentFiber"]?.context ?? empty$8(), CurrentClientPath);
var redactClientPath = (url, path) => {
	if (path.redacted === void 0) return url;
	const head = stripSearchAndHash(url);
	const origin = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i.exec(head)?.[0] ?? "";
	const pathname = head.slice(origin.length);
	if (pathname === path.redacted) return url;
	const tail = url.slice(head.length);
	return origin + (pathname === path.sent ? path.redacted : "/REDACTED") + tail;
};
var urlTemplate = (url, path) => path?.template !== void 0 && stripSearchAndHash(url).endsWith(path.path) ? path.template : void 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClientError.js
var TypeId$4 = "~effect/http/HttpClientError";
var isHttpClientError = (u) => hasProperty(u, TypeId$4);
var HttpClientError = class extends TaggedError$1("HttpClientError") {
	constructor(props) {
		if ("cause" in props.reason) super({
			...props,
			cause: props.reason.cause
		});
		else super(props);
	}
	[TypeId$4] = TypeId$4;
	get request() {
		return this.reason.request;
	}
	get response() {
		return "response" in this.reason ? this.reason.response : void 0;
	}
	get message() {
		return this.reason.message;
	}
	toJSON() {
		const json = super.toJSON();
		if (this.reason._tag === "InvalidUrlError") delete json.cause;
		return json;
	}
};
var formatReason = (tag) => tag.endsWith("Error") ? tag.slice(0, -5) : tag;
var formatMessage = (reason, description, info) => description ? `${reason}: ${description} (${info})` : `${reason} error (${info})`;
var responseRedactedNames = new WeakMap();
var responseRedactedPaths = new WeakMap();
var redactedUrls = new WeakMap();
var addRedactedNames = (reason, names, paths) => {
	let url = redactedUrls.get(reason);
	if (url === void 0) return;
	if (names !== void 0) url = redactUrl(url, names);
	for (const path of paths ?? []) url = redactClientPath(url, path);
	redactedUrls.set(reason, url);
};
var addResponseRedactedNames = (response, names, path) => {
	const existing = responseRedactedNames.get(response);
	responseRedactedNames.set(response, existing === void 0 ? names : [...existing, ...names]);
	if (path?.redacted !== void 0) responseRedactedPaths.set(response, [...responseRedactedPaths.get(response) ?? [], path]);
};
var addFailureRedactedNames = (cause, names, path) => {
	for (const reason of cause.reasons) if (isFailReason(reason) && isHttpClientError(reason.error)) addRedactedNames(reason.error.reason, names, path && [path]);
};
var ReasonError = (tag) => {
	class Base extends TaggedError$1(tag) {
		constructor(props) {
			super(props);
			const url = redactUrl(props.request.url);
			const path = currentClientPath();
			redactedUrls.set(this, path === void 0 ? url : redactClientPath(url, path));
			if (props.response !== void 0) addRedactedNames(this, responseRedactedNames.get(props.response), responseRedactedPaths.get(props.response));
		}
	}
	return Base;
};
var redactedUrl = (reason) => redactUrl(redactedUrls.get(reason) ?? reason.request.url);
var formatMethodAndUrl = (reason) => `${reason.request.method} ${redactedUrl(reason)}`;
var reasonToJSON = (reason, json) => ({
	...json,
	request: {
		_id: "HttpClientRequest",
		method: reason.request.method,
		url: redactedUrl(reason)
	},
	..."response" in reason ? { response: {
		_id: "HttpClientResponse",
		status: reason.response.status
	} } : void 0
});
var TransportError = class extends ReasonError("TransportError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		return formatMessage(formatReason(this._tag), this.description, this.methodAndUrl);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var EncodeError = class extends ReasonError("EncodeError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		return formatMessage(formatReason(this._tag), this.description, this.methodAndUrl);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var InvalidUrlError = class extends ReasonError("InvalidUrlError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		return formatMessage(formatReason(this._tag), this.description, this.methodAndUrl);
	}
	toJSON() {
		const { cause: _, ...rest } = reasonToJSON(this, super.toJSON());
		return rest;
	}
};
var StatusCodeError = class extends ReasonError("StatusCodeError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		const info = `${this.response.status} ${this.methodAndUrl}`;
		return formatMessage(formatReason(this._tag), this.description, info);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var DecodeError = class extends ReasonError("DecodeError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		const info = `${this.response.status} ${this.methodAndUrl}`;
		return formatMessage(formatReason(this._tag), this.description, info);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
var EmptyBodyError = class extends ReasonError("EmptyBodyError") {
	get methodAndUrl() {
		return formatMethodAndUrl(this);
	}
	get message() {
		const info = `${this.response.status} ${this.methodAndUrl}`;
		return formatMessage(formatReason(this._tag), this.description, info);
	}
	toJSON() {
		return reasonToJSON(this, super.toJSON());
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpMethod.js
var allShort = [
	["GET", "get"],
	["POST", "post"],
	["PUT", "put"],
	["DELETE", "del"],
	["PATCH", "patch"],
	["HEAD", "head"],
	["OPTIONS", "options"],
	["TRACE", "trace"],
	["QUERY", "query"]
];
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/httpBody.js
var updateHeaders = (headers, body) => {
	if (body._tag === "Empty" || body._tag === "FormData") return remove(remove(headers, "content-type"), "content-length");
	headers = body.contentType === void 0 ? remove(headers, "content-type") : set(headers, "content-type", body.contentType);
	return updateContentLength(headers, body);
};
var updateContentLength = (headers, body) => {
	const contentLength = body._tag === "Empty" || body._tag === "FormData" ? void 0 : body.contentLength;
	return contentLength === void 0 ? remove(headers, "content-length") : set(headers, "content-length", contentLength.toString());
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/Url.js
var UrlError = class extends TaggedError$1("UrlError") {};
var make$2 = (url, params, hash) => try_$2({
	try: () => {
		const urlInstance = new URL(url, baseUrl());
		for (let i = 0; i < params.params.length; i++) {
			const [key, value] = params.params[i];
			if (value !== void 0) urlInstance.searchParams.append(key, unwrap(value));
		}
		if (hash !== void 0) urlInstance.hash = hash;
		return urlInstance;
	},
	catch: (cause) => new UrlError({ cause })
});
var baseUrl = () => {
	if ("location" in globalThis && globalThis.location !== void 0 && globalThis.location.origin !== void 0 && globalThis.location.pathname !== void 0) {
		const base = location.origin + location.pathname;
		try {
			return new URL(base).href;
		} catch {
			return;
		}
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClientRequest.js
var TypeId$3 = "~effect/http/HttpClientRequest";
var Proto$1 = {
	[TypeId$3]: TypeId$3,
	...BaseProto,
	toJSON() {
		return {
			_id: "HttpClientRequest",
			method: this.method,
			url: redactUrl(this.url),
			urlParams: this.urlParams,
			hash: this.hash,
			headers: redact$2(this.headers),
			body: this.body.toJSON()
		};
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
function makeWith$1(method, url, urlParams, hash, headers, body) {
	const self = Object.create(Proto$1);
	self.method = method;
	self.url = url;
	self.urlParams = urlParams;
	self.hash = hash;
	self.headers = headers;
	self.body = body;
	return self;
}
var empty = makeWith$1("GET", "", empty$2, none(), empty$3, empty$1);
var make$1 = (method) => (url, options) => modify(empty, {
	method,
	url,
	...options ?? void 0
});
var modify = dual(2, (self, options) => {
	let result = self;
	if (options.method) result = setMethod(result, options.method);
	if (options.url) result = setUrl(result, options.url);
	if (options.headers) result = setHeaders(result, options.headers);
	if (options.urlParams) result = setUrlParams(result, options.urlParams);
	if (options.hash) result = setHash(result, options.hash);
	if (options.body) result = setBody(result, options.body);
	if (options.accept) result = accept(result, options.accept);
	if (options.acceptJson) result = acceptJson(result);
	return result;
});
var setMethod = dual(2, (self, method) => makeWith$1(method, self.url, self.urlParams, self.hash, self.headers, self.body));
var setHeader = dual(3, (self, key, value) => makeWith$1(self.method, self.url, self.urlParams, self.hash, set(self.headers, key, value), self.body));
var setHeaders = dual(2, (self, input) => makeWith$1(self.method, self.url, self.urlParams, self.hash, setAll$1(self.headers, input), self.body));
var accept = dual(2, (self, mediaType) => setHeader(self, "Accept", mediaType));
var acceptJson = accept("application/json");
var setUrl = dual(2, (self, url) => {
	if (typeof url === "string") return makeWith$1(self.method, url, self.urlParams, self.hash, self.headers, self.body);
	const clone = new URL(url.toString());
	const urlParams = fromInput(clone.searchParams);
	const hash = fromNullishOr(clone.hash === "" ? void 0 : clone.hash.slice(1));
	clone.search = "";
	clone.hash = "";
	return makeWith$1(self.method, clone.toString(), urlParams, hash, self.headers, self.body);
});
var setUrlParams = dual(2, (self, input) => makeWith$1(self.method, self.url, setAll(self.urlParams, input), self.hash, self.headers, self.body));
var setHash = dual(2, (self, hash) => makeWith$1(self.method, self.url, self.urlParams, some(hash), self.headers, self.body));
var setBody = dual(2, (self, body) => {
	return makeWith$1(self.method, self.url, self.urlParams, self.hash, updateHeaders(self.headers, body), body);
});
function toUrl(self) {
	const r = make$2(self.url, self.urlParams, getOrUndefined$1(self.hash));
	if (isSuccess$1(r)) return some(r.success);
	return none();
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpIncomingMessage.js
var TypeId$2 = "~effect/http/HttpIncomingMessage";
var inspect = (self, that) => {
	return {
		...that,
		headers: redact$2(self.headers),
		remoteAddress: self.remoteAddress
	};
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/webResponse.js
var WebSourceSymbol = "~effect/http/HttpClientResponse/WebSource";
var getWebSource = (self) => self[WebSourceSymbol]?.();
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClientResponse.js
var TypeId$1 = "~effect/http/HttpClientResponse";
var fromWeb = (request, source) => new WebHttpClientResponse(request, source);
var WebHttpClientResponse = class extends Class$1 {
	[TypeId$2];
	[TypeId$1];
	request;
	source;
	constructor(request, source) {
		super();
		this.request = request;
		this.source = source;
		this[TypeId$2] = TypeId$2;
		this[TypeId$1] = TypeId$1;
	}
	toJSON() {
		return inspect(this, {
			_id: "HttpClientResponse",
			request: this.request.toJSON(),
			status: this.status
		});
	}
	get status() {
		return this.source.status;
	}
	get url() {
		if (this.source.url) return this.source.url.split("#")[0];
		const url = toUrl(this.request);
		if (isNone(url)) return "";
		url.value.hash = "";
		return url.value.href;
	}
	cachedHeaders;
	get headers() {
		return this.cachedHeaders ??= fromInput$1(this.source.headers);
	}
	cachedCookies;
	get cookies() {
		if (this.cachedCookies) return this.cachedCookies;
		return this.cachedCookies = fromSetCookie(this.source.headers.getSetCookie?.() ?? []);
	}
	get remoteAddress() {
		return none();
	}
	[WebSourceSymbol]() {
		return this.source;
	}
	get stream() {
		return this.source.body ? fromReadableStream({
			evaluate: () => this.source.body,
			onError: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}) : fail(new HttpClientError({ reason: new EmptyBodyError({
			request: this.request,
			response: this,
			description: "can not create stream from empty body"
		}) }));
	}
	get json() {
		return flatMap(this.text, (text) => try_({
			try: () => text === "" ? null : JSON.parse(text),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}));
	}
	textBody;
	get text() {
		return this.textBody ??= map$1(this.arrayBuffer, (_) => new TextDecoder().decode(_));
	}
	get urlParamsBody() {
		return flatMap(this.arrayBuffer, (bytes) => try_({
			try: () => fromInput(fromBody(bytes)),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}));
	}
	formDataBody;
	get formData() {
		return this.formDataBody ??= tryPromise({
			try: () => this.source.formData(),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}).pipe(cached, runSync$1);
	}
	arrayBufferBody;
	get arrayBuffer() {
		if (this.arrayBufferBody) return this.arrayBufferBody;
		this.arrayBufferBody = tryPromise({
			try: () => this.source.arrayBuffer(),
			catch: (cause) => new HttpClientError({ reason: new DecodeError({
				request: this.request,
				response: this,
				cause
			}) })
		}).pipe(cached, runSync$1);
		return this.arrayBufferBody;
	}
	get upgrade() {
		return fail$4(new HttpClientError({ reason: new StatusCodeError({
			request: this.request,
			response: this,
			description: "fetch cannot hand over the connection of an HTTP upgrade"
		}) }));
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpTraceContext.js
var toHeaders = (span) => fromRecordUnsafe({
	b3: `${span.traceId}-${span.spanId}-${span.sampled ? "1" : "0"}${match$3(span.parent, {
		onNone: () => "",
		onSome: (parent) => `-${parent.spanId}`
	})}`,
	traceparent: `00-${span.traceId.padStart(32, "0")}-${span.spanId}-${span.sampled ? "01" : "00"}`
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/internal/tracing.js
var defaultPorts = {
	"http:": 80,
	"https:": 443,
	"ws:": 80,
	"wss:": 443
};
var addUrlAttributes = (span, url, redactedNames, path) => {
	const redactPath = (url) => path === void 0 ? url : redactClientPath(url, path);
	const query = redactUrl(url.search, redactedNames).slice(1);
	span.attribute("url.full", redactPath(redactUrl(url.href, redactedNames)));
	span.attribute("url.path", redactPath(url.pathname));
	if (query !== "") span.attribute("url.query", query);
	span.attribute("url.scheme", url.protocol.slice(0, -1));
	if (url.hostname !== "") {
		span.attribute("server.address", url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname);
		const port = url.port === "" ? defaultPorts[url.protocol] : Number(url.port);
		if (port !== void 0) span.attribute("server.port", port);
	}
};
var redactedNames = (urlParams, redactedNames) => {
	const keys = urlParams.params.filter(([, value]) => typeof value !== "string").map(([key]) => key);
	return keys.length === 0 ? redactedNames : [...redactedNames, ...new URLSearchParams(keys.map((key) => [key, ""])).keys()];
};
var addHeaderAttributes = (span, phase, headers, filter, redactedNames) => {
	for (const name in headers) {
		if (!filter(name, phase)) continue;
		span.attribute(`http.${phase}.header.${name}`, isRedactedName$1(name, redactedNames) ? "<redacted>" : headers[name]);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/HttpClient.js
var TypeId = "~effect/http/HttpClient";
var HttpClient = Service("effect/HttpClient");
var transformResponse = dual(2, (self, f) => makeWith((request) => f(self.postprocess(request)), self.preprocess));
var makeWith = (postprocess, preprocess) => {
	const self = Object.create(Proto);
	self.preprocess = preprocess;
	self.postprocess = postprocess;
	self.execute = function(request) {
		return postprocess(preprocess(request));
	};
	return self;
};
var Proto = {
	[TypeId]: TypeId,
	pipe() {
		return pipeArguments(this, arguments);
	},
	...BaseProto,
	toJSON() {
		return { _id: "effect/HttpClient" };
	},
	...Object.fromEntries(allShort.map(([fullMethod, method]) => [method, function(url, options) {
		return this.execute(make$1(fullMethod)(url, options));
	}]))
};
var make = (f) => makeWith((effect) => flatMap(effect, (request) => withFiber((fiber) => {
	const scope = fiber.getRef(RequestScope);
	const controller = new AbortController();
	const urlParamsRedactedNames = fiber.getRef(CurrentRedactedNames);
	const redactedPath = fiber.getRef(CurrentClientPath);
	const urlResult = make$2(request.url, request.urlParams, getOrUndefined$1(request.hash));
	if (isFailure$1(urlResult)) {
		const cause = fail$6(new HttpClientError({ reason: new InvalidUrlError({
			request,
			cause: urlResult.failure
		}) }));
		addFailureRedactedNames(cause, urlParamsRedactedNames, redactedPath);
		return failCause$1(cause);
	}
	const url = urlResult.success;
	const send = (request) => scope === void 0 ? f(request, url, controller.signal, fiber) : flatMap(addFinalizer$1(scope, sync(() => controller.abort())), () => f(request, url, controller.signal, fiber));
	const exchange = (request, onResponse) => uninterruptibleMask((restore) => matchCauseEffect(restore(send(request)), {
		onSuccess: (response) => {
			response = trackResponse(response, controller, scope !== void 0, urlParamsRedactedNames, redactedPath);
			onResponse?.(response);
			return succeed$1(response);
		},
		onFailure: (cause) => {
			if (hasInterrupts(cause)) controller.abort();
			addFailureRedactedNames(cause, urlParamsRedactedNames, redactedPath);
			return failCause$1(cause);
		}
	}));
	if (!fiber.getRef(TracerEnabled) || fiber.getRef(DisablePropagation) || fiber.getRef(TracerDisabledWhen)(request)) return exchange(request);
	const template = urlTemplate(request.url, redactedPath);
	return useSpan(fiber.getRef(SpanNameGenerator)(request, { template }), { kind: "client" }, (span) => {
		span.attribute("http.request.method", request.method);
		if (template !== void 0) span.attribute("url.template", template);
		const redactedHeaderNames = fiber.getRef(CurrentRedactedNames$1);
		addUrlAttributes(span, url, redactedNames(request.urlParams, urlParamsRedactedNames), redactedPath);
		const headerFilter = fiber.getRef(TracerHeaderFilter);
		addHeaderAttributes(span, "request", request.headers, headerFilter, redactedHeaderNames);
		request = fiber.getRef(TracerPropagationEnabled) ? setHeaders(request, toHeaders(span)) : request;
		return withParentSpan(exchange(request, (response) => {
			span.attribute("http.response.status_code", response.status);
			addHeaderAttributes(span, "response", response.headers, headerFilter, redactedHeaderNames);
			if (response.status >= 400 && response.status < 600) {
				span.attribute("error.type", String(response.status));
				endSpanWithStatusError(fiber, span, request, response);
			}
		}), span, { captureStackTrace: false });
	});
})), succeed$1);
var endSpanWithStatusError = (fiber, span, request, response) => {
	const stackTraceLimit = getStackTraceLimit();
	setStackTraceLimit(0);
	let exit;
	try {
		exit = fail$5(new HttpClientError({ reason: new StatusCodeError({
			request,
			response
		}) }));
	} finally {
		setStackTraceLimit(stackTraceLimit);
	}
	span.end(fiber.getRef(TracerTimingEnabled) ? fiber.getRef(Clock).currentTimeNanosUnsafe() : BigInt(0), exit);
};
var TracerDisabledWhen = Reference("effect/http/HttpClient/TracerDisabledWhen", { defaultValue: () => constFalse });
var TracerHeaderFilter = Reference("effect/http/HttpClient/TracerHeaderFilter", { defaultValue: () => constFalse });
var TracerPropagationEnabled = Reference("effect/http/HttpClient/TracerPropagationEnabled", { defaultValue: constTrue });
var SpanNameGenerator = Reference("effect/http/HttpClient/SpanNameGenerator", { defaultValue: () => (request, { template }) => template === void 0 ? request.method : `${request.method} ${template}` });
var layerMergedContext = (effect$1) => effect(HttpClient)(contextWith((context) => map$1(effect$1, (client) => transformResponse(client, updateContext$1((input) => merge$2(context, input))))));
var responseRegistry = (() => {
	if ("FinalizationRegistry" in globalThis && globalThis.FinalizationRegistry) {
		const registry = new FinalizationRegistry((controller) => {
			try {
				controller.abort();
			} catch {}
		});
		return {
			register(response, controller) {
				registry.register(response, controller, response);
			},
			unregister(response) {
				registry.unregister(response);
			}
		};
	}
	const timers = new WeakMap();
	return {
		register(response, controller) {
			timers.set(response, setTimeout(() => controller.abort(), 5e3));
		},
		unregister(response) {
			const timer = timers.get(response);
			if (timer === void 0) return;
			clearTimeout(timer);
			timers.delete(response);
		}
	};
})();
var RequestScope = Reference("effect/http/HttpClient/RequestScope", { defaultValue: () => void 0 });
var responseControllers = new WeakMap();
var trackResponse = (response, controller, scoped, urlParamsRedactedNames, redactedPath) => {
	addResponseRedactedNames(response, urlParamsRedactedNames, redactedPath);
	if (!scoped) {
		responseRegistry.register(response, controller);
		response = new InterruptibleResponse(response, controller);
		addResponseRedactedNames(response, urlParamsRedactedNames, redactedPath);
	}
	responseControllers.set(response, controller);
	return response;
};
var InterruptibleResponse = class {
	original;
	controller;
	constructor(original, controller) {
		this.original = original;
		this.controller = controller;
	}
	[TypeId$1] = TypeId$1;
	[TypeId$2] = TypeId$2;
	applyInterrupt(effect) {
		return suspend$2(() => {
			responseRegistry.unregister(this.original);
			return onInterrupt(effect, () => sync(() => {
				this.controller.abort();
			}));
		});
	}
	get request() {
		return this.original.request;
	}
	get url() {
		return this.original.url;
	}
	get status() {
		return this.original.status;
	}
	get headers() {
		return this.original.headers;
	}
	get cookies() {
		return this.original.cookies;
	}
	get remoteAddress() {
		return this.original.remoteAddress;
	}
	get formData() {
		return this.applyInterrupt(this.original.formData);
	}
	get text() {
		return this.applyInterrupt(this.original.text);
	}
	get json() {
		return this.applyInterrupt(this.original.json);
	}
	get urlParamsBody() {
		return this.applyInterrupt(this.original.urlParamsBody);
	}
	get arrayBuffer() {
		return this.applyInterrupt(this.original.arrayBuffer);
	}
	get upgrade() {
		return this.applyInterrupt(this.original.upgrade);
	}
	[WebSourceSymbol]() {
		const source = getWebSource(this.original);
		if (source !== void 0) responseRegistry.unregister(this.original);
		return source;
	}
	get stream() {
		return suspend(() => {
			responseRegistry.unregister(this.original);
			return ensuring(this.original.stream, sync(() => {
				this.controller.abort();
			}));
		});
	}
	toJSON() {
		return this.original.toJSON();
	}
	[NodeInspectSymbol]() {
		return this.original[NodeInspectSymbol]();
	}
	pipe() {
		return pipeArguments(this, arguments);
	}
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/http/FetchHttpClient.js
var Fetch = Reference("effect/http/FetchHttpClient/Fetch", { defaultValue: () => globalThis.fetch });
var StreamBodyFallback = Reference("effect/http/FetchHttpClient/StreamBodyFallback", { defaultValue: () => "error" });
var RequestInit = class extends Service()("effect/http/FetchHttpClient/RequestInit") {};
var supportsStreamBody;
var detectStreamBodySupport = () => {
	try {
		let duplexAccessed = false;
		const body = new ReadableStream();
		const request = new Request("https://example.com", {
			method: "POST",
			body,
			get duplex() {
				duplexAccessed = true;
				return "half";
			}
		});
		return (duplexAccessed || request.body === body) && !request.headers.has("Content-Type");
	} catch {
		return false;
	}
};
var layer = layerMergedContext(succeed$1(make((request, url, signal, fiber) => {
	if (request.headers.upgrade !== void 0) return fail$4(new HttpClientError({ reason: new TransportError({
		request,
		description: "fetch cannot send an HTTP upgrade request"
	}) }));
	const fetch = getOrUndefined(fiber.context, Fetch);
	const options = getOrUndefined(fiber.context, RequestInit) ?? {};
	let headers = options.headers ? merge$1(fromInput$1(options.headers), request.headers) : request.headers;
	if (headers["content-length"]) headers = remove(headers, "content-length");
	let uploadController;
	const stopUpload = sync(() => uploadController?.abort());
	const send = (body) => map$1(tryPromise({
		try: () => {
			const init = {
				...options,
				method: request.method,
				headers,
				body,
				duplex: typeof ReadableStream !== "undefined" && body instanceof ReadableStream ? "half" : void 0,
				signal: uploadController ? AbortSignal.any([signal, uploadController.signal]) : signal
			};
			return fetch ? fetch(url, init) : globalThis.fetch(url, init);
		},
		catch: (cause) => new HttpClientError({ reason: new TransportError({
			request,
			cause
		}) })
	}), (response) => {
		const original = fromWeb(request, response);
		if (!uploadController) return original;
		if (response.body === null) uploadController.abort();
		return Object.create(original, {
			...Object.fromEntries([
				"arrayBuffer",
				"text",
				"json",
				"formData",
				"urlParamsBody"
			].map((key) => [key, { get: () => ensuring$2(original[key], stopUpload) }])),
			stream: { get: () => ensuring(original.stream, stopUpload) }
		});
	}).pipe(onError(() => stopUpload));
	switch (request.body._tag) {
		case "Raw":
		case "Uint8Array": return send(request.body.body);
		case "FormData": return send(request.body.formData);
		case "Stream":
			supportsStreamBody ??= detectStreamBodySupport();
			if (supportsStreamBody) {
				uploadController = new AbortController();
				const uploadSignal = AbortSignal.any([signal, uploadController.signal]);
				const stopped = callback((resume) => {
					const onAbort = () => resume(interrupt$1);
					if (uploadSignal.aborted) {
						onAbort();
						return;
					}
					uploadSignal.addEventListener("abort", onAbort, { once: true });
					return sync(() => uploadSignal.removeEventListener("abort", onAbort));
				});
				return flatMap(toReadableStreamEffect(interruptWhen(request.body.stream, stopped)), send);
			}
			if (fiber.getRef(StreamBodyFallback) === "error") return fail$4(new HttpClientError({ reason: new EncodeError({
				request,
				description: "Streaming request bodies are not supported in this runtime"
			}) }));
			return mkArrayBuffer(request.body.stream).pipe(mapError((cause) => new HttpClientError({ reason: new EncodeError({
				request,
				cause
			}) })), flatMap(send));
	}
	return send(void 0);
})));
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
var nodeFileSystem = makeNoop({
	exists: (p) => promise(() => fsp.access(p).then(() => true).catch(() => false)),
	readFile: (p) => tryPromise({
		try: async () => new Uint8Array(await fsp.readFile(p)),
		catch: (cause) => toSystemError("readFile", p, cause)
	}),
	readFileString: (p, encoding) => tryPromise({
		try: () => fsp.readFile(p, { encoding: encoding ?? "utf8" }),
		catch: (cause) => toSystemError("readFileString", p, cause)
	}),
	writeFile: (p, data) => tryPromise({
		try: () => fsp.writeFile(p, data),
		catch: (cause) => toSystemError("writeFile", p, cause)
	}),
	writeFileString: (p, data) => tryPromise({
		try: () => fsp.writeFile(p, data, "utf8"),
		catch: (cause) => toSystemError("writeFileString", p, cause)
	}),
	makeDirectory: (p, options) => tryPromise({
		try: async () => {
			await fsp.mkdir(p, {
				recursive: options?.recursive ?? false,
				...options?.mode !== void 0 ? { mode: options.mode } : {}
			});
		},
		catch: (cause) => toSystemError("makeDirectory", p, cause)
	}),
	readDirectory: (p) => tryPromise({
		try: () => fsp.readdir(p),
		catch: (cause) => toSystemError("readDirectory", p, cause)
	}),
	remove: (p, options) => tryPromise({
		try: () => fsp.rm(p, {
			recursive: options?.recursive ?? false,
			force: options?.force ?? false
		}),
		catch: (cause) => toSystemError("remove", p, cause)
	}),
	rename: (oldPath, newPath) => tryPromise({
		try: () => fsp.rename(oldPath, newPath),
		catch: (cause) => toSystemError("rename", oldPath, cause)
	}),
	realPath: (p) => tryPromise({
		try: () => fsp.realpath(p),
		catch: (cause) => toSystemError("realPath", p, cause)
	}),
	stat: (p) => tryPromise({
		try: async () => {
			const st = await fsp.stat(p);
			return makeFileInfo(st.isDirectory() ? "Directory" : st.isSymbolicLink() ? "SymbolicLink" : "File", st.size, st.mtimeMs);
		},
		catch: (cause) => toSystemError("stat", p, cause)
	})
});
var makeNodePathService = (impl, windows) => make$7({
	...impl,
	fromFileUrl: (url) => try_({
		try: () => fileURLToPath(url, windows === void 0 ? void 0 : { windows }),
		catch: (cause) => new BadArgument({
			module: "Path",
			method: "fromFileUrl",
			cause
		})
	}),
	toFileUrl: (p) => try_({
		try: () => pathToFileURL(p, windows === void 0 ? void 0 : { windows }),
		catch: (cause) => new BadArgument({
			module: "Path",
			method: "toFileUrl",
			cause
		})
	})
});
var NodePathLayer = succeed$2(Path, makeNodePathService(nodePath));
succeed$2(Path, makeNodePathService(nodePath.posix, false));
succeed$2(Path, makeNodePathService(nodePath.win32, true));
var desktopBridgeRuntime = make$3(mergeAll(mergeAll(succeed$2(FileSystem, nodeFileSystem), NodePathLayer), layer));
decodeUnknownOption(fromJsonString(Record(String$2, Unknown)));
var isNonFatalDebugEnabled = () => {
	try {
		if (typeof process !== "undefined" && process.env) {
			const flag = process.env["OA_DEBUG_ERRORS"] ?? process.env["DEBUG"];
			return flag === "1" || flag === "true" || Boolean(flag && flag.includes("openagents"));
		}
		if (typeof globalThis !== "undefined") return Boolean(globalThis["__OA_DEBUG_ERRORS__"]);
	} catch {
		return false;
	}
	return false;
};
var recordNonFatalError = (scope, error, detail) => {
	if (!isNonFatalDebugEnabled()) return;
	const message = error instanceof Error ? error.message : String(error);
	const suffix = detail ? ` (${detail})` : "";
	console.debug(`[${scope}] non-fatal error${suffix}: ${message}`);
};
// src/standalone/desktop-host-bridge/bridge-types.ts
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var asObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
var errCode = (err) => isObj(err) && typeof err["code"] === "string" ? err["code"] : "";
var errStatus = (err) => isObj(err) && typeof err["status"] === "number" ? err["status"] : void 0;
new TextEncoder();
Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
new Uint32Array([
	0x428a2f98,
	0x71374491,
	0xb5c0fbcf,
	0xe9b5dba5,
	961987163,
	0x59f111f1,
	0x923f82a4,
	0xab1c5ed5,
	0xd807aa98,
	310598401,
	607225278,
	0x550c7dc3,
	0x72be5d74,
	0x80deb1fe,
	0x9bdc06a7,
	0xc19bf174,
	0xe49b69c1,
	0xefbe4786,
	0xfc19dc6,
	604807628,
	770255983,
	0x4a7484aa,
	0x5cb0a9dc,
	0x76f988da,
	0x983e5152,
	0xa831c66d,
	0xb00327c8,
	0xbf597fc7,
	0xc6e00bf3,
	0xd5a79147,
	0x6ca6351,
	338241895,
	666307205,
	773529912,
	0x4d2c6dfc,
	0x53380d13,
	0x650a7354,
	0x766a0abb,
	0x81c2c92e,
	0x92722c85,
	0xa2bfe8a1,
	0xa81a664b,
	0xc24b8b70,
	0xc76c51a3,
	0xd192e819,
	0xd6990624,
	0xf40e3585,
	275423344,
	430227734,
	506948616,
	659060556,
	883997877,
	958139571,
	0x4ed8aa4a,
	0x5b9cca4f,
	0x682e6ff3,
	0x748f82ee,
	0x78a5636f,
	0x84c87814,
	0x8cc70208,
	0x90befffa,
	0xa4506ceb,
	0xbef9a3f7,
	0xc67178f2
]);
decodeUnknownOption(fromJsonString(Unknown));
Literals([
	"auto",
	"atif_jsonl",
	"atif_json",
	"claude_jsonl",
	"claude_export_json",
	"codex_jsonl",
	"chatgpt_json",
	"hermes_jsonl",
	"grok_jsonl",
	"gemini_cli_json",
	"cursor_jsonl",
	"cline_json",
	"antigravity_jsonl",
	"openagents_json",
	"messages_json"
]);
var cleanAntigravityUserMessage = (raw) => {
	if (!raw || raw.trim().length === 0) return "";
	let text = raw;
	const requestBlocks = [];
	const reqRegex = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gi;
	let match;
	while ((match = reqRegex.exec(text)) !== null) {
		const inner = (match[1] ?? "").trim();
		if (inner.length > 0) requestBlocks.push(inner);
	}
	if (requestBlocks.length > 0) text = requestBlocks.join("\n\n");
	else text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "").replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "").replace(/<\/?USER_REQUEST>/gi, "").replace(/\[file\s+"[^"]*"[^\]]*was omitted because its type[^\]]*\]/gi, "");
	return text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "").replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "").replace(/<\/?USER_REQUEST>/gi, "").replace(/\[file\s+"[^"]*"[^\]]*was omitted because its type[^\]]*\]/gi, "").replace(/\n{3,}/g, "\n\n").trim();
};
var cleanImportedMarkdownText = (raw) => {
	if (!raw || !raw.includes("file://")) return raw;
	return raw.replace(/\[([^\]]+)\]\(file:\/\/\/[^)\s]+\)/g, (_full, label) => {
		const trimmed = label.trim();
		if (trimmed.startsWith("`") && trimmed.endsWith("`")) return trimmed;
		return `\`${trimmed}\``;
	});
};
// ../../packages/shared/src/node/desktop-chat-history.ts
var JsonRecordSchema = fromJsonString(Record(String$2, Unknown));
var JsonUnknownSchema = fromJsonString(Unknown);
var decodeJsonRecordOption = decodeUnknownOption(JsonRecordSchema);
decodeUnknownOption(JsonUnknownSchema);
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
		return fs.statSync(p);
	} catch {
		return null;
	}
};
var syncReadBytes = (p) => fs.readFileSync(p);
var SyncCompatPersistenceLayer = mergeAll(succeed$2(FileSystem, makeNoop({
	exists: (p) => sync(() => syncStatOrNull(p) !== null),
	realPath: (p) => try_({
		try: () => fs.realpathSync(p),
		catch: (c) => toSyncFsError("realPath", p, c)
	}),
	stat: (p) => suspend$2(() => {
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
		try: () => fs.readdirSync(p),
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
})), NodePathLayer);
var runSyncWithPersistence = (effect) => runSync$1(effect.pipe(provide$1(SyncCompatPersistenceLayer)));
var infoMtimeMs = (info) => isSome(info.mtime) ? info.mtime.value.getTime() : 0;
var DESKTOP_CHATS_DEFAULT_MAX_CHARS = 12e3;
var DESKTOP_CHATS_MAX_CHARS = 32e3;
var MAX_MESSAGE_CHARS = 4e3;
var MAX_ARTIFACT_EXCERPT_CHARS = 500;
var MAX_PREVIEW_CHARS = 240;
var MAX_TITLE_CHARS = 120;
var MAX_READ_BYTES = 8388608;
var MAX_SCAN_FILE_BYTES = 1572864;
var AJR1_HEADER_BYTES = 57;
var AJR1_TRAILER_BYTES = 32;
var AJR1_MIN_RECORD_BYTES = 89;
var ANTIGRAVITY_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
var OPENAGENTS_ID_RE = /^[a-zA-Z0-9._-]{3,120}$/;
var scrubChatSecrets = (input) => {
	if (typeof input !== "string" || input.length === 0) return "";
	let out = input;
	out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
	out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\n]*/g, "[REDACTED_PRIVATE_KEY]");
	out = out.replace(/\b((?:x-goog-api-key|x-oa-[a-z0-9-]+|x-api-key)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi, "$1[REDACTED_HEADER_SECRET]");
	out = out.replace(/\b((?:OA_[A-Z0-9_]*(?:SECRET|TOKEN|KEY)|CONVEX_DEPLOY_KEY)\s*=\s*["']?)[^\s"'`,;}{]{4,}/g, "$1[REDACTED_ENV_SECRET]");
	out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED_TOKEN]");
	out = out.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED_GITHUB_TOKEN]");
	out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED_GOOGLE_KEY]");
	out = out.replace(/\bsk-(?:proj-|ant-|live-|test-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_SECRET]");
	out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]");
	out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, "[REDACTED_SLACK_TOKEN]");
	out = out.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]");
	return out;
};
var isValidAntigravityChatId = (raw) => {
	if (typeof raw !== "string") return false;
	if (!ANTIGRAVITY_ID_RE.test(raw)) return false;
	if (raw.includes("..")) return false;
	return true;
};
var normalizeOpenAgentsSessionFilename = (raw) => {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!OPENAGENTS_ID_RE.test(trimmed)) return null;
	if (trimmed.includes("..") || trimmed.startsWith(".") || trimmed.includes("/") || trimmed.includes("\\")) return null;
	const filename = trimmed.endsWith(".ajr") ? trimmed : `${trimmed}.ajr`;
	if (!OPENAGENTS_ID_RE.test(filename) || filename.length <= 4) return null;
	return filename;
};
var isValidOpenAgentsChatId = (raw) => normalizeOpenAgentsSessionFilename(raw) !== null;
var clipText = (text, maxChars) => {
	const cleaned = text.trim();
	if (cleaned.length <= maxChars) return cleaned;
	if (maxChars <= 1) return cleaned.slice(0, Math.max(0, maxChars));
	return `${cleaned.slice(0, maxChars - 1)}…`;
};
var collapseLine = (text, maxChars) => clipText(text.replace(/\s+/g, " ").trim(), maxChars);
var parseTimestampMs = (raw) => {
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw < 1e12 ? Math.floor(raw * 1e3) : Math.floor(raw);
	if (typeof raw === "string" && raw.trim().length > 0) {
		const parsed = Date.parse(raw);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
};
var resolveContainedPathEffect = (baseDir, ...segments) => gen(function* () {
	const fileSys = yield* FileSystem;
	const pathSvc = yield* Path;
	const baseRealOpt = yield* fileSys.realPath(pathSvc.resolve(baseDir)).pipe(option$1);
	if (isNone(baseRealOpt)) return null;
	const baseReal = baseRealOpt.value;
	const candidate = pathSvc.resolve(baseReal, ...segments);
	if (candidate !== baseReal && !candidate.startsWith(`${baseReal}${pathSvc.sep}`)) return null;
	const targetRealOpt = yield* fileSys.realPath(candidate).pipe(option$1);
	if (isNone(targetRealOpt)) return null;
	const targetReal = targetRealOpt.value;
	if (targetReal !== baseReal && !targetReal.startsWith(`${baseReal}${pathSvc.sep}`)) return null;
	return targetReal;
});
var readBoundedBufferEffect = (filePath, maxBytes) => gen(function* () {
	const fileSys = yield* FileSystem;
	const statOpt = yield* fileSys.stat(filePath).pipe(option$1);
	if (isNone(statOpt)) return null;
	const stat = statOpt.value;
	if (stat.type !== "File" || Number(stat.size) <= 0) return null;
	const bytesOpt = yield* fileSys.readFile(filePath).pipe(option$1);
	if (isNone(bytesOpt)) return null;
	const bytes = bytesOpt.value;
	return Buffer.from(bytes.byteLength <= maxBytes ? bytes : bytes.subarray(0, maxBytes));
});
var extractTextFromContentField = (raw) => {
	if (typeof raw === "string") return raw.trim();
	if (Array.isArray(raw)) {
		const parts = [];
		for (const item of raw) if (typeof item === "string") {
			if (item.trim()) parts.push(item.trim());
		} else if (item && typeof item === "object") {
			const rec = item;
			if (typeof rec["text"] === "string" && rec["text"].trim()) parts.push(rec["text"].trim());
			else if (typeof rec["content"] === "string" && rec["content"].trim()) parts.push(rec["content"].trim());
		}
		return parts.join("\n").trim();
	}
	return "";
};
var parseAntigravityTranscriptJsonl = (raw) => {
	const messages = [];
	if (!raw || raw.length === 0) return messages;
	const lines = raw.split("\n");
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed[0] !== "{") continue;
		const decoded = decodeJsonRecordOption(trimmed);
		if (isNone(decoded)) continue;
		const obj = decoded.value;
		const stepType = typeof obj["type"] === "string" ? obj["type"].toUpperCase() : "";
		const rawRole = typeof obj["role"] === "string" ? obj["role"].toLowerCase() : "";
		let role = null;
		if (stepType === "USER_INPUT" || rawRole === "user") role = "user";
		else if (stepType === "PLANNER_RESPONSE" || stepType === "ASSISTANT_RESPONSE" || stepType === "ASSISTANT" || rawRole === "assistant" || rawRole === "model") role = "assistant";
		else continue;
		const rawText = extractTextFromContentField(obj["content"]) || extractTextFromContentField(obj["text"]) || extractTextFromContentField(obj["message"]);
		if (!rawText) continue;
		const cleanedText = role === "user" ? cleanAntigravityUserMessage(rawText) : cleanImportedMarkdownText(rawText);
		if (!cleanedText) continue;
		const scrubbed = clipText(scrubChatSecrets(cleanedText), MAX_MESSAGE_CHARS);
		if (!scrubbed) continue;
		const timestampMs = parseTimestampMs(obj["created_at"]) ?? parseTimestampMs(obj["timestamp"]) ?? parseTimestampMs(obj["createdAtMs"]);
		messages.push({
			role,
			text: scrubbed,
			...timestampMs !== void 0 ? { timestampMs } : {}
		});
	}
	return messages;
};
var readAntigravityArtifactsEffect = (brainDirReal) => gen(function* () {
	const fileSys = yield* FileSystem;
	const artifacts = [];
	const namesOpt = yield* fileSys.readDirectory(brainDirReal).pipe(option$1);
	if (isNone(namesOpt)) return artifacts;
	for (const name of namesOpt.value) {
		if (name.startsWith(".") || !name.endsWith(".md")) continue;
		const realFile = yield* resolveContainedPathEffect(brainDirReal, name);
		if (!realFile) continue;
		const statOpt = yield* fileSys.stat(realFile).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
		if (isNone(statOpt)) continue;
		const stat = statOpt.value;
		if (stat.type !== "File" || Number(stat.size) <= 0) continue;
		const buf = yield* readBoundedBufferEffect(realFile, 16384);
		if (!buf) continue;
		const rawText = buf.toString("utf8");
		const headingMatch = rawText.match(/^\s*#\s+(.+)$/m);
		const fallbackTitle = name.replace(/\.md$/i, "");
		const title = collapseLine(scrubChatSecrets(headingMatch?.[1] ?? fallbackTitle), MAX_TITLE_CHARS);
		const excerpt = collapseLine(scrubChatSecrets(rawText.split("\n").map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("#")).join(" ") || rawText), MAX_ARTIFACT_EXCERPT_CHARS);
		artifacts.push({
			filename: name,
			title: title || fallbackTitle,
			excerpt,
			updatedAtMs: Math.floor(infoMtimeMs(stat))
		});
		if (artifacts.length >= 16) break;
	}
	artifacts.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
	return artifacts;
});
var readAntigravityChatEffect = (baseDir, chatId, opts) => gen(function* () {
	const fileSys = yield* FileSystem;
	if (!isValidAntigravityChatId(chatId)) return null;
	const brainDirReal = yield* resolveContainedPathEffect(baseDir, chatId);
	if (!brainDirReal) return null;
	const dirStatOpt = yield* fileSys.stat(brainDirReal).pipe(option$1);
	if (isNone(dirStatOpt) || dirStatOpt.value.type !== "Directory") return null;
	let updatedAtMs = Math.floor(infoMtimeMs(dirStatOpt.value));
	let messages = [];
	const transcriptReal = (yield* resolveContainedPathEffect(brainDirReal, ".system_generated", "logs", "transcript_full.jsonl")) ?? (yield* resolveContainedPathEffect(brainDirReal, ".system_generated", "logs", "transcript.jsonl"));
	if (transcriptReal) {
		const tStatOpt = yield* fileSys.stat(transcriptReal).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
		if (isSome(tStatOpt)) {
			const tMtime = infoMtimeMs(tStatOpt.value);
			if (tMtime > updatedAtMs) updatedAtMs = Math.floor(tMtime);
			const buf = yield* readBoundedBufferEffect(transcriptReal, opts?.maxBytes ?? MAX_READ_BYTES);
			if (buf) messages = parseAntigravityTranscriptJsonl(buf.toString("utf8"));
		}
	}
	const artifacts = yield* readAntigravityArtifactsEffect(brainDirReal);
	for (const art of artifacts) if (art.updatedAtMs > updatedAtMs) updatedAtMs = art.updatedAtMs;
	for (const msg of messages) if (msg.timestampMs !== void 0 && msg.timestampMs > updatedAtMs) updatedAtMs = msg.timestampMs;
	if (messages.length === 0 && artifacts.length === 0) return null;
	const firstUser = messages.find((m) => m.role === "user");
	const lastMsg = messages[messages.length - 1];
	return {
		chatId,
		source: "antigravity",
		title: (firstUser ? collapseLine(firstUser.text, MAX_TITLE_CHARS) : "") || (artifacts[0]?.title ?? "") || `Antigravity ${chatId.slice(0, 8)}`,
		preview: (lastMsg ? collapseLine(lastMsg.text, MAX_PREVIEW_CHARS) : "") || (artifacts[0]?.excerpt ? collapseLine(artifacts[0].excerpt, MAX_PREVIEW_CHARS) : ""),
		updatedAtMs,
		artifacts,
		messages
	};
});
var isBinaryBuffer = (buf) => {
	const sampleLen = Math.min(buf.length, 512);
	for (let i = 0; i < sampleLen; i++) if (buf[i] === 0) return true;
	return false;
};
var extractAjrPromptMessagesFromRequest = (reqObj) => {
	const prompts = [];
	if (Array.isArray(reqObj["contents"])) for (const item of reqObj["contents"]) {
		if (!item || typeof item !== "object") continue;
		const rec = item;
		if (String(rec["role"] || "").toLowerCase() !== "user") continue;
		const text = extractTextFromContentField(rec["parts"]) || extractTextFromContentField(rec["content"]);
		if (text) prompts.push(text);
	}
	else if (Array.isArray(reqObj["messages"])) for (const item of reqObj["messages"]) {
		if (!item || typeof item !== "object") continue;
		const rec = item;
		if (String(rec["role"] || "").toLowerCase() !== "user") continue;
		const text = extractTextFromContentField(rec["content"]);
		if (text) prompts.push(text);
	}
	return prompts;
};
var extractAjrAssistantReply = (rawPayload) => {
	const trimmed = rawPayload.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("{")) {
		const decoded = decodeJsonRecordOption(trimmed);
		if (isSome(decoded)) {
			const rec = decoded.value;
			const reply = typeof rec["reply"] === "string" ? rec["reply"].trim() : "";
			const ask = typeof rec["ask"] === "string" ? rec["ask"].trim() : "";
			if (reply && ask && ask !== reply) return `${reply}\n\n${ask}`;
			if (reply) return reply;
			if (ask) return ask;
			if ("commands" in rec || "edits" in rec || "rationale" in rec || "view" in rec) return "";
		}
	}
	return trimmed;
};
var parseOpenAgentsAjrBuffer = (buf) => {
	if (buf.length === 0) return null;
	if (buf.length >= AJR1_MIN_RECORD_BYTES && buf[0] === 65 && buf[1] === 74 && buf[2] === 82 && buf[3] === 49) {
		let off = 0;
		const grouped = [];
		while (off + AJR1_MIN_RECORD_BYTES <= buf.length) {
			if (buf[off] !== 65 || buf[off + 1] !== 74 || buf[off + 2] !== 82 || buf[off + 3] !== 49) break;
			const turn = buf.readBigUInt64LE(off + 12);
			const kind = buf.readUInt8(off + 20);
			const payloadLen = buf.readUInt32LE(off + 21);
			const payloadStart = off + AJR1_HEADER_BYTES;
			const payloadEnd = payloadStart + payloadLen;
			const nextOff = payloadEnd + AJR1_TRAILER_BYTES;
			if (nextOff > buf.length) break;
			if (kind === 0 || kind === 1 || kind === 3) {
				const chunkStr = buf.subarray(payloadStart, payloadEnd).toString("utf8");
				const prev = grouped[grouped.length - 1];
				if (prev && prev.turn === turn && prev.kind === kind) prev.chunks.push(chunkStr);
				else grouped.push({
					turn,
					kind,
					chunks: [chunkStr]
				});
			}
			off = nextOff;
		}
		let sessionName = void 0;
		let cwd = void 0;
		const messages = [];
		const seenUserTexts = new Set();
		for (const g of grouped) {
			const payload = g.chunks.join("");
			if (g.kind === 0) {
				const hdrOpt = decodeJsonRecordOption(payload);
				if (isSome(hdrOpt)) {
					const hdr = hdrOpt.value;
					if (typeof hdr["session"] === "string" && hdr["session"].trim()) sessionName = collapseLine(scrubChatSecrets(hdr["session"]), 100);
					if (typeof hdr["cwd"] === "string" && hdr["cwd"].trim()) cwd = collapseLine(scrubChatSecrets(hdr["cwd"]), 200);
				}
			} else if (g.kind === 1) {
				if (payload.length > 524288) continue;
				const reqOpt = decodeJsonRecordOption(payload);
				if (isSome(reqOpt)) {
					const userPrompts = extractAjrPromptMessagesFromRequest(reqOpt.value);
					for (const prompt of userPrompts) {
						const scrubbed = clipText(scrubChatSecrets(prompt), MAX_MESSAGE_CHARS);
						if (!scrubbed) continue;
						const dedupeKey = scrubbed.slice(0, 300);
						if (seenUserTexts.has(dedupeKey)) continue;
						seenUserTexts.add(dedupeKey);
						messages.push({
							role: "user",
							text: scrubbed
						});
					}
				}
			} else if (g.kind === 3) {
				const reply = extractAjrAssistantReply(payload);
				if (!reply) continue;
				const scrubbed = clipText(scrubChatSecrets(reply), MAX_MESSAGE_CHARS);
				if (scrubbed) messages.push({
					role: "assistant",
					text: scrubbed
				});
			}
		}
		return {
			...sessionName ? { sessionName } : {},
			...cwd ? { cwd } : {},
			messages
		};
	}
	if (isBinaryBuffer(buf)) return null;
	const text = buf.toString("utf8");
	let sessionName = void 0;
	let cwd = void 0;
	let title = void 0;
	const messages = [];
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed[0] !== "{") continue;
		const decoded = decodeJsonRecordOption(trimmed);
		if (isNone(decoded)) continue;
		const obj = decoded.value;
		if (typeof obj["session"] === "string" && obj["session"].trim() && !sessionName) sessionName = collapseLine(scrubChatSecrets(obj["session"]), 100);
		if (typeof obj["cwd"] === "string" && obj["cwd"].trim() && !cwd) cwd = collapseLine(scrubChatSecrets(obj["cwd"]), 200);
		if (typeof obj["title"] === "string" && obj["title"].trim() && !title) title = collapseLine(scrubChatSecrets(obj["title"]), MAX_TITLE_CHARS);
		const kind = String(obj["kind"] ?? obj["type"] ?? "").toLowerCase();
		const rawRole = String(obj["role"] ?? "").toLowerCase();
		let role = null;
		if (rawRole === "user" || kind === "user" || kind === "user_message" || kind === "user_input" || kind === "prompt") role = "user";
		else if (rawRole === "assistant" || rawRole === "model" || kind === "assistant" || kind === "assistant_message" || kind === "planner_response" || kind === "completed" || kind === "reply") role = "assistant";
		else continue;
		const rawText = extractTextFromContentField(obj["text"]) || extractTextFromContentField(obj["content"]) || extractTextFromContentField(obj["reply"]) || extractTextFromContentField(obj["prompt"]) || extractTextFromContentField(obj["message"]);
		if (!rawText) continue;
		const scrubbed = clipText(scrubChatSecrets(rawText), MAX_MESSAGE_CHARS);
		if (!scrubbed) continue;
		const timestampMs = parseTimestampMs(obj["timestampMs"]) ?? parseTimestampMs(obj["createdAtMs"]) ?? parseTimestampMs(obj["createdMs"]) ?? parseTimestampMs(obj["created_at"]) ?? parseTimestampMs(obj["timestamp"]);
		messages.push({
			role,
			text: scrubbed,
			...timestampMs !== void 0 ? { timestampMs } : {}
		});
	}
	return {
		...sessionName ? { sessionName } : {},
		...cwd ? { cwd } : {},
		...title ? { title } : {},
		messages
	};
};
var readOpenAgentsChatEffect = (baseDir, chatIdRaw, opts) => gen(function* () {
	const fileSys = yield* FileSystem;
	const filename = normalizeOpenAgentsSessionFilename(chatIdRaw);
	if (!filename) return null;
	const fileReal = yield* resolveContainedPathEffect(baseDir, filename);
	if (!fileReal) return null;
	const statOpt = yield* fileSys.stat(fileReal).pipe(option$1);
	if (isNone(statOpt) || statOpt.value.type !== "File" || Number(statOpt.value.size) <= 0) return null;
	const buf = yield* readBoundedBufferEffect(fileReal, opts?.maxBytes ?? MAX_READ_BYTES);
	if (!buf) return null;
	const parsed = parseOpenAgentsAjrBuffer(buf);
	if (!parsed || parsed.messages.length === 0) return null;
	let updatedAtMs = Math.floor(infoMtimeMs(statOpt.value));
	for (const m of parsed.messages) if (m.timestampMs !== void 0 && m.timestampMs > updatedAtMs) updatedAtMs = m.timestampMs;
	const stem = filename.replace(/\.ajr$/, "");
	const firstUser = parsed.messages.find((m) => m.role === "user");
	const lastMsg = parsed.messages[parsed.messages.length - 1];
	return {
		chatId: stem,
		source: "openagents",
		title: parsed.title || (firstUser ? collapseLine(firstUser.text, MAX_TITLE_CHARS) : "") || parsed.sessionName || stem,
		preview: lastMsg ? collapseLine(lastMsg.text, MAX_PREVIEW_CHARS) : "",
		updatedAtMs,
		...parsed.sessionName ? { sessionName: parsed.sessionName } : {},
		...parsed.cwd ? { cwd: parsed.cwd } : {},
		artifacts: [],
		messages: parsed.messages
	};
});
var toSummary = (chat) => ({
	chatId: chat.chatId,
	source: chat.source,
	title: chat.title,
	preview: chat.preview,
	updatedAtMs: chat.updatedAtMs,
	messageCount: chat.messages.length,
	...chat.artifacts.length > 0 ? { artifactCount: chat.artifacts.length } : {},
	...chat.sessionName ? { sessionName: chat.sessionName } : {},
	...chat.cwd ? { cwd: chat.cwd } : {}
});
var listAntigravityCandidatesEffect = (baseDir, maxScan) => gen(function* () {
	const fileSys = yield* FileSystem;
	const pathSvc = yield* Path;
	const namesOpt = yield* fileSys.readDirectory(baseDir).pipe(option$1);
	if (isNone(namesOpt)) return [];
	const candidates = [];
	for (const name of namesOpt.value) {
		if (!isValidAntigravityChatId(name)) continue;
		const dirPath = pathSvc.join(baseDir, name);
		const stOpt = yield* fileSys.stat(dirPath).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
		if (isNone(stOpt) || stOpt.value.type !== "Directory") continue;
		let mtimeMs = infoMtimeMs(stOpt.value);
		const transcriptPath = pathSvc.join(dirPath, ".system_generated", "logs", "transcript.jsonl");
		const tStatOpt = yield* fileSys.stat(transcriptPath).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
		if (isSome(tStatOpt)) {
			const tMtime = infoMtimeMs(tStatOpt.value);
			if (tMtime > mtimeMs) mtimeMs = tMtime;
		}
		candidates.push({
			id: name,
			mtimeMs
		});
	}
	candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return candidates.slice(0, maxScan);
});
var listOpenAgentsCandidatesEffect = (baseDir, maxScan) => gen(function* () {
	const fileSys = yield* FileSystem;
	const pathSvc = yield* Path;
	const namesOpt = yield* fileSys.readDirectory(baseDir).pipe(option$1);
	if (isNone(namesOpt)) return [];
	const candidates = [];
	for (const name of namesOpt.value) {
		if (!name.endsWith(".ajr") || !normalizeOpenAgentsSessionFilename(name)) continue;
		const stOpt = yield* fileSys.stat(pathSvc.join(baseDir, name)).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
		if (isNone(stOpt) || stOpt.value.type !== "File" || Number(stOpt.value.size) <= 0) continue;
		candidates.push({
			filename: name,
			mtimeMs: infoMtimeMs(stOpt.value)
		});
	}
	candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return candidates.slice(0, maxScan);
});
var buildMatchSnippet = (text, lowerQuery) => {
	const idx = text.toLowerCase().indexOf(lowerQuery);
	if (idx === -1) return collapseLine(text, MAX_PREVIEW_CHARS);
	const start = Math.max(0, idx - 80);
	const end = Math.min(text.length, idx + lowerQuery.length + 140);
	const slice = text.slice(start, end).replace(/\s+/g, " ").trim();
	return `${start > 0 ? "…" : ""}${slice}${end < text.length ? "…" : ""}`;
};
var searchChatForQuery = (chat, lowerQuery) => {
	let matchCount = 0;
	let firstSnippet = "";
	const checkField = (value) => {
		if (!value) return;
		const lower = value.toLowerCase();
		let pos = 0;
		while (pos < lower.length) {
			const idx = lower.indexOf(lowerQuery, pos);
			if (idx === -1) break;
			matchCount += 1;
			if (!firstSnippet) firstSnippet = buildMatchSnippet(value, lowerQuery);
			pos = idx + lowerQuery.length;
		}
	};
	checkField(chat.title);
	if (chat.sessionName) checkField(chat.sessionName);
	for (const art of chat.artifacts) {
		checkField(art.title);
		checkField(art.excerpt);
	}
	for (const msg of chat.messages) checkField(msg.text);
	if (matchCount === 0) return null;
	return {
		matchCount,
		matchSnippet: firstSnippet || chat.preview
	};
};
var clampLimit = (raw) => {
	const n = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(n) || n <= 0) return 15;
	return Math.max(1, Math.min(30, Math.floor(n)));
};
var clampTail = (raw) => {
	const n = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(n) || n <= 0) return 24;
	return Math.max(1, Math.min(100, Math.floor(n)));
};
var clampMaxChars = (raw) => {
	const n = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(n) || n <= 0) return DESKTOP_CHATS_DEFAULT_MAX_CHARS;
	return Math.max(256, Math.min(DESKTOP_CHATS_MAX_CHARS, Math.floor(n)));
};
var normalizeSource = (raw) => {
	if (raw === "antigravity" || raw === "openagents" || raw === "claude" || raw === "all") return raw;
	return "all";
};
var resolveBaseDirs = (opts) => {
	const home = os.homedir();
	const maxScanFiles = typeof opts?.maxScanFiles === "number" && Number.isFinite(opts.maxScanFiles) && opts.maxScanFiles > 0 ? Math.min(500, Math.floor(opts.maxScanFiles)) : 150;
	const hasExplicitOtherDir = opts?.antigravityDir !== void 0 || opts?.openagentsDir !== void 0;
	return {
		antigravityDir: opts?.antigravityDir ?? nodePath.join(home, ".gemini", "antigravity", "brain"),
		openagentsDir: opts?.openagentsDir ?? nodePath.join(home, ".openagents", "coder", "sessions"),
		claudeDir: opts?.claudeDir ?? (hasExplicitOtherDir ? "" : nodePath.join(home, ".claude", "projects")),
		maxScanFiles
	};
};
var CLAUDE_ID_RE = /^[a-zA-Z0-9._-]{3,160}$/;
var extractClaudeContentText = (content) => {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const item of content) if (typeof item === "string" && item.trim().length > 0) parts.push(item.trim());
	else if (item && typeof item === "object" && item["type"] === "text" && typeof item["text"] === "string") {
		const t = String(item["text"]).trim();
		if (t.length > 0) parts.push(t);
	}
	return parts.join("\n").trim();
};
var listClaudeCandidatesEffect = (claudeDir, maxFiles) => gen(function* () {
	const fileSys = yield* FileSystem;
	const pathSvc = yield* Path;
	if (!claudeDir || !(yield* fileSys.exists(claudeDir).pipe(orElseSucceed(() => false)))) return [];
	const rootRealOpt = yield* fileSys.realPath(claudeDir).pipe(option$1);
	if (isNone(rootRealOpt)) return [];
	const rootReal = rootRealOpt.value;
	const found = [];
	const scanDir = (dir, depth) => gen(function* () {
		if (depth > 2 || found.length >= maxFiles * 3) return;
		const namesOpt = yield* fileSys.readDirectory(dir).pipe(option$1);
		if (isNone(namesOpt)) return;
		for (const name of namesOpt.value) {
			if (name.startsWith(".")) continue;
			const full = pathSvc.join(dir, name);
			const realOpt = yield* fileSys.realPath(full).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
			if (isNone(realOpt)) continue;
			const real = realOpt.value;
			if (real !== rootReal && !real.startsWith(`${rootReal}${pathSvc.sep}`)) continue;
			const stOpt = yield* fileSys.stat(real).pipe(tapError((err) => sync(() => recordNonFatalError("desktop-chat-history", err))), option$1);
			if (isNone(stOpt)) continue;
			if (stOpt.value.type === "Directory") yield* scanDir(real, depth + 1);
			else if (stOpt.value.type === "File" && name.endsWith(".jsonl")) {
				const base = name.slice(0, -6);
				if (!CLAUDE_ID_RE.test(base)) continue;
				found.push({
					chatId: base,
					fullPath: real,
					mtimeMs: infoMtimeMs(stOpt.value)
				});
			}
		}
	});
	yield* scanDir(rootReal, 0);
	found.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return found.slice(0, maxFiles);
});
var readClaudeChatEffect = (claudeDir, fullPath, chatId, opts) => gen(function* () {
	const fileSys = yield* FileSystem;
	const pathSvc = yield* Path;
	const rootRealOpt = yield* fileSys.realPath(claudeDir).pipe(option$1);
	const fileRealOpt = yield* fileSys.realPath(fullPath).pipe(option$1);
	if (isNone(rootRealOpt) || isNone(fileRealOpt)) return null;
	const rootReal = rootRealOpt.value;
	const fileReal = fileRealOpt.value;
	if (!fileReal.startsWith(`${rootReal}${pathSvc.sep}`)) return null;
	const stOpt = yield* fileSys.stat(fileReal).pipe(option$1);
	if (isNone(stOpt)) return null;
	const maxBytes = opts?.maxBytes ?? MAX_READ_BYTES;
	const rawOpt = yield* fileSys.readFileString(fileReal).pipe(option$1);
	if (isNone(rawOpt)) return null;
	const raw = Number(stOpt.value.size) > maxBytes ? rawOpt.value.slice(-maxBytes) : rawOpt.value;
	const messages = [];
	let cwd;
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("{")) continue;
		const decoded = decodeJsonRecordOption(trimmed);
		if (isNone(decoded)) continue;
		const obj = decoded.value;
		if (!cwd && typeof obj["cwd"] === "string" && obj["cwd"].trim().length > 0) cwd = obj["cwd"].trim();
		const rawType = obj["type"];
		const msgObj = obj["message"] && typeof obj["message"] === "object" ? obj["message"] : null;
		const role = rawType === "user" || msgObj?.["role"] === "user" ? "user" : rawType === "assistant" || msgObj?.["role"] === "assistant" ? "assistant" : null;
		if (!role) continue;
		const extracted = extractClaudeContentText(msgObj?.["content"] ?? obj["content"]);
		if (extracted.length === 0) continue;
		const tsRaw = obj["timestamp"];
		const tsMs = typeof tsRaw === "string" ? Date.parse(tsRaw) : typeof tsRaw === "number" ? tsRaw : void 0;
		messages.push({
			role,
			text: scrubChatSecrets(extracted).slice(0, MAX_MESSAGE_CHARS),
			...tsMs !== void 0 && Number.isFinite(tsMs) ? { timestampMs: tsMs } : {}
		});
	}
	if (messages.length === 0) return null;
	return {
		chatId,
		source: "claude",
		title: (messages.find((m) => m.role === "user") ?? messages[0]).text.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) || chatId,
		preview: messages[messages.length - 1].text.replace(/\s+/g, " ").trim().slice(0, MAX_PREVIEW_CHARS),
		updatedAtMs: Math.round(infoMtimeMs(stOpt.value)),
		messages,
		artifacts: [],
		...cwd ? { cwd } : {}
	};
});
var handleDesktopChatsRequestEffect = (req, opts) => gen(function* () {
	const { antigravityDir, claudeDir, openagentsDir, maxScanFiles } = resolveBaseDirs(opts);
	if (!req || typeof req !== "object") return {
		ok: false,
		code: "invalid_request",
		error: "Desktop chats request must be an object."
	};
	if (req.action === "list") {
		const source = normalizeSource(req.source);
		const limit = clampLimit(req.limit);
		const summaries = [];
		if (source === "all" || source === "antigravity") {
			let added = 0;
			for (const c of yield* listAntigravityCandidatesEffect(antigravityDir, Math.max(limit * 3, 40))) {
				const chat = yield* readAntigravityChatEffect(antigravityDir, c.id, { maxBytes: MAX_SCAN_FILE_BYTES });
				if (!chat) continue;
				summaries.push(toSummary(chat));
				if (++added >= limit) break;
			}
		}
		if (source === "all" || source === "openagents") {
			let added = 0;
			for (const c of yield* listOpenAgentsCandidatesEffect(openagentsDir, Math.max(limit * 3, 40))) {
				const chat = yield* readOpenAgentsChatEffect(openagentsDir, c.filename, { maxBytes: MAX_SCAN_FILE_BYTES });
				if (!chat) continue;
				summaries.push(toSummary(chat));
				if (++added >= limit) break;
			}
		}
		if (source === "all" || source === "claude") {
			let added = 0;
			for (const c of yield* listClaudeCandidatesEffect(claudeDir, Math.max(limit * 3, 40))) {
				const chat = yield* readClaudeChatEffect(claudeDir, c.fullPath, c.chatId, { maxBytes: MAX_SCAN_FILE_BYTES });
				if (!chat) continue;
				summaries.push(toSummary(chat));
				if (++added >= limit) break;
			}
		}
		summaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
		return {
			ok: true,
			action: "list",
			source,
			chats: summaries.slice(0, limit)
		};
	}
	if (req.action === "search") {
		const query = typeof req.query === "string" ? req.query.trim().slice(0, 200) : "";
		if (!query) return {
			ok: false,
			code: "invalid_request",
			error: "Search query must be non-empty."
		};
		const lowerQuery = query.toLowerCase();
		const source = normalizeSource(req.source);
		const limit = clampLimit(req.limit);
		const hits = [];
		const collectHit = (chat) => {
			if (!chat) return;
			const found = searchChatForQuery(chat, lowerQuery);
			if (found) hits.push({
				...toSummary(chat),
				matchSnippet: found.matchSnippet,
				matchCount: found.matchCount
			});
		};
		if (source === "all" || source === "antigravity") for (const c of yield* listAntigravityCandidatesEffect(antigravityDir, maxScanFiles)) collectHit(yield* readAntigravityChatEffect(antigravityDir, c.id, { maxBytes: MAX_SCAN_FILE_BYTES }));
		if (source === "all" || source === "openagents") for (const c of yield* listOpenAgentsCandidatesEffect(openagentsDir, maxScanFiles)) collectHit(yield* readOpenAgentsChatEffect(openagentsDir, c.filename, { maxBytes: MAX_SCAN_FILE_BYTES }));
		if (source === "all" || source === "claude") for (const c of yield* listClaudeCandidatesEffect(claudeDir, maxScanFiles)) collectHit(yield* readClaudeChatEffect(claudeDir, c.fullPath, c.chatId, { maxBytes: MAX_SCAN_FILE_BYTES }));
		hits.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
		return {
			ok: true,
			action: "search",
			source,
			query,
			hits: hits.slice(0, limit)
		};
	}
	if (req.action === "read") {
		const rawChatId = typeof req.chatId === "string" ? req.chatId.trim() : "";
		const requestedSource = req.source === "antigravity" || req.source === "openagents" || req.source === "claude" ? req.source : void 0;
		const validAg = isValidAntigravityChatId(rawChatId);
		const validOa = isValidOpenAgentsChatId(rawChatId);
		const validClaude = CLAUDE_ID_RE.test(rawChatId);
		if (requestedSource === "antigravity" && !validAg || requestedSource === "openagents" && !validOa || requestedSource === "claude" && !validClaude || !requestedSource && !validAg && !validOa && !validClaude) return {
			ok: false,
			code: "invalid_chat_id",
			error: `Invalid chat ID "${rawChatId}": illegal characters or path traversal rejected.`
		};
		const findAndReadClaude = () => gen(function* () {
			if (!validClaude) return null;
			const match = (yield* listClaudeCandidatesEffect(claudeDir, maxScanFiles)).find((c) => c.chatId === rawChatId);
			return match ? yield* readClaudeChatEffect(claudeDir, match.fullPath, match.chatId) : null;
		});
		let chat = null;
		if (requestedSource === "antigravity") chat = yield* readAntigravityChatEffect(antigravityDir, rawChatId);
		else if (requestedSource === "openagents") chat = yield* readOpenAgentsChatEffect(openagentsDir, rawChatId);
		else if (requestedSource === "claude") chat = yield* findAndReadClaude();
		else {
			if (validAg) chat = yield* readAntigravityChatEffect(antigravityDir, rawChatId);
			if (!chat && validOa) chat = yield* readOpenAgentsChatEffect(openagentsDir, rawChatId);
			if (!chat && validClaude) chat = yield* findAndReadClaude();
		}
		if (!chat) return {
			ok: false,
			code: "not_found",
			error: `Local chat "${rawChatId}" was not found.`
		};
		const tail = clampTail(req.tail);
		const maxChars = clampMaxChars(req.maxChars);
		const totalMessages = chat.messages.length;
		const tailSlice = totalMessages > tail ? chat.messages.slice(totalMessages - tail) : [...chat.messages];
		let truncated = totalMessages > tail;
		const keptReversed = [];
		let usedChars = 0;
		for (let i = tailSlice.length - 1; i >= 0; i--) {
			const msg = tailSlice[i];
			const cost = msg.text.length + 24;
			if (usedChars + cost <= maxChars) {
				keptReversed.push(msg);
				usedChars += cost;
			} else {
				const remaining = maxChars - usedChars - 24;
				if (keptReversed.length === 0 && remaining >= 64) {
					keptReversed.push({
						...msg,
						text: clipText(msg.text, remaining)
					});
					usedChars = maxChars;
				}
				truncated = true;
				break;
			}
		}
		const messages = keptReversed.reverse();
		return {
			ok: true,
			action: "read",
			chat: {
				chatId: chat.chatId,
				source: chat.source,
				title: chat.title,
				updatedAtMs: chat.updatedAtMs,
				totalMessages,
				returnedMessages: messages.length,
				truncated,
				...chat.sessionName ? { sessionName: chat.sessionName } : {},
				...chat.cwd ? { cwd: chat.cwd } : {},
				artifacts: chat.artifacts,
				messages
			}
		};
	}
	return {
		ok: false,
		code: "invalid_request",
		error: "Unsupported desktop chats request action."
	};
});
var handleDesktopChatsRequest$1 = (req, opts) => runSyncWithPersistence(handleDesktopChatsRequestEffect(req, opts));
// src/standalone/desktop-host-bridge/cli-and-chats.ts
var DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ ";
var DESKTOP_CONSULT_READ_COMMAND_PREFIX = "__oa_consult_read__ ";
var DESKTOP_CONSULT_READ_CAPABILITY = "consult_read";
var DESKTOP_CHATS_REFUSAL_CODE = "chats_read_disabled";
var DESKTOP_CHATS_DISABLED_ERROR = "Desktop chat history reading is disabled on this host. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in.";
var handleDesktopChatsRequest = (req, opts = {}) => {
	if (!req || typeof req !== "object" || Array.isArray(req)) return {
		ok: false,
		code: "invalid_request",
		error: "Desktop chats request must be a JSON object."
	};
	return handleDesktopChatsRequest$1(req, opts);
};
var LOCAL_DISCOVERY_DEFAULT_MODELS = {
	anthropic: [
		{
			id: "claude-opus-5-5",
			label: "Claude Opus 5.5",
			supportsEffort: true,
			supportsPlan: true,
			supportsVision: true,
			contextWindow: 2e5
		},
		{
			id: "claude-sonnet-5-5",
			label: "Claude Sonnet 5.5",
			supportsEffort: true,
			supportsPlan: true,
			supportsVision: true,
			contextWindow: 2e5
		},
		{
			id: "claude-haiku-5-5",
			label: "Claude Haiku 5.5",
			supportsEffort: false,
			supportsPlan: true,
			supportsVision: true,
			contextWindow: 2e5
		}
	],
	openai: [
		{
			id: "gpt-6.1-sol",
			label: "GPT-6.1 Sol",
			supportsEffort: true,
			supportsPlan: true,
			supportsVision: true,
			contextWindow: 272e3
		},
		{
			id: "gpt-6-astra",
			label: "GPT-6 Astra",
			supportsEffort: true,
			supportsPlan: true,
			supportsVision: true,
			contextWindow: 272e3
		},
		{
			id: "gpt-6-luna",
			label: "GPT-6 Luna",
			supportsEffort: true,
			supportsPlan: true,
			supportsVision: true,
			contextWindow: 272e3
		}
	],
	google: [{
		id: "gemini-4-neon",
		label: "Gemini 4 Neon",
		supportsEffort: true,
		supportsPlan: true,
		supportsVision: true,
		contextWindow: 1e6
	}, {
		id: "gemini-4-carbon",
		label: "Gemini 4 Carbon",
		supportsEffort: true,
		supportsPlan: true,
		supportsVision: true,
		contextWindow: 1e6
	}]
};
var CODEX_PLAN_LABELS = {
	free: "Free",
	go: "Go",
	plus: "Plus",
	pro: "Pro",
	prolite: "Pro Lite",
	promax: "Pro Max",
	team: "Team",
	business: "Business",
	enterprise: "Enterprise",
	edu: "Edu"
};
var sanitizeDiscoverySlug = (raw, fallback = "default") => {
	const clean = String(raw ?? "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
	return clean.length > 0 ? clean : fallback;
};
var MAX_DISCOVERY_JSON_BYTES = 2097152;
var SAFE_DISCOVERY_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,96}$/;
var SECRET_DISCOVERY_MODEL_ID_RE = /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-|live-|test-|svcacct-|or-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{6,}|oa_sess_[A-Za-z0-9_-]{6,}|nsec1[A-Za-z0-9]{6,}|eyJ[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_|xox[baprs]-|\bbearer\b)/i;
var sanitizeDiscoveryText = (raw, maxLen = 120) => scrubChatSecrets(String(raw ?? "").replace(/[\r\n\0]+/g, " ").trim()).slice(0, maxLen);
var sanitizeDiscoveredModel = (m) => {
	if (!isObj(m)) return null;
	const slugVal = m["slug"];
	const idVal = m["id"];
	const rawId = typeof slugVal === "string" ? slugVal.replace(/[\r\n\0]+/g, " ").trim() : typeof idVal === "string" ? idVal.replace(/[\r\n\0]+/g, " ").trim() : "";
	if (!rawId) return null;
	const scrubbedId = sanitizeDiscoveryText(rawId, 96);
	if (!scrubbedId || scrubbedId !== rawId || !SAFE_DISCOVERY_MODEL_ID_RE.test(scrubbedId) || SECRET_DISCOVERY_MODEL_ID_RE.test(scrubbedId)) return null;
	const dispVal = m["display_name"];
	const labelVal = m["label"];
	const scrubbedLabel = sanitizeDiscoveryText(typeof dispVal === "string" && dispVal.trim() ? dispVal.trim() : typeof labelVal === "string" && labelVal.trim() ? labelVal.trim() : scrubbedId, 96);
	const cleanLabel = scrubbedLabel.length > 0 && !scrubbedLabel.includes("[REDACTED") && !SECRET_DISCOVERY_MODEL_ID_RE.test(scrubbedLabel) ? scrubbedLabel : scrubbedId;
	const cwSnake = m["context_window"];
	const cwCamel = m["contextWindow"];
	const contextWindow = typeof cwSnake === "number" && Number.isFinite(cwSnake) && cwSnake > 0 ? Math.floor(cwSnake) : typeof cwCamel === "number" && Number.isFinite(cwCamel) && cwCamel > 0 ? Math.floor(cwCamel) : 272e3;
	return {
		id: scrubbedId,
		label: cleanLabel,
		supportsEffort: typeof m["supportsEffort"] === "boolean" ? m["supportsEffort"] : true,
		supportsPlan: typeof m["supportsPlan"] === "boolean" ? m["supportsPlan"] : true,
		supportsVision: typeof m["supportsVision"] === "boolean" ? m["supportsVision"] : true,
		contextWindow
	};
};
var sanitizeDiscoveredModels = (list, fallback = [], maxCount = 16) => {
	if (!Array.isArray(list)) return [...fallback];
	const out = [];
	const seen = new Set();
	for (const item of list) {
		const clean = sanitizeDiscoveredModel(item);
		if (!clean || seen.has(clean.id)) continue;
		seen.add(clean.id);
		out.push(clean);
		if (out.length >= maxCount) break;
	}
	return out.length > 0 ? out : [...fallback];
};
var safeReadJsonFile = (filePath, existsFn, readFileFn, statFn) => {
	try {
		if (!existsFn(filePath)) return null;
		if (typeof statFn === "function") {
			const st = statFn(filePath);
			if (st && typeof st.isFile === "function" && !st.isFile()) return null;
			if (st && typeof st.size === "number" && st.size > MAX_DISCOVERY_JSON_BYTES) return null;
		}
		const raw = readFileFn(filePath, "utf8");
		if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_DISCOVERY_JSON_BYTES) return null;
		const parsed = JSON.parse(raw);
		return isObj(parsed) ? parsed : null;
	} catch {
		return null;
	}
};
var extractSafeJwtProfileSummary = (rawJwt) => {
	if (typeof rawJwt !== "string") return null;
	const parts = rawJwt.split(".");
	if (parts.length !== 3 || !parts[1]) return null;
	try {
		const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
		if (!isObj(payload)) return null;
		const email = typeof payload["email"] === "string" ? payload["email"].trim() : "";
		const authClaim = isObj(payload["https://api.openai.com/auth"]) ? payload["https://api.openai.com/auth"] : null;
		const rawPlan = authClaim && typeof authClaim["chatgpt_plan_type"] === "string" ? authClaim["chatgpt_plan_type"].trim().toLowerCase() : typeof payload["chatgpt_plan_type"] === "string" ? payload["chatgpt_plan_type"].trim().toLowerCase() : "";
		const planLabel = rawPlan ? CODEX_PLAN_LABELS[rawPlan] ?? rawPlan : "";
		if (!email && !planLabel) return null;
		return email && planLabel ? `${email} (${planLabel})` : email || `ChatGPT ${planLabel}`;
	} catch {
		return null;
	}
};
var splitDirList = (raw) => String(raw ?? "").split(/[,\n]/).flatMap((part) => part.split(nodePath.delimiter)).map((s) => s.trim()).filter((s) => s.length > 0);
var probeLocalProviderClis = (probeOpts = {}) => {
	const env = probeOpts.env ?? process.env;
	const homeDir = probeOpts.homeDir !== void 0 ? String(probeOpts.homeDir) : os.homedir();
	const hasHomeDir = homeDir.trim().length > 0;
	const pathEnv = probeOpts.pathEnv !== void 0 ? probeOpts.pathEnv : env["PATH"] || "";
	const existsFn = probeOpts.existsSync ?? ((p) => fs.existsSync(p));
	const readFileFn = probeOpts.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
	const statFn = probeOpts.statSync ?? ((p) => fs.statSync(p));
	const accessFn = probeOpts.accessSync ?? ((p, mode) => fs.accessSync(p, mode));
	const hostSlug = sanitizeDiscoverySlug(probeOpts.hostId || "workstation", "workstation").slice(0, 28);
	const hostLabel = probeOpts.hostLabel ? sanitizeDiscoveryText(probeOpts.hostLabel, 48) : "";
	const isExecutableFile = (candidatePath) => {
		try {
			if (!existsFn(candidatePath)) return false;
			const st = statFn(candidatePath);
			if (st && typeof st.isFile === "function" && !st.isFile()) return false;
			if (typeof accessFn === "function") accessFn(candidatePath, fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	};
	const findBinary = (name, extraCandidates = []) => {
		const dirs = String(pathEnv || "").split(nodePath.delimiter).filter(Boolean);
		for (const dir of dirs) if (isExecutableFile(nodePath.join(dir, name))) return true;
		for (const candidate of extraCandidates) if (isExecutableFile(candidate)) return true;
		return false;
	};
	const installedTools = [];
	const capabilityTags = [];
	const accounts = [];
	const seenAccountIds = new Set();
	const pushAccount = (entry) => {
		if (!entry.providerAccountId || seenAccountIds.has(entry.providerAccountId)) return;
		seenAccountIds.add(entry.providerAccountId);
		const fallbackModels = LOCAL_DISCOVERY_DEFAULT_MODELS[entry.provider] ?? [];
		accounts.push({
			providerAccountId: entry.providerAccountId,
			provider: entry.provider,
			label: sanitizeDiscoveryText(entry.label, 96),
			authKind: "local_cli_discovered",
			executionScope: "local_only",
			identitySummary: sanitizeDiscoveryText(entry.identitySummary, 160),
			availableModels: sanitizeDiscoveredModels(entry.availableModels, fallbackModels, 16),
			status: "connected",
			...entry.statusDetail ? { statusDetail: sanitizeDiscoveryText(entry.statusDetail, 200) } : {},
			cliName: entry.cliName,
			...entry.profileHint ? { profileHint: sanitizeDiscoveryText(entry.profileHint, 64) } : {}
		});
	};
	const claudeInstalled = findBinary("claude", [
		...hasHomeDir ? [nodePath.join(homeDir, ".local", "bin", "claude")] : [],
		"/opt/homebrew/bin/claude",
		"/usr/local/bin/claude"
	]);
	if (claudeInstalled) installedTools.push("claude");
	const claudeProfiles = [];
	const explicitClaudeDir = typeof env["CLAUDE_CONFIG_DIR"] === "string" ? env["CLAUDE_CONFIG_DIR"].trim() : "";
	if (explicitClaudeDir.length > 0) {
		const resolved = nodePath.resolve(explicitClaudeDir);
		claudeProfiles.push({
			profileName: nodePath.basename(resolved) || "custom",
			configDir: resolved,
			accountJsonPath: nodePath.join(resolved, ".claude.json"),
			isDefault: false
		});
	} else if (hasHomeDir) claudeProfiles.push({
		profileName: "default",
		configDir: nodePath.join(homeDir, ".claude"),
		accountJsonPath: nodePath.join(homeDir, ".claude.json"),
		isDefault: true
	});
	for (const extraDir of splitDirList(env["OA_CLAUDE_CONFIG_DIRS"])) {
		const resolved = nodePath.resolve(extraDir);
		if (!claudeProfiles.some((p) => p.configDir === resolved)) claudeProfiles.push({
			profileName: nodePath.basename(resolved) || "profile",
			configDir: resolved,
			accountJsonPath: nodePath.join(resolved, ".claude.json"),
			isDefault: false
		});
	}
	let claudeConnectedCount = 0;
	for (const prof of claudeProfiles) {
		const claudeJson = safeReadJsonFile(prof.accountJsonPath, existsFn, readFileFn, statFn);
		const oauthAcc = claudeJson && isObj(claudeJson["oauthAccount"]) ? claudeJson["oauthAccount"] : null;
		const credsPath = nodePath.join(prof.configDir, ".credentials.json");
		const hasCredsFile = Boolean(existsFn(credsPath));
		if (!Boolean(oauthAcc || hasCredsFile)) continue;
		claudeConnectedCount += 1;
		const email = oauthAcc && typeof oauthAcc["emailAddress"] === "string" ? oauthAcc["emailAddress"].trim() : "";
		const displayName = oauthAcc && typeof oauthAcc["displayName"] === "string" ? oauthAcc["displayName"].trim() : "";
		const orgName = oauthAcc && typeof oauthAcc["organizationName"] === "string" ? oauthAcc["organizationName"].trim() : "";
		const billingType = oauthAcc && typeof oauthAcc["billingType"] === "string" ? oauthAcc["billingType"].trim() : "";
		const idParts = [
			email || displayName || "Claude CLI login",
			orgName,
			billingType
		].filter(Boolean);
		const profileSlug = sanitizeDiscoverySlug(prof.profileName, "default");
		const profileTag = prof.isDefault ? "" : ` (${prof.profileName})`;
		pushAccount({
			providerAccountId: `local_${hostSlug}_claude_${profileSlug}`,
			provider: "anthropic",
			label: `Claude CLI${profileTag}${hostLabel ? ` · ${hostLabel}` : ""}`,
			identitySummary: idParts.join(" · "),
			availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.anthropic],
			statusDetail: "Local workstation Claude CLI session (local_only)",
			cliName: "claude",
			profileHint: prof.profileName
		});
	}
	if (claudeInstalled || claudeConnectedCount > 0) capabilityTags.push(`cli_auth:v1:claude:anthropic:${claudeConnectedCount > 0 ? "connected" : "installed"}`);
	const codexInstalled = findBinary("codex", [
		...hasHomeDir ? [nodePath.join(homeDir, ".local", "bin", "codex")] : [],
		"/opt/homebrew/bin/codex",
		"/usr/local/bin/codex"
	]);
	if (codexInstalled) installedTools.push("codex");
	const codexHomes = [];
	const explicitCodexHome = typeof env["CODEX_HOME"] === "string" ? env["CODEX_HOME"].trim() : "";
	if (explicitCodexHome.length > 0) {
		const primaryCodexHome = nodePath.resolve(explicitCodexHome);
		codexHomes.push({
			profileName: nodePath.basename(primaryCodexHome) || "custom",
			homePath: primaryCodexHome,
			isDefault: false
		});
	} else if (hasHomeDir) codexHomes.push({
		profileName: "default",
		homePath: nodePath.join(homeDir, ".codex"),
		isDefault: true
	});
	for (const extraHome of splitDirList(env["OA_CODEX_HOMES"])) {
		const resolved = nodePath.resolve(extraHome);
		if (!codexHomes.some((h) => h.homePath === resolved)) codexHomes.push({
			profileName: nodePath.basename(resolved) || "profile",
			homePath: resolved,
			isDefault: false
		});
	}
	let codexConnectedCount = 0;
	for (const home of codexHomes) {
		const authJson = safeReadJsonFile(nodePath.join(home.homePath, "auth.json"), existsFn, readFileFn, statFn);
		if (!authJson) continue;
		const tokens = isObj(authJson["tokens"]) ? authJson["tokens"] : null;
		const hasOAuthTokens = Boolean(tokens && typeof tokens["access_token"] === "string" && tokens["access_token"].trim().length > 0 || tokens && typeof tokens["refresh_token"] === "string" && tokens["refresh_token"].trim().length > 0 || tokens && typeof tokens["id_token"] === "string" && tokens["id_token"].trim().length > 0);
		const hasApiKey = Boolean(typeof authJson["OPENAI_API_KEY"] === "string" && authJson["OPENAI_API_KEY"].trim().length > 0);
		if (!hasOAuthTokens && !hasApiKey) continue;
		codexConnectedCount += 1;
		const identitySummary = (hasOAuthTokens ? extractSafeJwtProfileSummary(tokens?.["id_token"]) : null) || (hasOAuthTokens ? "ChatGPT OAuth (local CLI)" : "OpenAI API Key (local CLI)");
		let models = [...LOCAL_DISCOVERY_DEFAULT_MODELS.openai];
		const modelsCache = safeReadJsonFile(nodePath.join(home.homePath, "models_cache.json"), existsFn, readFileFn, statFn);
		if (modelsCache && Array.isArray(modelsCache["models"]) && modelsCache["models"].length > 0) models = sanitizeDiscoveredModels(modelsCache["models"].filter((m) => isObj(m) && (m["visibility"] === void 0 || m["visibility"] === "list")), LOCAL_DISCOVERY_DEFAULT_MODELS.openai, 16);
		const profileSlug = sanitizeDiscoverySlug(home.profileName, "default");
		const profileTag = home.isDefault ? "" : ` (${home.profileName})`;
		pushAccount({
			providerAccountId: `local_${hostSlug}_codex_${profileSlug}`,
			provider: "openai",
			label: `Codex CLI${profileTag}${hostLabel ? ` · ${hostLabel}` : ""}`,
			identitySummary,
			availableModels: models,
			statusDetail: "Local workstation Codex CLI session (local_only)",
			cliName: "codex",
			profileHint: home.profileName
		});
	}
	if (codexInstalled || codexConnectedCount > 0) capabilityTags.push(`cli_auth:v1:codex:openai:${codexConnectedCount > 0 ? "connected" : "installed"}`);
	const explicitGeminiHome = typeof env["GEMINI_HOME"] === "string" ? env["GEMINI_HOME"].trim() : "";
	const geminiHome = explicitGeminiHome.length > 0 ? nodePath.resolve(explicitGeminiHome) : hasHomeDir ? nodePath.join(homeDir, ".gemini") : "";
	const agyInstalled = findBinary("agy", [
		...hasHomeDir ? [nodePath.join(homeDir, ".local", "bin", "agy")] : [],
		"/opt/homebrew/bin/agy",
		"/usr/local/bin/agy"
	]);
	if (agyInstalled) installedTools.push("agy");
	const agyTokenExists = geminiHome.length > 0 && Boolean(existsFn(nodePath.join(geminiHome, "antigravity-acp", "acp_token.json")));
	const agySettings = geminiHome.length > 0 ? safeReadJsonFile(nodePath.join(geminiHome, "antigravity-acp", "settings.json"), existsFn, readFileFn, statFn) : null;
	const agyAuthObj = agySettings && isObj(agySettings["auth"]) ? agySettings["auth"] : null;
	const agyGcpObj = agySettings && isObj(agySettings["gcp"]) ? agySettings["gcp"] : null;
	const agyAuthType = agyAuthObj && typeof agyAuthObj["type"] === "string" ? agyAuthObj["type"].trim() : "";
	const agyProject = agyGcpObj && typeof agyGcpObj["project"] === "string" ? agyGcpObj["project"].trim() : "";
	const agyConnected = agyTokenExists || agyAuthType.length > 0 && agyAuthType !== "none";
	if (agyConnected) {
		const idSummary = [agyAuthType ? `Antigravity (${agyAuthType})` : "Antigravity CLI session", agyProject ? `GCP ${agyProject}` : ""].filter(Boolean).join(" · ");
		pushAccount({
			providerAccountId: `local_${hostSlug}_agy_default`,
			provider: "google",
			label: `Antigravity CLI${hostLabel ? ` · ${hostLabel}` : ""}`,
			identitySummary: idSummary,
			availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.google],
			statusDetail: "Local workstation Antigravity CLI session (local_only)",
			cliName: "agy",
			profileHint: "default"
		});
	}
	if (agyInstalled || agyConnected) capabilityTags.push(`cli_auth:v1:agy:google:${agyConnected ? "connected" : "installed"}`);
	const geminiInstalled = findBinary("gemini", [
		...hasHomeDir ? [nodePath.join(homeDir, ".local", "bin", "gemini")] : [],
		"/opt/homebrew/bin/gemini",
		"/usr/local/bin/gemini"
	]);
	if (geminiInstalled) installedTools.push("gemini");
	const geminiOAuthExists = geminiHome.length > 0 && Boolean(existsFn(nodePath.join(geminiHome, "oauth_creds.json")));
	const geminiAccountsJson = geminiHome.length > 0 ? safeReadJsonFile(nodePath.join(geminiHome, "google_accounts.json"), existsFn, readFileFn, statFn) : null;
	const geminiActiveEmail = geminiAccountsJson && typeof geminiAccountsJson["active"] === "string" ? geminiAccountsJson["active"].trim() : "";
	const hasGeminiApiKeyEnv = typeof env["GEMINI_API_KEY"] === "string" && env["GEMINI_API_KEY"].trim().length > 0;
	const googleAdcPath = env["GOOGLE_APPLICATION_CREDENTIALS"];
	const hasGoogleAdcEnv = typeof googleAdcPath === "string" && googleAdcPath.trim().length > 0 && Boolean(existsFn(googleAdcPath.trim()));
	const geminiConnected = geminiOAuthExists || geminiActiveEmail.length > 0 || geminiInstalled && (hasGeminiApiKeyEnv || hasGoogleAdcEnv);
	if (geminiConnected) {
		const summary = geminiActiveEmail || (geminiOAuthExists ? "Google OAuth (local Gemini CLI)" : hasGoogleAdcEnv ? "Google ADC (local Gemini CLI)" : "Gemini API Key env (local CLI)");
		pushAccount({
			providerAccountId: `local_${hostSlug}_gemini_default`,
			provider: "google",
			label: `Gemini CLI${hostLabel ? ` · ${hostLabel}` : ""}`,
			identitySummary: summary,
			availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.google],
			statusDetail: "Local workstation Gemini CLI session (local_only)",
			cliName: "gemini",
			profileHint: "default"
		});
	}
	if (geminiInstalled || geminiConnected) capabilityTags.push(`cli_auth:v1:gemini:google:${geminiConnected ? "connected" : "installed"}`);
	return {
		accounts,
		installedTools,
		capabilityTags
	};
};
var executeDesktopChatsCommand = (command, { allowChatHistory = false, chatHistoryOpts = void 0 } = {}) => {
	if (typeof command !== "string") return null;
	const matchedPrefix = command.startsWith("__oa_consult_read__ ") ? DESKTOP_CONSULT_READ_COMMAND_PREFIX : command.startsWith("__oa_chats__ ") ? DESKTOP_CHATS_COMMAND_PREFIX : null;
	if (!matchedPrefix) return null;
	const startedAt = Date.now();
	if (!allowChatHistory) return {
		refused: true,
		status: "refused",
		refusalCode: DESKTOP_CHATS_REFUSAL_CODE,
		error: DESKTOP_CHATS_DISABLED_ERROR,
		durationMs: Date.now() - startedAt
	};
	const rawJson = command.slice(matchedPrefix.length).trim();
	let parsed;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "invalid_request",
				error: "Malformed JSON payload for __oa_chats__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	const response = handleDesktopChatsRequest(parsed, chatHistoryOpts);
	return {
		refused: false,
		status: "completed",
		exitCode: response.ok ? 0 : 1,
		signal: null,
		stdout: `${JSON.stringify(response)}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
};
// src/standalone/desktop-host-bridge/constants-and-env.ts
var MAX_OUTPUT_BYTES = 262144;
var MAX_SYNC_CAPTURE_BYTES = 8388608;
var MAX_CONVEX_CAPTURE_BYTES = MAX_SYNC_CAPTURE_BYTES;
var DESKTOP_CHATS_CAPABILITY = "chats_read";
var DESKTOP_WORKTREE_COMMAND_PREFIX = "__oa_worktree__ ";
var DESKTOP_WORKTREE_CAPABILITY = "worktree_iso";
var DESKTOP_WORKSPACE_COMMAND_PREFIX = "__oa_workspace__ ";
var DESKTOP_WORKSPACE_CAPABILITY = "workspace_read";
var DESKTOP_HANDOFF_COMMAND_PREFIX = "__oa_handoff__ ";
var DESKTOP_HANDOFF_CAPABILITY = "git_handoff";
var DESKTOP_WORKSPACE_WRITE_CAPABILITY = "workspace_write";
var DESKTOP_WORKSPACE_GIT_CAPABILITY = "workspace_git";
var DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY = "workspace_checkpoints";
var DESKTOP_PREVIEW_COMMAND_PREFIX = "__oa_preview__ ";
var DESKTOP_PREVIEW_CAPABILITY = "preview_tunnel";
var activeDesktopBridgePorts = new Set();
var DESKTOP_PROVIDER_TURN_COMMAND_PREFIX = "__oa_provider_turn__ ";
var DESKTOP_PROVIDER_TURN_CAPABILITY = "provider_turn";
var DESKTOP_ACP_RUNTIME_COMMAND_PREFIX = "__oa_acp_runtime__ ";
var DESKTOP_ACP_RUNTIME_CAPABILITY = "acp_runtimes";
var WORKTREE_DEFAULT_BASE_REF = "main";
var WORKTREE_GIT_TIMEOUT_MS = 6e4;
var WORKTREE_FETCH_TIMEOUT_MS = 2e4;
var INLINE_PREVIEW_BYTES = 4096;
var DEFAULT_POLL_WAIT_MS = 15e3;
var DEFAULT_HEARTBEAT_MS = 3e4;
var DEFAULT_GRANT_TTL_SEC = 604800;
var STATIC_TELEMETRY_TTL_MS = 3e5;
var computeDefaultMaxRuns = () => {
	const cpus = Math.max(1, os.cpus()?.length || 4);
	return Math.max(2, Math.min(4, Math.floor(cpus / 4) || 2));
};
var utf8ByteLength = (str) => Buffer.byteLength(String(str ?? ""), "utf8");
var sliceUtf8Bytes = (str, maxBytes) => {
	const input = String(str ?? "");
	if (maxBytes <= 0 || input.length === 0) return "";
	if (utf8ByteLength(input) <= maxBytes) return input;
	let lo = 0;
	let hi = input.length;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (utf8ByteLength(input.slice(0, mid)) <= maxBytes) lo = mid;
		else hi = mid - 1;
	}
	return input.slice(0, lo);
};
var DESKTOP_SENSITIVE_ENV_KEYS = [
	"OA_SANDBOX_BRIDGE_TOKEN",
	"OA_CLOUD_SYNC_TOKEN",
	"OA_SYNC_TOKEN",
	"OA_SYNC_INTERNAL_SECRET",
	"OA_API_TOKEN",
	"OA_OA3E_TOKEN",
	"CONVEX_DEPLOY_KEY",
	"OA_CONVEX_INTERNAL_SECRET",
	"OA_GEMINI_DECISIONS_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_OAUTH_ACCESS_TOKEN",
	"GOOGLE_OAUTH_CLIENT_SECRET",
	"GOOGLE_CLIENT_SECRET",
	"OA_GOOGLE_CLIENT_SECRET",
	"VERTEX_ACCESS_TOKEN",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"OPENAI_API_KEY",
	"OPENAI_OAUTH_CLIENT_SECRET",
	"OA_OPENAI_CLIENT_SECRET",
	"CODEX_API_KEY",
	"OPENROUTER_API_KEY",
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_SESSION_TOKEN",
	"AWS_BEARER_TOKEN_BEDROCK",
	"OA_PROVIDER_VAULT_KEY",
	"OA_PROVIDER_VAULT_KEY_VERSION",
	"OA_PROVIDER_VAULT_KEYS_JSON",
	"OA_MCP_VAULT_SECRET",
	"OA_MCP_VAULT_PATH",
	"OA_SESSION_SECRET",
	"OA_SYNC_TOKEN_PRIVATE_KEY",
	"WORKOS_API_KEY",
	"WORKOS_CLIENT_SECRET",
	"WORKOS_COOKIE_PASSWORD",
	"OA_GITHUB_CLIENT_SECRET",
	"GITHUB_TOKEN",
	"GH_TOKEN",
	"EXA_API_KEY",
	"X_BEARER_TOKEN",
	"OA_CLOUD_TOKEN",
	"OA_CLOUD_AUTH_HEADER",
	"OA_DESKTOP_TOKEN",
	"OA_DESKTOP_COOKIE",
	"DATABASE_URL",
	"POSTGRES_URL"
];
var DESKTOP_SENSITIVE_ENV_SET = new Set(DESKTOP_SENSITIVE_ENV_KEYS.map((k) => k.toUpperCase()));
var DESKTOP_SENSITIVE_ENV_PATTERN = /(?:_API_KEY|_SECRET|_PRIVATE_KEY|_AUTH_TOKEN|_OAUTH_TOKEN|_BEARER_TOKEN|_REFRESH_TOKEN|_ACCESS_TOKEN|_TOKEN|_COOKIE_PASSWORD|_PASSWORD|_DEPLOY_KEY)$/i;
var BRIDGE_HOST_ENV = process.env;
var buildSanitizedDesktopChildEnv = (parentEnv = BRIDGE_HOST_ENV, overrides = void 0, opts = void 0) => {
	const allowed = new Set((opts?.allowEnvKeys ?? []).map((k) => String(k).toUpperCase()));
	const out = {};
	for (const [k, v] of Object.entries(parentEnv ?? {})) {
		if (v === void 0) continue;
		const upper = k.toUpperCase();
		if (opts?.stripGoogleAppCredentials === true && upper === "GOOGLE_APPLICATION_CREDENTIALS") continue;
		if (!allowed.has(upper) && (DESKTOP_SENSITIVE_ENV_SET.has(upper) || DESKTOP_SENSITIVE_ENV_PATTERN.test(k))) continue;
		out[k] = v;
	}
	if (overrides && typeof overrides === "object") for (const [k, v] of Object.entries(overrides)) if (v === void 0) delete out[k];
	else out[k] = v;
	return out;
};
var redactDesktopSecrets = (input) => {
	const raw = typeof input === "string" ? input : String(input ?? "");
	if (!raw) return raw;
	let out = raw;
	out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, "[REDACTED_PEM_KEY]");
	out = out.replace(/(authorization\s*:\s*(?:\\+"|["'])?)[^\r\n",}'\\]+/gi, "$1[REDACTED]");
	out = out.replace(/((?:set-)?cookie\s*:\s*(?:\\+"|["'])?)[^\r\n",}'\\]+/gi, "$1[REDACTED]");
	out = out.replace(/((?:x-(?:goog-)?api-key|x-oa-[a-z0-9-]+)\s*:\s*(?:\\+"|["'])?)[^\s\r\n",}'\\]+/gi, "$1[REDACTED]");
	out = out.replace(/([?&]key=(?:\\+"|["'])?)[^\s&"';\r\n\\]+/gi, "$1[REDACTED]");
	out = out.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, "$1[REDACTED]");
	out = out.replace(/(?<![A-Za-z0-9_])(?:pss1\.[A-Za-z0-9._~+/=-]{6,}|(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|xox[baprs]-|nsec1|oa_(?:sess|lbp|ptk|gtw|pat|sync)_)[A-Za-z0-9._~+/=-]{6,})/gi, "[REDACTED]");
	out = out.replace(/(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[REDACTED]");
	out = out.replace(/(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret|private_key|privatekey|password|cookie))\s*=\s*(?:\\+"|["'])?)[^\s&"';\r\n\\]+/gi, "$1[REDACTED]");
	out = out.replace(/(\\"(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token)\\"\s*:\s*\\")((?:\\\\.|[^"\\])*)(\\")/gi, "$1[REDACTED]$3");
	out = out.replace(/("(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi, "$1[REDACTED]$3");
	return out;
};
var parseArgs = (argv, env = BRIDGE_HOST_ENV) => {
	const initialSyncUrl = (env["OA_CLOUD_SYNC_URL"] || env["OA_API_URL"] || env["OA_CONVEX_URL"] || env["CONVEX_URL"] || "").trim().replace(/\/+$/, "");
	const opts = {
		origin: (env["OA_DESKTOP_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, ""),
		token: (env["OA_DESKTOP_TOKEN"] || "").trim(),
		cookie: (env["OA_DESKTOP_COOKIE"] || "").trim(),
		syncUrl: initialSyncUrl,
		convexUrl: initialSyncUrl,
		hostId: (env["OA_DESKTOP_HOST_ID"] || "").trim(),
		label: (env["OA_DESKTOP_LABEL"] || os.hostname()).trim(),
		workspaces: [],
		ttlSeconds: DEFAULT_GRANT_TTL_SEC,
		pollWaitMs: DEFAULT_POLL_WAIT_MS,
		heartbeatMs: DEFAULT_HEARTBEAT_MS,
		maxRuns: Math.max(1, Math.min(16, Number(env["OA_DESKTOP_MAX_RUNS"]) || computeDefaultMaxRuns())),
		stateFile: "",
		once: false,
		httpOnly: env["OA_DESKTOP_HTTP_ONLY"] === "1" || env["OA_DESKTOP_HTTP_ONLY"] === "true",
		allowChatHistory: env["OA_ALLOW_CHAT_HISTORY"] === "1" || env["OA_ALLOW_CHAT_HISTORY"] === "true" || env["OA_ALLOW_CONSULT_READ"] === "1" || env["OA_ALLOW_CONSULT_READ"] === "true"
	};
	if (env["OA_DESKTOP_WORKSPACES"]) {
		for (const part of env["OA_DESKTOP_WORKSPACES"].split(",")) if (part.trim()) opts.workspaces.push(part.trim());
	}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if ((a === "--origin" || a === "-o") && i + 1 < argv.length) opts.origin = (argv[++i] ?? "").trim().replace(/\/+$/, "");
		else if ((a === "--token" || a === "-t") && i + 1 < argv.length) opts.token = (argv[++i] ?? "").trim();
		else if (a === "--cookie" && i + 1 < argv.length) opts.cookie = (argv[++i] ?? "").trim();
		else if ((a === "--sync-url" || a === "--api-url" || a === "--convex-url") && i + 1 < argv.length) {
			const parsedSyncUrl = (argv[++i] ?? "").trim().replace(/\/+$/, "");
			opts.syncUrl = parsedSyncUrl;
			opts.convexUrl = parsedSyncUrl;
		} else if ((a === "--workspace" || a === "-w") && i + 1 < argv.length) {
			for (const part of (argv[++i] ?? "").split(",")) if (part.trim()) opts.workspaces.push(part.trim());
		} else if (a === "--host-id" && i + 1 < argv.length) opts.hostId = (argv[++i] ?? "").trim();
		else if (a === "--label" && i + 1 < argv.length) opts.label = (argv[++i] ?? "").trim();
		else if (a === "--ttl" && i + 1 < argv.length) opts.ttlSeconds = Number(argv[++i]) || DEFAULT_GRANT_TTL_SEC;
		else if (a === "--poll-ms" && i + 1 < argv.length) opts.pollWaitMs = Math.max(500, Math.min(2e4, Number(argv[++i]) || DEFAULT_POLL_WAIT_MS));
		else if (a === "--heartbeat-ms" && i + 1 < argv.length) opts.heartbeatMs = Math.max(5e3, Math.min(6e4, Number(argv[++i]) || DEFAULT_HEARTBEAT_MS));
		else if (a === "--max-runs" && i + 1 < argv.length) opts.maxRuns = Math.max(1, Math.min(16, Number(argv[++i]) || computeDefaultMaxRuns()));
		else if (a === "--state-file" && i + 1 < argv.length) opts.stateFile = (argv[++i] ?? "").trim();
		else if (a === "--once") opts.once = true;
		else if (a === "--http-only") opts.httpOnly = true;
		else if (a === "--allow-chat-history" || a === "--allow-consult-read") opts.allowChatHistory = true;
		else if (a === "-h" || a === "--help") {
			desktopBridgeRuntime.runSync(logInfo("Usage: node scripts/desktop-host-bridge.mjs --origin URL --token TOKEN --workspace DIR [--workspace DIR2] [--label NAME] [--state-file PATH] [--http-only] [--allow-chat-history]"));
			process.exit(0);
		}
	}
	if (opts.workspaces.length === 0) opts.workspaces.push(process.cwd());
	return opts;
};
var resolveHostId = (explicit) => {
	if (explicit) return explicit;
	const home = os.homedir();
	const coderKeyPath = nodePath.join(home, ".openagents", "coder", "host", "key");
	try {
		const keyHex = fs.readFileSync(coderKeyPath, "utf8").trim();
		if (/^[0-9a-f]{64}$/i.test(keyHex)) return createHash("sha256").update(`openagents.desktop.host.v1:${keyHex}`).digest("hex");
	} catch (err) {
		recordNonFatalError("desktop-host-bridge/env", err, "read-coder-host-key");
	}
	const bridgeDir = nodePath.join(home, ".openagents", "desktop-bridge");
	const idPath = nodePath.join(bridgeDir, "host-id");
	try {
		const existing = fs.readFileSync(idPath, "utf8").trim();
		if (/^[a-zA-Z0-9._-]{6,128}$/.test(existing)) return existing;
	} catch (err) {
		recordNonFatalError("desktop-host-bridge/env", err, "read-bridge-host-id");
	}
	fs.mkdirSync(bridgeDir, {
		recursive: true,
		mode: 448
	});
	const fresh = randomBytes(32).toString("hex");
	fs.writeFileSync(idPath, `${fresh}\n`, { mode: 384 });
	return fresh;
};
var resolveRealWorkspaces = (inputs) => {
	const seen = new Set();
	const out = [];
	for (const raw of inputs) {
		const abs = nodePath.resolve(raw);
		const real = fs.realpathSync(abs);
		if (!fs.statSync(real).isDirectory()) throw new Error(`Workspace root is not a directory: ${real}`);
		if (!seen.has(real)) {
			seen.add(real);
			out.push(real);
		}
	}
	return out;
};
var parseGitHubSlugFromGitConfig = (gitConfigPath) => {
	try {
		const m = fs.readFileSync(gitConfigPath, "utf8").match(/^\s*url\s*=\s*(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$/m);
		if (m && m[1]) return m[1].trim().toLowerCase();
	} catch (err) {
		recordNonFatalError("desktop-host-bridge/env", err, "parseGitHubSlugFromGitConfig");
	}
	return null;
};
var discoverLocalRepos = (realRoots, maxRepos = 12) => {
	const found = [];
	const seen = new Set();
	const addRepo = (dirPath) => {
		if (found.length >= maxRepos) return;
		const slug = parseGitHubSlugFromGitConfig(nodePath.join(dirPath, ".git", "config"));
		if (!slug) return;
		const key = `${slug}=${dirPath}`;
		if (!seen.has(key)) {
			seen.add(key);
			found.push({
				slug,
				path: dirPath
			});
		}
	};
	for (const root of realRoots) {
		if (found.length >= maxRepos) break;
		addRepo(root);
		try {
			const entries = fs.readdirSync(root, { withFileTypes: true });
			for (const entry of entries) {
				if (found.length >= maxRepos) break;
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				addRepo(nodePath.join(root, entry.name));
			}
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/env", err, "discoverLocalRepos");
		}
	}
	return found;
};
var probeHostGpu = () => {
	if (process.platform === "linux") {
		try {
			const firstLine = execFileSync("nvidia-smi", ["--query-gpu=name,memory.total,utilization.gpu", "--format=csv,noheader,nounits"], {
				encoding: "utf8",
				timeout: 1500,
				stdio: [
					"ignore",
					"pipe",
					"ignore"
				],
				env: buildSanitizedDesktopChildEnv(BRIDGE_HOST_ENV)
			}).trim().split("\n")[0]?.trim() || "";
			if (firstLine) {
				const parts = firstLine.split(",").map((p) => p.trim());
				const name = (parts[0] || "").replace(/[\r\n|]+/g, " ").trim().slice(0, 80);
				const vramMib = Number(parts[1]);
				const utilPct = Number(parts[2]);
				if (name) return {
					name,
					vramGb: Number.isFinite(vramMib) && vramMib > 0 ? Math.round(vramMib / 1024) : void 0,
					utilPct: Number.isFinite(utilPct) && utilPct >= 0 ? Math.round(utilPct) : void 0,
					hasCuda: true
				};
			}
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/env", err, "probeHostGpu-nvidia-smi");
		}
		return null;
	}
	if (process.platform === "darwin" && process.arch === "arm64") {
		const totalGb = Math.round(os.totalmem() / 1024 ** 3);
		return {
			name: "Apple Silicon Metal",
			vramGb: totalGb > 0 ? totalGb : void 0,
			utilPct: void 0,
			hasCuda: false
		};
	}
	return null;
};
var pathExistsSync = (targetPath) => fs.existsSync(targetPath);
var commandExistsOnPath = (cmd) => {
	const pathEnv = BRIDGE_HOST_ENV["PATH"] || "";
	for (const dir of pathEnv.split(nodePath.delimiter)) {
		if (!dir) continue;
		try {
			fs.accessSync(nodePath.join(dir, cmd), fs.constants.X_OK);
			return true;
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/env", err, `accessSync:${cmd}`);
		}
	}
	return false;
};
var probeInstalledTools = (hasCuda) => {
	const tools = ["node"];
	if (commandExistsOnPath("git")) tools.push("git");
	if (hasCuda) tools.push("cuda");
	if (process.platform === "darwin") {
		if (pathExistsSync("/Applications/Xcode.app") || commandExistsOnPath("xcodebuild")) tools.push("xcode");
		if (commandExistsOnPath("swift")) tools.push("swift");
	}
	const home = os.homedir();
	if (pathExistsSync(nodePath.join(home, ".openagents", "bin", "oa-worker")) || pathExistsSync("/Applications/OpenAgents.app/Contents/Resources/oa-worker")) tools.push("oa-worker");
	if (commandExistsOnPath("coax") || pathExistsSync(nodePath.join(home, "work", "openagents", "coax", "bin", "coax")) || pathExistsSync(nodePath.join(home, "openagents", "coax", "bin", "coax"))) tools.push("coax");
	const discoveredClis = probeLocalProviderClis({ homeDir: home });
	for (const cliTool of discoveredClis.installedTools) if (!tools.includes(cliTool)) tools.push(cliTool);
	return tools;
};
var sanitizeCapField = (raw, maxLen = 72) => String(raw ?? "").replace(/[\r\n|]+/g, " ").trim().slice(0, maxLen);
var probeTmuxPanes = () => {
	try {
		const out = execFileSync("tmux", [
			"list-panes",
			"-a",
			"-F",
			"#{session_name}:#{window_index}.#{pane_index}	#{pane_current_command}	#{pane_current_path}	#{pane_active}"
		], {
			encoding: "utf8",
			timeout: 1200,
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			env: buildSanitizedDesktopChildEnv(BRIDGE_HOST_ENV)
		});
		const panes = [];
		for (const line of out.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const [target, command, cwd, active] = trimmed.split("	");
			if (!target) continue;
			panes.push({
				target: sanitizeCapField(target, 48),
				command: sanitizeCapField(command || "shell", 32),
				cwd: sanitizeCapField(cwd || "", 72),
				active: active === "1"
			});
			if (panes.length >= 12) break;
		}
		return panes;
	} catch {
		return [];
	}
};
var LOCAL_LLM_CAPABILITY_PREFIX = "local_llm:v1:";
var formatHostGpuLabel = (gpu) => {
	if (gpu && gpu.name) return gpu.vramGb !== void 0 ? `${gpu.name} (${gpu.vramGb}GB)` : gpu.name;
	if (process.platform === "darwin" && process.arch === "arm64") {
		const totalGb = Math.round(os.totalmem() / 1024 ** 3);
		return totalGb > 0 ? `Apple Silicon Metal (${totalGb}GB)` : "Apple Silicon Metal";
	}
	return "CPU";
};
var isLoopbackLocalUrl = (rawUrl) => {
	try {
		const parsed = new URL(String(rawUrl ?? "").trim());
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		const host = parsed.hostname.toLowerCase();
		return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
	} catch {
		return false;
	}
};
var extractModelNamesFromPayload = (runtimeKind, json) => {
	const names = [];
	const seen = new Set();
	const pushName = (raw) => {
		const clean = String(raw ?? "").trim();
		if (clean.length === 0 || clean.length > 120 || seen.has(clean)) return;
		seen.add(clean);
		names.push(clean);
	};
	if (isObj(json)) {
		if (Array.isArray(json["models"])) {
			for (const m of json["models"]) if (typeof m === "string") pushName(m);
			else if (isObj(m)) pushName(m["name"] || m["model"] || m["id"]);
		}
		if (Array.isArray(json["data"])) {
			for (const m of json["data"]) if (typeof m === "string") pushName(m);
			else if (isObj(m)) pushName(m["id"] || m["name"] || m["model"]);
		}
	}
	if (runtimeKind === "inkling" || runtimeKind === "ollama") names.sort((a, b) => {
		return (/inkling/i.test(a) ? 0 : 1) - (/inkling/i.test(b) ? 0 : 1);
	});
	return names.slice(0, 24);
};
var probeLocalOpenWeightModels = async (opts = {}) => {
	const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetch;
	const timeoutMs = Math.max(100, Math.min(5e3, Number(opts.timeoutMs) || 800));
	const gpu = probeHostGpu();
	const gpuLabel = typeof opts.gpuLabel === "string" && opts.gpuLabel.trim().length > 0 ? opts.gpuLabel.trim().slice(0, 80) : formatHostGpuLabel(gpu);
	const env = opts.env ?? BRIDGE_HOST_ENV;
	const defaultEndpoints = [
		{
			runtimeKind: "ollama",
			baseUrl: String(opts.ollamaBaseUrl || env["OA_OLLAMA_BASE_URL"] || "http://127.0.0.1:11434").replace(/\/+$/, ""),
			probePath: "/api/tags"
		},
		{
			runtimeKind: "inkling",
			baseUrl: String(opts.inklingBaseUrl || env["OA_INKLING_BASE_URL"] || "http://127.0.0.1:8080").replace(/\/+$/, ""),
			probePath: "/v1/models"
		},
		{
			runtimeKind: "mlx",
			baseUrl: String(opts.mlxBaseUrl || env["OA_MLX_BASE_URL"] || "http://127.0.0.1:1234").replace(/\/+$/, ""),
			probePath: "/v1/models"
		},
		{
			runtimeKind: "vllm",
			baseUrl: String(opts.vllmBaseUrl || env["OA_VLLM_BASE_URL"] || "http://127.0.0.1:8000").replace(/\/+$/, ""),
			probePath: "/v1/models"
		},
		{
			runtimeKind: "llama_cpp",
			baseUrl: String(opts.llamaCppBaseUrl || env["OA_LLAMA_CPP_BASE_URL"] || "http://127.0.0.1:8081").replace(/\/+$/, ""),
			probePath: "/v1/models"
		}
	];
	const endpoints = Array.isArray(opts.endpoints) && opts.endpoints.length > 0 ? opts.endpoints.map((e) => ({
		runtimeKind: String(e.runtimeKind || "ollama"),
		baseUrl: String(e.baseUrl || "").replace(/\/+$/, ""),
		probePath: String(e.probePath || (e.runtimeKind === "ollama" ? "/api/tags" : "/v1/models"))
	})) : defaultEndpoints;
	const runtimes = await Promise.all(endpoints.map(async (ep) => {
		const checkedAtMs = Date.now();
		if (!isLoopbackLocalUrl(ep.baseUrl)) return {
			runtimeKind: ep.runtimeKind,
			baseUrl: ep.baseUrl,
			models: [],
			gpuLabel,
			available: false,
			checkedAtMs
		};
		const started = Date.now();
		try {
			const res = await fetchImpl(`${ep.baseUrl}${ep.probePath}`, {
				method: "GET",
				headers: { accept: "application/json" },
				signal: AbortSignal.timeout(timeoutMs)
			});
			const latencyMs = Math.max(0, Date.now() - started);
			if (!res.ok) return {
				runtimeKind: ep.runtimeKind,
				baseUrl: ep.baseUrl,
				models: [],
				gpuLabel,
				available: false,
				latencyMs,
				checkedAtMs
			};
			const json = await res.json().catch((err) => {
				recordNonFatalError("desktop-host-bridge/env", err, "probeLocalOpenWeightModels-json");
				return null;
			});
			const models = extractModelNamesFromPayload(ep.runtimeKind, json);
			return {
				runtimeKind: ep.runtimeKind,
				baseUrl: ep.baseUrl,
				models,
				gpuLabel,
				available: models.length > 0,
				latencyMs,
				checkedAtMs
			};
		} catch {
			return {
				runtimeKind: ep.runtimeKind,
				baseUrl: ep.baseUrl,
				models: [],
				gpuLabel,
				available: false,
				checkedAtMs
			};
		}
	}));
	const capabilityTags = [];
	for (const rt of runtimes) {
		if (!rt.available || rt.models.length === 0) continue;
		const modelsCsv = rt.models.slice(0, 8).map((m) => sanitizeCapField(m, 48).replace(/,/g, "")).filter(Boolean).join(",");
		if (!modelsCsv) continue;
		capabilityTags.push(`${LOCAL_LLM_CAPABILITY_PREFIX}${rt.runtimeKind}|${sanitizeCapField(rt.baseUrl, 96)}|${sanitizeCapField(rt.gpuLabel, 48)}|${modelsCsv}`);
	}
	return {
		gpuLabel,
		runtimes,
		availableCount: runtimes.filter((r) => r.available).length,
		capabilityTags
	};
};
var createHostTelemetryCollector = (realRoots, maxRuns, collectorOpts = {}) => {
	const safeMaxRuns = Math.max(1, Math.min(16, Number(maxRuns) || computeDefaultMaxRuns()));
	const allowChatHistory = Boolean(collectorOpts.allowChatHistory);
	let cachedAtMs = 0;
	let cachedTools = [];
	let cachedRepos = [];
	let cachedCliCaps = [];
	let cachedLocalModelCaps = Array.isArray(collectorOpts.localModelCapabilityTags) ? [...collectorOpts.localModelCapabilityTags] : [];
	const collectFn = (activeRuns = 0) => {
		const now = Date.now();
		const gpu = probeHostGpu();
		if (now - cachedAtMs > STATIC_TELEMETRY_TTL_MS || cachedAtMs === 0) {
			cachedTools = probeInstalledTools(Boolean(gpu?.hasCuda));
			cachedRepos = discoverLocalRepos(realRoots);
			cachedCliCaps = probeLocalProviderClis({
				hostId: collectorOpts.hostId,
				hostLabel: collectorOpts.hostLabel
			}).capabilityTags;
			cachedAtMs = now;
		}
		const cpus = Math.max(1, os.cpus()?.length || 1);
		const load1m = Number((os.loadavg?.()[0] ?? 0).toFixed(1));
		const memTotalGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
		const memFreeGb = Number((os.freemem() / 1024 ** 3).toFixed(1));
		const safeActive = Math.max(0, Math.floor(Number(activeRuns) || 0));
		const tmuxPanes = probeTmuxPanes();
		const caps = [
			"terminal",
			DESKTOP_WORKTREE_CAPABILITY,
			DESKTOP_WORKSPACE_CAPABILITY,
			DESKTOP_HANDOFF_CAPABILITY,
			DESKTOP_WORKSPACE_WRITE_CAPABILITY,
			DESKTOP_WORKSPACE_GIT_CAPABILITY,
			DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY,
			DESKTOP_PREVIEW_CAPABILITY,
			DESKTOP_PROVIDER_TURN_CAPABILITY,
			DESKTOP_ACP_RUNTIME_CAPABILITY,
			...allowChatHistory ? [DESKTOP_CHATS_CAPABILITY, DESKTOP_CONSULT_READ_CAPABILITY] : [],
			`sys:v1:cpus=${cpus},load1m=${load1m.toFixed(1)},memFreeGb=${memFreeGb.toFixed(1)},memTotalGb=${memTotalGb.toFixed(1)},activeRuns=${safeActive},maxRuns=${safeMaxRuns}`
		];
		if (gpu && gpu.name) {
			const vram = gpu.vramGb !== void 0 ? String(gpu.vramGb) : "";
			const util = gpu.utilPct !== void 0 ? String(gpu.utilPct) : "";
			caps.push(`gpu:${gpu.name}|${vram}|${util}`);
		}
		for (const tool of cachedTools) caps.push(`tool:${tool}`);
		for (const repo of cachedRepos) caps.push(`repo:${repo.slug}=${repo.path}`);
		for (const pane of tmuxPanes) caps.push(`tmux:${pane.target}|${pane.command}|${pane.cwd}|${pane.active ? "1" : "0"}`);
		for (const cliTag of cachedCliCaps) caps.push(cliTag);
		for (const localLlmTag of cachedLocalModelCaps) caps.push(localLlmTag);
		return caps;
	};
	const refreshLocalModels = async (probeOpts = {}) => {
		try {
			const discovered = await probeLocalOpenWeightModels({
				...collectorOpts.localModelProbeOpts ?? {},
				...probeOpts
			});
			cachedLocalModelCaps = [...discovered.capabilityTags];
			return discovered;
		} catch {
			return {
				gpuLabel: formatHostGpuLabel(probeHostGpu()),
				runtimes: [],
				availableCount: 0,
				capabilityTags: []
			};
		}
	};
	return Object.assign(collectFn, { refreshLocalModels });
};
var isRealPathAllowed = (candidate, realRoots) => {
	try {
		const realTarget = fs.realpathSync(nodePath.resolve(candidate));
		for (const root of realRoots) if (realTarget === root || realTarget.startsWith(`${root}${nodePath.sep}`)) return {
			ok: true,
			realTarget
		};
		return {
			ok: false,
			realTarget
		};
	} catch {
		return {
			ok: false,
			realTarget: ""
		};
	}
};
// src/standalone/desktop-host-bridge/preview.ts
var DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS = new Set([
	22,
	23,
	25,
	53,
	111,
	135,
	139,
	445,
	2375,
	2376,
	3210,
	3211,
	3306,
	4774,
	4775,
	5432,
	6379,
	8080,
	8787,
	9222,
	11211,
	27017
]);
var DESKTOP_PREVIEW_MAX_BODY_BYTES = 163840;
var DESKTOP_PREVIEW_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
var DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS = new Set([
	"localhost",
	"127.0.0.1",
	"0.0.0.0",
	"::1",
	"[::1]",
	"*",
	"[::]"
]);
var DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS = new Set([
	"host",
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailers",
	"transfer-encoding",
	"upgrade",
	"authorization",
	"cookie",
	"x-oa-sandbox-token",
	"x-oa-session-secret",
	"x-oa-gateway-secret"
]);
var isStrictDesktopLoopbackHost = (rawHost) => {
	const lower = String(rawHost || "").trim().toLowerCase();
	if (!lower) return false;
	if (lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]") return true;
	const bare = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
	if (bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true;
	return bare.endsWith(".localhost") && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost$/.test(bare);
};
var validateDesktopPreviewTarget = ({ host = "127.0.0.1", port, path: reqPath = "/", extraBlockedPorts = [] } = {}) => {
	const cleanHost = String(host || "127.0.0.1").trim().toLowerCase();
	if (!isStrictDesktopLoopbackHost(cleanHost)) return {
		ok: false,
		status: 403,
		code: "ssrf_blocked",
		error: `Local preview tunnel only allows loopback hosts; "${cleanHost}" is blocked.`
	};
	const portNum = typeof port === "number" ? port : Number(port);
	if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return {
		ok: false,
		status: 400,
		code: "invalid_url",
		error: "Preview tunnel port must be an integer between 1 and 65535."
	};
	const blocked = new Set(DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS);
	for (const p of activeDesktopBridgePorts) blocked.add(p);
	for (const p of extraBlockedPorts || []) if (Number.isInteger(p) && p >= 1 && p <= 65535) blocked.add(p);
	if (blocked.has(portNum)) return {
		ok: false,
		status: 403,
		code: "port_blocked",
		error: `Loopback port ${portNum} is a blocked bridge/control-plane port.`
	};
	const cleanPath = String(reqPath || "/").trim() || "/";
	if (!cleanPath.startsWith("/") || cleanPath.startsWith("//") || DESKTOP_PREVIEW_CONTROL_CHAR_RE.test(cleanPath)) return {
		ok: false,
		status: 400,
		code: "invalid_url",
		error: "Preview tunnel path must be a relative path starting with '/'."
	};
	const dialHost = cleanHost === "::1" || cleanHost === "[::1]" ? "::1" : "127.0.0.1";
	return {
		ok: true,
		host: dialHost,
		port: portNum,
		path: cleanPath,
		url: `http://${dialHost === "::1" ? "[::1]" : "127.0.0.1"}:${portNum}${cleanPath}`
	};
};
var parseDesktopLsofListeningPorts = (raw) => {
	const byPort = new Map();
	let pid = null;
	let procName = null;
	for (const line of String(raw || "").split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const val = line.slice(1);
		if (tag === "p") {
			const n = Number.parseInt(val, 10);
			pid = Number.isInteger(n) && n > 0 ? n : null;
			procName = null;
		} else if (tag === "c") procName = val.trim() || null;
		else if (tag === "n") {
			const trimmed = val.split(" ", 1)[0]?.trim() || "";
			const lastColon = trimmed.lastIndexOf(":");
			if (lastColon < 0) continue;
			const hostPart = trimmed.slice(0, lastColon);
			const portNum = Number.parseInt(trimmed.slice(lastColon + 1), 10);
			if (!DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS.has(hostPart)) continue;
			if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue;
			if (!byPort.has(portNum)) byPort.set(portNum, {
				port: portNum,
				pid,
				processName: procName
			});
		}
	}
	return Array.from(byPort.values()).sort((a, b) => a.port - b.port);
};
var parseDesktopProcTcpListeningPorts = (raw) => {
	const byPort = new Map();
	const lines = String(raw || "").split("\n");
	for (let i = 1; i < lines.length; i += 1) {
		const fields = (lines[i] ?? "").trim().split(/\s+/);
		if (fields.length < 10 || fields[3] !== "0A") continue;
		const [addrHex, portHex] = (fields[1] || "").split(":");
		if (!addrHex || !portHex) continue;
		const upper = addrHex.toUpperCase();
		if (!(upper.length === 8 && (upper === "00000000" || upper === "0100007F") || upper.length === 32 && (upper === "0".repeat(32) || upper === `${"0".repeat(24)}01000000` || upper.startsWith(`${"0".repeat(16)}FFFF0000`) && (upper.slice(24) === "00000000" || upper.slice(24) === "0100007F")))) continue;
		const portNum = Number.parseInt(portHex, 16);
		if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue;
		if (!byPort.has(portNum)) byPort.set(portNum, {
			port: portNum,
			pid: null,
			processName: null
		});
	}
	return Array.from(byPort.values()).sort((a, b) => a.port - b.port);
};
var discoverDesktopListeningPorts = async ({ extraBlockedPorts = [], probeHttp = true, fetchImpl = fetch } = {}) => {
	const blocked = new Set(DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS);
	for (const p of activeDesktopBridgePorts) blocked.add(p);
	for (const p of extraBlockedPorts || []) if (Number.isInteger(p) && p >= 1 && p <= 65535) blocked.add(p);
	let raw = [];
	if (process.platform === "linux") {
		const tables = [];
		for (const procPath of ["/proc/net/tcp", "/proc/net/tcp6"]) try {
			tables.push(fs.readFileSync(procPath, "utf8"));
		} catch {}
		raw = tables.flatMap((t) => parseDesktopProcTcpListeningPorts(t));
	}
	if (raw.length === 0) try {
		raw = parseDesktopLsofListeningPorts(execFileSync("lsof", [
			"-nP",
			"-iTCP",
			"-sTCP:LISTEN",
			"-F",
			"pcn"
		], {
			encoding: "utf8",
			timeout: 2500,
			maxBuffer: 2097152,
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			env: buildSanitizedDesktopChildEnv(process.env)
		}));
	} catch {
		raw = [];
	}
	const candidates = raw.filter((e) => !blocked.has(e.port)).slice(0, 24);
	if (!probeHttp) return candidates.map((e) => ({
		port: e.port,
		host: "localhost",
		url: `http://localhost:${e.port}`,
		pid: e.pid,
		processName: e.processName,
		protocol: "http",
		source: "desktop_host"
	}));
	return (await Promise.all(candidates.map(async (e) => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 900);
		try {
			const res = await fetchImpl(`http://127.0.0.1:${e.port}/`, {
				method: "GET",
				redirect: "manual",
				signal: controller.signal
			});
			const ct = String(res.headers.get("content-type") || "").toLowerCase();
			if (!(res.status >= 300 && res.status < 400 && Boolean(res.headers.get("location")) || ct.includes("text/html") || ct.includes("application/xhtml+xml") || ct.includes("application/json") || ct.includes("text/plain"))) return null;
			let title;
			if (ct.includes("text/html")) {
				const text = (await res.text().catch(() => "")).slice(0, 16384);
				const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
				if (m && m[1]) title = m[1].replace(/\s+/g, " ").trim().slice(0, 140);
			}
			return {
				port: e.port,
				host: "localhost",
				url: `http://localhost:${e.port}`,
				pid: e.pid,
				processName: e.processName,
				...title ? { title } : {},
				protocol: "http",
				source: "desktop_host"
			};
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
		}
	}))).filter((entry) => entry !== null).sort((a, b) => a.port - b.port);
};
var handleDesktopPreviewRequest = async (req, { extraBlockedPorts = [], fetchImpl = fetch } = {}) => {
	if (!isObj(req)) return {
		ok: false,
		status: 400,
		code: "invalid_url",
		error: "Malformed preview request."
	};
	const action = req.action;
	if (action === "discover_ports") return {
		ok: true,
		action: "discover_ports",
		servers: await discoverDesktopListeningPorts({
			extraBlockedPorts,
			fetchImpl
		})
	};
	if (action === "proxy_http" || action === "snapshot") {
		const target = validateDesktopPreviewTarget({
			host: req.host,
			port: req.port,
			path: req.path || "/",
			extraBlockedPorts
		});
		if (!target.ok) return target;
		const method = action === "proxy_http" && (req.method === "HEAD" || req.method === "POST") ? req.method : "GET";
		const forwardHeaders = {};
		if (isObj(req.headers)) for (const [k, v] of Object.entries(req.headers)) {
			const lower = String(k).toLowerCase();
			if (DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS.has(lower)) continue;
			if (typeof v === "string") forwardHeaders[k] = v.slice(0, 1024);
		}
		const bodyBuf = method === "POST" && typeof req.bodyBase64 === "string" && req.bodyBase64.length > 0 ? new Uint8Array(Buffer.from(req.bodyBase64, "base64").subarray(0, DESKTOP_PREVIEW_MAX_BODY_BYTES)) : void 0;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 8e3);
		try {
			const res = await fetchImpl(target.url, {
				method,
				headers: forwardHeaders,
				...bodyBuf !== void 0 ? { body: bodyBuf } : {},
				redirect: "manual",
				signal: controller.signal
			});
			const rawBuf = Buffer.from(await res.arrayBuffer());
			const truncated = rawBuf.byteLength > DESKTOP_PREVIEW_MAX_BODY_BYTES;
			const bounded = truncated ? rawBuf.subarray(0, DESKTOP_PREVIEW_MAX_BODY_BYTES) : rawBuf;
			const contentType = String(res.headers.get("content-type") || "application/octet-stream");
			const respHeaders = {};
			res.headers.forEach((v, k) => {
				if (k.toLowerCase() === "set-cookie") return;
				respHeaders[k] = v;
			});
			if (action === "proxy_http") return {
				ok: true,
				action: "proxy_http",
				data: {
					status: res.status,
					contentType,
					headers: respHeaders,
					bodyBase64: bounded.toString("base64"),
					truncated,
					url: target.url
				}
			};
			const htmlText = bounded.toString("utf8");
			const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlText);
			const title = titleMatch && titleMatch[1] ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 140) : target.url;
			return {
				ok: true,
				action: "snapshot",
				data: {
					url: target.url,
					title,
					status: res.status,
					contentType,
					htmlExcerpt: htmlText.slice(0, 64e3),
					backend: "tunnel"
				}
			};
		} catch (err) {
			return {
				ok: false,
				status: 502,
				code: "navigation_failed",
				error: `Failed to reach loopback server at ${target.url}: ${err instanceof Error ? err.message : String(err)}`
			};
		} finally {
			clearTimeout(timer);
		}
	}
	return {
		ok: false,
		status: 400,
		code: "invalid_url",
		error: `Unsupported desktop preview action: ${String(action || "")}`
	};
};
var executeDesktopPreviewCommand = async (command, { extraBlockedPorts = [], fetchImpl = fetch } = {}) => {
	if (typeof command !== "string" || !command.startsWith("__oa_preview__ ")) return null;
	const startedAt = Date.now();
	const rest = command.slice(DESKTOP_PREVIEW_COMMAND_PREFIX.length).trim();
	let rawJson = rest;
	if (rest.startsWith("b64:")) {
		const encoded = rest.slice(4);
		if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				status: 400,
				code: "invalid_url",
				error: "Malformed base64url payload for __oa_preview__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
		try {
			rawJson = Buffer.from(encoded, "base64url").toString("utf8");
		} catch {
			return {
				refused: false,
				status: "completed",
				exitCode: 1,
				signal: null,
				stdout: `${JSON.stringify({
					ok: false,
					status: 400,
					code: "invalid_url",
					error: "Malformed base64url payload for __oa_preview__ command."
				})}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
	}
	let parsed;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				status: 400,
				code: "invalid_url",
				error: "Malformed JSON payload for __oa_preview__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	let response;
	try {
		response = await handleDesktopPreviewRequest(parsed, {
			extraBlockedPorts,
			fetchImpl
		});
	} catch (err) {
		response = {
			ok: false,
			status: 500,
			code: "upstream_error",
			error: err instanceof Error ? err.message : String(err)
		};
	}
	return {
		refused: false,
		status: "completed",
		exitCode: response.ok ? 0 : 1,
		signal: null,
		stdout: `${JSON.stringify(response)}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
};
var apiJson = async (opts, method, pathname, body, fetchImpl = fetch) => {
	const headers = {
		accept: "application/json",
		...opts.token ? { authorization: `Bearer ${opts.token}` } : {},
		...opts.cookie ? { cookie: opts.cookie } : {},
		...body !== void 0 ? { "content-type": "application/json" } : {}
	};
	const res = await fetchImpl(`${opts.origin ?? ""}${pathname}`, {
		method,
		headers,
		...body !== void 0 ? { body: JSON.stringify(body) } : {}
	});
	const text = await res.text();
	let parsed = null;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = { error: text || `HTTP ${res.status}` };
	}
	return {
		ok: res.ok,
		status: res.status,
		body: parsed
	};
};
var acquireSyncToken = async (opts, fetchImpl = fetch) => {
	if (opts.httpOnly) return {
		ok: false,
		reason: "http_only_requested",
		status: 0
	};
	if (!opts.origin) return {
		ok: false,
		reason: "missing_origin",
		status: 0
	};
	try {
		const res = await apiJson(opts, "POST", "/api/auth/sync-token", void 0, fetchImpl);
		const resBody = asObj(res.body);
		if (!res.ok) return {
			ok: false,
			reason: `sync_token_http_${res.status}`,
			status: res.status,
			error: typeof resBody.error === "string" && resBody.error ? resBody.error : `HTTP ${res.status}`
		};
		const token = typeof resBody.token === "string" ? resBody.token.trim() : "";
		if (!token) return {
			ok: false,
			reason: "missing_token",
			status: res.status
		};
		if ("syncUrl" in resBody && resBody.syncUrl === null || "effuseUrl" in resBody && resBody.effuseUrl === null || "convexUrl" in resBody && resBody.convexUrl === null && typeof resBody.syncUrl !== "string" && typeof resBody.effuseUrl !== "string") return {
			ok: false,
			reason: "sync_unconfigured",
			status: res.status
		};
		const syncUrl = ((typeof resBody.syncUrl === "string" ? resBody.syncUrl.trim() : "") || (typeof resBody.effuseUrl === "string" ? resBody.effuseUrl.trim() : "") || (typeof resBody.convexUrl === "string" ? resBody.convexUrl.trim() : "") || (typeof opts.syncUrl === "string" ? opts.syncUrl.trim() : "") || (typeof opts.convexUrl === "string" ? opts.convexUrl.trim() : "") || opts.origin.trim()).replace(/\/+$/, "");
		if (!syncUrl) return {
			ok: false,
			reason: "sync_unconfigured",
			status: res.status
		};
		return {
			ok: true,
			token,
			expiresAtMs: typeof resBody.expiresAtMs === "number" && Number.isFinite(resBody.expiresAtMs) ? resBody.expiresAtMs : Date.now() + 54e4,
			syncUrl,
			convexUrl: syncUrl,
			accountId: typeof resBody.accountId === "string" ? resBody.accountId : "",
			sid: typeof resBody.sid === "string" ? resBody.sid : ""
		};
	} catch (err) {
		return {
			ok: false,
			reason: "network_error",
			status: 0,
			error: err instanceof Error ? err.message : String(err)
		};
	}
};
// src/standalone/desktop-host-bridge/worktree.ts
var WORKTREE_THREAD_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{3,63}$/;
var WORKTREE_BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;
var WORKTREE_REPO_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
var isValidWorktreeThreadId = (raw) => {
	if (typeof raw !== "string") return false;
	if (raw !== raw.trim()) return false;
	if (!WORKTREE_THREAD_ID_RE.test(raw)) return false;
	if (raw.includes("..") || raw.includes("/") || raw.includes("\\")) return false;
	return true;
};
var isValidWorktreeBranchName = (raw) => {
	if (typeof raw !== "string") return false;
	if (raw !== raw.trim()) return false;
	if (!WORKTREE_BRANCH_NAME_RE.test(raw)) return false;
	if (raw === "HEAD") return false;
	if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false;
	if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false;
	for (const part of raw.split("/")) {
		if (!part) return false;
		if (part.startsWith(".") || part.startsWith("-") || part.endsWith(".") || part.endsWith(".lock")) return false;
	}
	return true;
};
var parseWorktreeRepoSlug = (raw) => {
	if (typeof raw !== "string") return {
		ok: false,
		error: "Repository slug must be a string in 'owner/repo' format."
	};
	const trimmed = raw.trim();
	if (!trimmed || trimmed !== raw) return {
		ok: false,
		error: "Repository slug must not have leading or trailing whitespace."
	};
	if (trimmed.includes("\\") || trimmed.includes("..")) return {
		ok: false,
		error: `Invalid repository slug "${raw}": illegal path sequence.`
	};
	const slashIdx = trimmed.indexOf("/");
	if (slashIdx <= 0 || slashIdx !== trimmed.lastIndexOf("/")) return {
		ok: false,
		error: `Invalid repository slug "${raw}": expected 'owner/repo'.`
	};
	const owner = trimmed.slice(0, slashIdx);
	const repo = trimmed.slice(slashIdx + 1);
	if (!WORKTREE_REPO_SEGMENT_RE.test(owner) || !WORKTREE_REPO_SEGMENT_RE.test(repo)) return {
		ok: false,
		error: `Invalid repository slug "${raw}": illegal characters.`
	};
	if (owner.endsWith(".") || repo.endsWith(".") || repo.endsWith(".git")) return {
		ok: false,
		error: `Invalid repository slug "${raw}": must not end with '.' or '.git'.`
	};
	const normalizedOwner = owner.toLowerCase();
	const normalizedRepo = repo.toLowerCase();
	return {
		ok: true,
		owner: normalizedOwner,
		repo: normalizedRepo,
		slug: `${normalizedOwner}/${normalizedRepo}`,
		repoDir: normalizedRepo
	};
};
var pathExistsAsync = async (targetPath) => {
	try {
		await fsp.access(targetPath);
		return true;
	} catch {
		return false;
	}
};
var resolveCanonicalWorktreePath = (targetPath) => {
	const abs = nodePath.resolve(targetPath);
	const suffix = [];
	let current = abs;
	while (true) try {
		const real = fs.realpathSync(current);
		return suffix.length === 0 ? real : nodePath.join(real, ...suffix.reverse());
	} catch {
		const parent = nodePath.dirname(current);
		if (parent === current) return abs;
		suffix.push(nodePath.basename(current));
		current = parent;
	}
};
var resolveCanonicalWorktreePathAsync = async (targetPath) => {
	const abs = nodePath.resolve(targetPath);
	const suffix = [];
	let current = abs;
	while (true) try {
		const real = await fsp.realpath(current);
		return suffix.length === 0 ? real : nodePath.join(real, ...suffix.reverse());
	} catch {
		const parent = nodePath.dirname(current);
		if (parent === current) return abs;
		suffix.push(nodePath.basename(current));
		current = parent;
	}
};
var resolveManagedWorktreeRoot = (worktreeOpts = void 0) => {
	return resolveCanonicalWorktreePath(typeof worktreeOpts?.worktreeRoot === "string" && worktreeOpts.worktreeRoot.trim().length > 0 ? worktreeOpts.worktreeRoot.trim() : nodePath.join(os.homedir(), ".openagents", "worktrees"));
};
var resolveManagedWorktreeRootAsync = (worktreeOpts = void 0) => {
	return resolveCanonicalWorktreePathAsync(typeof worktreeOpts?.worktreeRoot === "string" && worktreeOpts.worktreeRoot.trim().length > 0 ? worktreeOpts.worktreeRoot.trim() : nodePath.join(os.homedir(), ".openagents", "worktrees"));
};
var checkManagedWorktreeContainment = (candidatePath, worktreeRoot, { requireExisting = false } = {}) => {
	const canonicalRoot = resolveCanonicalWorktreePath(worktreeRoot);
	let canonicalTarget = "";
	if (requireExisting) try {
		canonicalTarget = fs.realpathSync(nodePath.resolve(candidatePath));
	} catch {
		return {
			ok: false,
			canonicalRoot,
			canonicalTarget: "",
			reason: "Worktree path does not exist."
		};
	}
	else canonicalTarget = resolveCanonicalWorktreePath(candidatePath);
	const rel = nodePath.relative(canonicalRoot, canonicalTarget);
	if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel)) return {
		ok: false,
		canonicalRoot,
		canonicalTarget,
		reason: `Path "${candidatePath}" escapes managed worktree root "${canonicalRoot}".`
	};
	return {
		ok: true,
		canonicalRoot,
		canonicalTarget
	};
};
var checkManagedWorktreeContainmentAsync = async (candidatePath, worktreeRoot, { requireExisting = false } = {}) => {
	const canonicalRoot = await resolveCanonicalWorktreePathAsync(worktreeRoot);
	let canonicalTarget = "";
	if (requireExisting) try {
		canonicalTarget = await fsp.realpath(nodePath.resolve(candidatePath));
	} catch {
		return {
			ok: false,
			canonicalRoot,
			canonicalTarget: "",
			reason: "Worktree path does not exist."
		};
	}
	else canonicalTarget = await resolveCanonicalWorktreePathAsync(candidatePath);
	const rel = nodePath.relative(canonicalRoot, canonicalTarget);
	if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel)) return {
		ok: false,
		canonicalRoot,
		canonicalTarget,
		reason: `Path "${candidatePath}" escapes managed worktree root "${canonicalRoot}".`
	};
	return {
		ok: true,
		canonicalRoot,
		canonicalTarget
	};
};
var isDisjointFromMainCheckoutsAsync = async (candidatePath, realRoots) => {
	const canonicalWt = await resolveCanonicalWorktreePathAsync(candidatePath);
	for (const root of realRoots) {
		const canonicalMain = await resolveCanonicalWorktreePathAsync(root);
		if (canonicalWt === canonicalMain) return false;
		const relWtInMain = nodePath.relative(canonicalMain, canonicalWt);
		if (relWtInMain && !relWtInMain.startsWith("..") && !nodePath.isAbsolute(relWtInMain)) return false;
		const relMainInWt = nodePath.relative(canonicalWt, canonicalMain);
		if (relMainInWt && !relMainInWt.startsWith("..") && !nodePath.isAbsolute(relMainInWt)) return false;
	}
	return true;
};
var execGit = (args, opts) => {
	const cwd = typeof opts === "object" && opts !== null ? opts.cwd : void 0;
	const timeoutMs = typeof opts === "number" ? opts : typeof opts === "object" && opts !== null && typeof opts.timeoutMs === "number" ? opts.timeoutMs : WORKTREE_GIT_TIMEOUT_MS;
	return new Promise((resolve) => {
		execFile("git", [...args], {
			...cwd ? { cwd } : {},
			timeout: timeoutMs,
			maxBuffer: 4194304,
			env: buildSanitizedDesktopChildEnv(void 0, {
				GIT_TERMINAL_PROMPT: "0",
				SSH_CONNECTION: "1"
			})
		}, (err, stdout, stderr) => {
			if (err) {
				resolve({
					ok: false,
					exitCode: typeof err.code === "number" ? err.code : 1,
					stdout: String(stdout || ""),
					stderr: String(stderr || err.message || "")
				});
				return;
			}
			resolve({
				ok: true,
				exitCode: 0,
				stdout: String(stdout || ""),
				stderr: String(stderr || "")
			});
		});
	});
};
var findBaseRepoForWorktree = (normalizedSlug, repoDir, realRoots) => {
	const localRepos = discoverLocalRepos(realRoots, 64);
	for (const r of localRepos) if (r.slug === normalizedSlug) {
		const allowed = isRealPathAllowed(r.path, realRoots);
		if (allowed.ok) return allowed.realTarget;
	}
	const checkCandidate = (dirPath) => {
		const allowed = isRealPathAllowed(dirPath, realRoots);
		if (!allowed.ok) return null;
		const gitMarker = nodePath.join(allowed.realTarget, ".git");
		if (!fs.existsSync(gitMarker)) return null;
		const remoteSlug = parseGitHubSlugFromGitConfig(nodePath.join(allowed.realTarget, ".git", "config"));
		if (remoteSlug && remoteSlug !== normalizedSlug) return null;
		if (nodePath.basename(allowed.realTarget).toLowerCase() === repoDir) return allowed.realTarget;
		return null;
	};
	for (const root of realRoots) {
		const direct = checkCandidate(root);
		if (direct) return direct;
		try {
			const entries = fs.readdirSync(root, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				const matched = checkCandidate(nodePath.join(root, entry.name));
				if (matched) return matched;
			}
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/worktree", err, "findBaseRepoForWorktree");
		}
	}
	return null;
};
var findBaseRepoForWorktreeAsync = async (normalizedSlug, repoDir, realRoots) => {
	const localRepos = discoverLocalRepos(realRoots, 64);
	for (const r of localRepos) if (r.slug === normalizedSlug) {
		const allowed = isRealPathAllowed(r.path, realRoots);
		if (allowed.ok) return allowed.realTarget;
	}
	const checkCandidate = async (dirPath) => {
		const allowed = isRealPathAllowed(dirPath, realRoots);
		if (!allowed.ok) return null;
		if (!await pathExistsAsync(nodePath.join(allowed.realTarget, ".git"))) return null;
		const remoteSlug = parseGitHubSlugFromGitConfig(nodePath.join(allowed.realTarget, ".git", "config"));
		if (remoteSlug && remoteSlug !== normalizedSlug) return null;
		if (nodePath.basename(allowed.realTarget).toLowerCase() === repoDir) return allowed.realTarget;
		return null;
	};
	for (const root of realRoots) {
		const direct = await checkCandidate(root);
		if (direct) return direct;
		try {
			const entries = await fsp.readdir(root, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				const matched = await checkCandidate(nodePath.join(root, entry.name));
				if (matched) return matched;
			}
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/worktree", err, "findBaseRepoForWorktreeAsync");
		}
	}
	return null;
};
var resolveBaseRepoFromWorktree = async (wtPath) => {
	const res = await execGit([
		"-C",
		wtPath,
		"rev-parse",
		"--git-common-dir"
	]);
	if (!res.ok) return "";
	const raw = res.stdout.trim();
	if (!raw) return "";
	const abs = nodePath.resolve(wtPath, raw);
	let realCommon = abs;
	try {
		realCommon = await fsp.realpath(abs);
	} catch (err) {
		recordNonFatalError("desktop-host-bridge/worktree", err, "resolveBaseRepoFromWorktree");
	}
	return nodePath.basename(realCommon) === ".git" ? nodePath.dirname(realCommon) : realCommon;
};
var isExistingValidWorktreeForRepo = async (wtPath, baseRepo) => {
	if (!await pathExistsAsync(nodePath.join(wtPath, ".git"))) return false;
	const inside = await execGit([
		"-C",
		wtPath,
		"rev-parse",
		"--is-inside-work-tree"
	]);
	if (!inside.ok || inside.stdout.trim() !== "true") return false;
	const wtCommon = await execGit([
		"-C",
		wtPath,
		"rev-parse",
		"--git-common-dir"
	]);
	const baseCommon = await execGit([
		"-C",
		baseRepo,
		"rev-parse",
		"--git-common-dir"
	]);
	if (!wtCommon.ok || !baseCommon.ok) return false;
	try {
		return await fsp.realpath(nodePath.resolve(wtPath, wtCommon.stdout.trim())) === await fsp.realpath(nodePath.resolve(baseRepo, baseCommon.stdout.trim()));
	} catch {
		return false;
	}
};
var hydrateCoaxBinIntoWorktree = async (baseRepo, wtPath) => {
	const baseCoaxExe = nodePath.join(baseRepo, "coax", "bin", "coax");
	const wtCoaxExe = nodePath.join(wtPath, "coax", "bin", "coax");
	if (!await pathExistsAsync(baseCoaxExe) || await pathExistsAsync(wtCoaxExe)) return false;
	try {
		const baseRepoReal = await fsp.realpath(baseRepo);
		const wtReal = await fsp.realpath(wtPath);
		const baseCoaxBinReal = await fsp.realpath(nodePath.join(baseRepoReal, "coax", "bin"));
		if (baseCoaxBinReal !== baseRepoReal && !baseCoaxBinReal.startsWith(`${baseRepoReal}${nodePath.sep}`)) return false;
		const wtCoaxDir = nodePath.join(wtReal, "coax");
		const wtCoaxBin = nodePath.join(wtCoaxDir, "bin");
		await fsp.mkdir(wtCoaxDir, { recursive: true });
		let wtCoaxBinExists = false;
		let wtCoaxBinIsDir = false;
		try {
			const st = await fsp.lstat(wtCoaxBin);
			wtCoaxBinExists = true;
			wtCoaxBinIsDir = st.isDirectory();
		} catch {
			wtCoaxBinExists = false;
		}
		if (!wtCoaxBinExists) {
			try {
				await fsp.symlink(baseCoaxBinReal, wtCoaxBin, "dir");
			} catch {
				await fsp.cp(baseCoaxBinReal, wtCoaxBin, { recursive: true });
			}
			return await pathExistsAsync(wtCoaxExe);
		}
		if (wtCoaxBinIsDir) {
			const entries = await fsp.readdir(baseCoaxBinReal, { withFileTypes: true });
			for (const entry of entries) {
				const src = nodePath.join(baseCoaxBinReal, entry.name);
				const dst = nodePath.join(wtCoaxBin, entry.name);
				if (await pathExistsAsync(dst)) continue;
				try {
					await fsp.symlink(src, dst);
				} catch {
					await fsp.cp(src, dst, { recursive: true });
				}
			}
			return await pathExistsAsync(wtCoaxExe);
		}
	} catch (err) {
		recordNonFatalError("desktop-host-bridge/worktree", err, "hydrateCoaxBinIntoWorktree");
	}
	return false;
};
var resolveWorktreeStartPoint = async (baseRepo, baseRef) => {
	const cleanRef = baseRef.startsWith("origin/") ? baseRef.slice(7) : baseRef;
	const candidates = baseRef.startsWith("origin/") ? [
		`refs/remotes/${baseRef}`,
		baseRef,
		`refs/heads/${cleanRef}`,
		"HEAD"
	] : [
		`refs/remotes/origin/${cleanRef}`,
		`refs/heads/${cleanRef}`,
		cleanRef,
		"HEAD"
	];
	for (const ref of candidates) if ((await execGit([
		"-C",
		baseRepo,
		"rev-parse",
		"--verify",
		"--quiet",
		`${ref}^{commit}`
	])).ok) {
		if (ref.startsWith("refs/remotes/")) return ref.slice(13);
		if (ref.startsWith("refs/heads/")) return ref.slice(11);
		return ref;
	}
	return null;
};
var inspectManagedWorktree = async (threadId, repoDir, wtPath, worktreeRoot) => {
	const check = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot, { requireExisting: true });
	if (!check.ok) return null;
	if (!await pathExistsAsync(nodePath.join(check.canonicalTarget, ".git"))) return null;
	const [branchRes, headRes, statusRes, baseRepo] = await Promise.all([
		execGit([
			"-C",
			check.canonicalTarget,
			"rev-parse",
			"--abbrev-ref",
			"HEAD"
		]),
		execGit([
			"-C",
			check.canonicalTarget,
			"rev-parse",
			"HEAD"
		]),
		execGit([
			"-C",
			check.canonicalTarget,
			"status",
			"--short"
		]),
		resolveBaseRepoFromWorktree(check.canonicalTarget)
	]);
	if (!headRes.ok) return null;
	const remoteSlug = baseRepo ? parseGitHubSlugFromGitConfig(nodePath.join(baseRepo, ".git", "config")) : null;
	let updatedAtMs = Date.now();
	try {
		updatedAtMs = Math.floor((await fsp.stat(check.canonicalTarget)).mtimeMs);
	} catch (err) {
		recordNonFatalError("desktop-host-bridge/worktree", err, "inspectManagedWorktree-stat");
	}
	const statusText = statusRes.ok ? statusRes.stdout.trimEnd() : "";
	return {
		threadId,
		repo: remoteSlug || repoDir,
		repoDir,
		baseRepo,
		worktreePath: check.canonicalTarget,
		branch: branchRes.ok ? branchRes.stdout.trim() : "",
		head: headRes.stdout.trim(),
		dirty: statusText.length > 0,
		status: statusText,
		updatedAtMs
	};
};
var handleDesktopWorktreeRequest = async (req, { realRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0, onRevokeWorktree = void 0 } = {}) => {
	if (!isObj(req)) return {
		ok: false,
		code: "invalid_request",
		error: "Desktop worktree request must be a JSON object."
	};
	const worktreeRoot = await resolveManagedWorktreeRootAsync(worktreeOpts);
	if (req.action === "ensure") {
		const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
		if (!isValidWorktreeThreadId(threadId)) return {
			ok: false,
			code: "invalid_thread_id",
			error: `Invalid threadId "${threadId}": expected UUID or [a-zA-Z0-9_-]{4,64} without leading '-' or path traversal.`
		};
		const parsedRepo = parseWorktreeRepoSlug(typeof req.repo === "string" ? req.repo.trim() : "");
		if (!parsedRepo.ok) return {
			ok: false,
			code: "invalid_repo",
			error: parsedRepo.error
		};
		const branch = typeof req.branch === "string" ? req.branch.trim() : "";
		if (!isValidWorktreeBranchName(branch)) return {
			ok: false,
			code: "invalid_branch",
			error: `Invalid branch name "${branch}": unsafe git ref or illegal characters.`
		};
		const baseRef = typeof req.baseRef === "string" && req.baseRef.trim().length > 0 ? req.baseRef.trim() : WORKTREE_DEFAULT_BASE_REF;
		if (!isValidWorktreeBranchName(baseRef)) return {
			ok: false,
			code: "invalid_base_ref",
			error: `Invalid baseRef "${baseRef}": unsafe git ref or illegal characters.`
		};
		const baseRepo = await findBaseRepoForWorktreeAsync(parsedRepo.slug, parsedRepo.repoDir, realRoots);
		if (!baseRepo) return {
			ok: false,
			code: "repo_not_found",
			error: `Repository "${parsedRepo.slug}" was not found inside this host's admitted workspace roots.`
		};
		const threadDir = nodePath.join(worktreeRoot, threadId);
		const wtPath = nodePath.join(threadDir, parsedRepo.repoDir);
		const threadCheck = await checkManagedWorktreeContainmentAsync(threadDir, worktreeRoot);
		const wtCheck = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot);
		if (!threadCheck.ok || !wtCheck.ok) return {
			ok: false,
			code: "outside_worktree_root",
			error: wtCheck.reason || threadCheck.reason || "Worktree path escapes managed worktree root."
		};
		if (!await isDisjointFromMainCheckoutsAsync(wtCheck.canonicalTarget, [...realRoots, baseRepo])) return {
			ok: false,
			code: "outside_worktree_root",
			error: "Worktree path must not overlap admitted main checkout roots."
		};
		const fetched = (await execGit([
			"-C",
			baseRepo,
			"fetch",
			"--no-tags",
			"origin",
			baseRef.startsWith("origin/") ? baseRef.slice(7) : baseRef
		], { timeoutMs: WORKTREE_FETCH_TIMEOUT_MS })).ok;
		const startPoint = await resolveWorktreeStartPoint(baseRepo, baseRef);
		if (!startPoint) return {
			ok: false,
			code: "git_error",
			error: `Could not resolve a valid git commit for baseRef "${baseRef}" in "${baseRepo}".`
		};
		await fsp.mkdir(worktreeRoot, {
			recursive: true,
			mode: 448
		});
		await fsp.mkdir(threadDir, {
			recursive: true,
			mode: 448
		});
		const postDirCheck = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot);
		if (!postDirCheck.ok) return {
			ok: false,
			code: "outside_worktree_root",
			error: postDirCheck.reason || "Worktree target escaped managed root."
		};
		let created = false;
		let reused = false;
		let wtPathExists = false;
		try {
			if ((await fsp.lstat(wtPath)).isSymbolicLink()) return {
				ok: false,
				code: "outside_worktree_root",
				error: "Refused symlink at managed worktree path."
			};
			wtPathExists = true;
		} catch {
			wtPathExists = false;
		}
		if (wtPathExists) {
			if (await isExistingValidWorktreeForRepo(wtPath, baseRepo)) {
				reused = true;
				const curBranchRes = await execGit([
					"-C",
					wtPath,
					"rev-parse",
					"--abbrev-ref",
					"HEAD"
				]);
				if ((curBranchRes.ok ? curBranchRes.stdout.trim() : "") !== branch) {
					const sw = await execGit([
						"-C",
						wtPath,
						"checkout",
						"-B",
						branch
					]);
					if (!sw.ok) return {
						ok: false,
						code: "git_error",
						error: `Failed switching existing worktree to branch "${branch}": ${sw.stderr.trim() || sw.stdout.trim()}`
					};
				}
			} else {
				await execGit([
					"-C",
					baseRepo,
					"worktree",
					"prune"
				]);
				await fsp.rm(postDirCheck.canonicalTarget, {
					recursive: true,
					force: true
				});
				wtPathExists = false;
			}
		}
		if (!wtPathExists) {
			await execGit([
				"-C",
				baseRepo,
				"worktree",
				"prune"
			]);
			const addRes = await execGit([
				"-C",
				baseRepo,
				"worktree",
				"add",
				"--force",
				"-B",
				branch,
				wtPath,
				startPoint
			]);
			if (!addRes.ok) return {
				ok: false,
				code: "git_error",
				error: `git worktree add failed: ${addRes.stderr.trim() || addRes.stdout.trim()}`
			};
			created = true;
		}
		const finalCheck = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot, { requireExisting: true });
		if (!finalCheck.ok) return {
			ok: false,
			code: "outside_worktree_root",
			error: finalCheck.reason || "Created worktree failed realpath containment check."
		};
		const coaxBinLinked = await hydrateCoaxBinIntoWorktree(baseRepo, finalCheck.canonicalTarget);
		const [headRes, branchRes] = await Promise.all([execGit([
			"-C",
			finalCheck.canonicalTarget,
			"rev-parse",
			"HEAD"
		]), execGit([
			"-C",
			finalCheck.canonicalTarget,
			"rev-parse",
			"--abbrev-ref",
			"HEAD"
		])]);
		onAdmitWorktree?.(finalCheck.canonicalTarget);
		return {
			ok: true,
			action: "ensure",
			threadId,
			repo: parsedRepo.slug,
			repoDir: parsedRepo.repoDir,
			baseRepo,
			worktreePath: finalCheck.canonicalTarget,
			branch: branchRes.ok ? branchRes.stdout.trim() : branch,
			baseRef,
			startPoint,
			head: headRes.ok ? headRes.stdout.trim() : "",
			created,
			reused,
			fetched,
			coaxBinLinked
		};
	}
	if (req.action === "list") {
		const filterThreadId = typeof req.threadId === "string" && req.threadId.trim().length > 0 ? req.threadId.trim() : void 0;
		if (filterThreadId !== void 0 && !isValidWorktreeThreadId(filterThreadId)) return {
			ok: false,
			code: "invalid_thread_id",
			error: `Invalid threadId "${filterThreadId}".`
		};
		if (!await pathExistsAsync(worktreeRoot)) return {
			ok: true,
			action: "list",
			worktreeRoot,
			worktrees: []
		};
		const threadDirs = [];
		if (filterThreadId) {
			const td = nodePath.join(worktreeRoot, filterThreadId);
			if (await pathExistsAsync(td)) threadDirs.push({
				threadId: filterThreadId,
				dir: td
			});
		} else try {
			for (const entry of await fsp.readdir(worktreeRoot, { withFileTypes: true })) {
				if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
				if (!isValidWorktreeThreadId(entry.name)) continue;
				threadDirs.push({
					threadId: entry.name,
					dir: nodePath.join(worktreeRoot, entry.name)
				});
			}
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/worktree", err, "list-worktreeRoot");
		}
		const worktrees = [];
		for (const td of threadDirs) {
			let repoEntries = [];
			try {
				repoEntries = await fsp.readdir(td.dir, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const re of repoEntries) {
				if (!re.isDirectory() || re.isSymbolicLink() || re.name.startsWith(".")) continue;
				const info = await inspectManagedWorktree(td.threadId, re.name, nodePath.join(td.dir, re.name), worktreeRoot);
				if (!info) continue;
				worktrees.push({
					threadId: info.threadId,
					repo: info.repo,
					repoDir: info.repoDir,
					baseRepo: info.baseRepo,
					worktreePath: info.worktreePath,
					branch: info.branch,
					head: info.head,
					dirty: info.dirty,
					updatedAtMs: info.updatedAtMs
				});
				if (worktrees.length >= 100) break;
			}
			if (worktrees.length >= 100) break;
		}
		worktrees.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
		return {
			ok: true,
			action: "list",
			worktreeRoot,
			worktrees
		};
	}
	if (req.action === "status") {
		const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
		if (!isValidWorktreeThreadId(threadId)) return {
			ok: false,
			code: "invalid_thread_id",
			error: `Invalid threadId "${threadId}".`
		};
		const rawRepo = typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : void 0;
		let targetRepoDir = "";
		const threadDir = nodePath.join(worktreeRoot, threadId);
		if (rawRepo !== void 0) {
			const parsedRepo = parseWorktreeRepoSlug(rawRepo);
			if (!parsedRepo.ok) return {
				ok: false,
				code: "invalid_repo",
				error: parsedRepo.error
			};
			targetRepoDir = parsedRepo.repoDir;
		} else {
			const tdCheck = await checkManagedWorktreeContainmentAsync(threadDir, worktreeRoot, { requireExisting: true });
			if (!tdCheck.ok) return {
				ok: false,
				code: "not_found",
				error: `No managed worktree found for thread "${threadId}".`
			};
			let repoNames = [];
			try {
				repoNames = (await fsp.readdir(tdCheck.canonicalTarget, { withFileTypes: true })).filter((e) => !e.name.startsWith(".") && (e.isDirectory() || e.isSymbolicLink())).map((e) => e.name);
			} catch {
				repoNames = [];
			}
			if (repoNames.length === 0) return {
				ok: false,
				code: "not_found",
				error: `No managed worktree found for thread "${threadId}".`
			};
			if (repoNames.length > 1) return {
				ok: false,
				code: "ambiguous_worktree",
				error: `Thread "${threadId}" has multiple worktrees (${repoNames.join(", ")}); specify --repo.`
			};
			targetRepoDir = repoNames[0] ?? "";
		}
		const candidatePath = nodePath.join(threadDir, targetRepoDir);
		let st;
		try {
			st = await fsp.lstat(candidatePath);
		} catch {
			return {
				ok: false,
				code: "not_found",
				error: `Managed worktree not found for thread "${threadId}" (${targetRepoDir}).`
			};
		}
		if (st.isSymbolicLink()) return {
			ok: false,
			code: "outside_worktree_root",
			error: `Refused symlink at managed worktree path for thread "${threadId}".`
		};
		const contain = await checkManagedWorktreeContainmentAsync(candidatePath, worktreeRoot, { requireExisting: true });
		if (!contain.ok) return {
			ok: false,
			code: "outside_worktree_root",
			error: contain.reason || "Worktree path escapes managed worktree root."
		};
		const info = await inspectManagedWorktree(threadId, targetRepoDir, candidatePath, worktreeRoot);
		if (!info) return {
			ok: false,
			code: "not_found",
			error: `Directory "${candidatePath}" is not a valid git worktree.`
		};
		return {
			ok: true,
			action: "status",
			threadId: info.threadId,
			repo: info.repo,
			repoDir: info.repoDir,
			baseRepo: info.baseRepo,
			worktreePath: info.worktreePath,
			branch: info.branch,
			head: info.head,
			dirty: info.dirty,
			status: info.status
		};
	}
	if (req.action === "remove") {
		const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
		if (!isValidWorktreeThreadId(threadId)) return {
			ok: false,
			code: "invalid_thread_id",
			error: `Invalid threadId "${threadId}".`
		};
		const rawRepo = typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : void 0;
		const threadDir = nodePath.join(worktreeRoot, threadId);
		let tdStat;
		try {
			tdStat = await fsp.lstat(threadDir);
		} catch {
			return {
				ok: false,
				code: "not_found",
				error: `No managed worktree directory found for thread "${threadId}".`
			};
		}
		if (tdStat.isSymbolicLink() || !tdStat.isDirectory()) return {
			ok: false,
			code: "outside_worktree_root",
			error: `Refused non-directory or symlink thread worktree path for "${threadId}".`
		};
		const tdContain = await checkManagedWorktreeContainmentAsync(threadDir, worktreeRoot, { requireExisting: true });
		if (!tdContain.ok) return {
			ok: false,
			code: "outside_worktree_root",
			error: tdContain.reason || "Thread dir escaped root."
		};
		const targets = [];
		if (rawRepo !== void 0) {
			const parsedRepo = parseWorktreeRepoSlug(rawRepo);
			if (!parsedRepo.ok) return {
				ok: false,
				code: "invalid_repo",
				error: parsedRepo.error
			};
			targets.push(parsedRepo.repoDir);
		} else for (const entry of await fsp.readdir(tdContain.canonicalTarget, { withFileTypes: true })) {
			if (entry.name.startsWith(".")) continue;
			targets.push(entry.name);
		}
		if (targets.length === 0) return {
			ok: false,
			code: "not_found",
			error: `No managed worktrees found for thread "${threadId}".`
		};
		const removed = [];
		for (const repoDir of targets) {
			const candidatePath = nodePath.join(tdContain.canonicalTarget, repoDir);
			let st;
			try {
				st = await fsp.lstat(candidatePath);
			} catch {
				return {
					ok: false,
					code: "not_found",
					error: `Managed worktree not found for thread "${threadId}" (${repoDir}).`
				};
			}
			if (st.isSymbolicLink()) return {
				ok: false,
				code: "outside_worktree_root",
				error: `Refused to remove symlink at "${candidatePath}".`
			};
			const wtContain = await checkManagedWorktreeContainmentAsync(candidatePath, worktreeRoot, { requireExisting: true });
			if (!wtContain.ok) return {
				ok: false,
				code: "outside_worktree_root",
				error: wtContain.reason || "Worktree target escaped managed root."
			};
			if (!await isDisjointFromMainCheckoutsAsync(wtContain.canonicalTarget, realRoots)) return {
				ok: false,
				code: "outside_worktree_root",
				error: "Refused to remove a path overlapping an admitted main checkout."
			};
			const baseRepo = await resolveBaseRepoFromWorktree(wtContain.canonicalTarget);
			let gitRemoved = false;
			if (baseRepo && await pathExistsAsync(baseRepo)) {
				gitRemoved = (await execGit([
					"-C",
					baseRepo,
					"worktree",
					"remove",
					"--force",
					wtContain.canonicalTarget
				])).ok;
				if (!gitRemoved) await execGit([
					"-C",
					baseRepo,
					"worktree",
					"prune"
				]);
			}
			if (!gitRemoved && await pathExistsAsync(wtContain.canonicalTarget)) {
				await fsp.rm(wtContain.canonicalTarget, {
					recursive: true,
					force: true
				});
				if (baseRepo && await pathExistsAsync(baseRepo)) await execGit([
					"-C",
					baseRepo,
					"worktree",
					"prune"
				]);
			}
			onRevokeWorktree?.(wtContain.canonicalTarget);
			removed.push({
				repoDir,
				worktreePath: wtContain.canonicalTarget,
				baseRepo
			});
		}
		let removedThreadDir = false;
		try {
			if ((await fsp.readdir(tdContain.canonicalTarget)).length === 0) {
				await fsp.rmdir(tdContain.canonicalTarget);
				removedThreadDir = true;
			}
		} catch (err) {
			recordNonFatalError("desktop-host-bridge/worktree", err, "rmdir-empty-threadDir");
		}
		return {
			ok: true,
			action: "remove",
			threadId,
			removed,
			removedThreadDir
		};
	}
	return {
		ok: false,
		code: "invalid_request",
		error: `Unsupported desktop worktree action: ${String(req.action ?? "")}`
	};
};
var executeDesktopWorktreeCommand = async (command, { realRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0, onRevokeWorktree = void 0 } = {}) => {
	if (typeof command !== "string" || !command.startsWith("__oa_worktree__ ")) return null;
	const startedAt = Date.now();
	const rawJson = command.slice(DESKTOP_WORKTREE_COMMAND_PREFIX.length).trim();
	let parsed;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "invalid_request",
				error: "Malformed JSON payload for __oa_worktree__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	const response = await handleDesktopWorktreeRequest(parsed, {
		realRoots,
		worktreeOpts,
		onAdmitWorktree,
		onRevokeWorktree
	});
	return {
		refused: false,
		status: "completed",
		exitCode: response.ok ? 0 : 1,
		signal: null,
		stdout: `${JSON.stringify(response)}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
};
// src/standalone/desktop-host-bridge/workspace-git.ts
var wsLstatSafe = async (target) => {
	try {
		return await fs.promises.lstat(target);
	} catch {
		return null;
	}
};
var wsDiscoverGitRepos = async (realRoot) => {
	const rootGit = await wsLstatSafe(nodePath.join(realRoot, ".git"));
	if (rootGit !== null && !rootGit.isSymbolicLink()) return [""];
	const repos = [];
	try {
		const dirents = await fs.promises.readdir(realRoot, { withFileTypes: true });
		for (const entry of dirents) {
			if (repos.length >= 16) break;
			if (!entry.isDirectory() || entry.name.startsWith(".") || WS_SKIP_DIRS.has(entry.name) || wsIsGitMetadataName(entry.name) || entry.name.startsWith(".oa-trash-")) continue;
			const childPath = nodePath.join(realRoot, entry.name);
			const lst = await wsLstatSafe(childPath);
			if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue;
			let realChild;
			try {
				realChild = await fs.promises.realpath(childPath);
			} catch {
				continue;
			}
			if (!wsIsInsideRealRoot(realRoot, realChild)) continue;
			const gitEntry = await wsLstatSafe(nodePath.join(realChild, ".git"));
			if (gitEntry !== null && !gitEntry.isSymbolicLink()) repos.push(entry.name);
		}
	} catch (err) {
		recordNonFatalError("desktop-workspace-git", err, `wsDiscoverGitRepos:${realRoot}`);
	}
	return repos.sort((a, b) => a.localeCompare(b));
};
var WS_SKIP_DIRS = new Set([
	".git",
	"node_modules",
	".vercel",
	".vite",
	"dist",
	".next",
	"target"
]);
var WS_MAX_FILE_BYTES = 163840;
var WS_MAX_WRITE_BYTES = 163840;
var WS_MAX_DIFF_BYTES = 196608;
var WS_CHECKPOINT_REF_PREFIX = "refs/openagents/checkpoints/";
var WS_CHECKPOINT_BASELINE_TURN = "baseline";
var WS_CHECKPOINT_SEG_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}$/;
var WS_BRANCH_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;
var WS_COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i;
var WS_MAX_UNTRACKED_FILE_BYTES = 49152;
var WS_INLINE_JSON_TARGET_BYTES = 245759;
var WS_GIT_TIMEOUT_MS = 8e3;
var WS_GIT_MAX_BUFFER_BYTES = 2097152;
var WS_GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
var WS_SESSION_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/;
var WS_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
var WS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
var WS_CANONICAL_GIT_DIFF_FLAGS = [
	"-c",
	"core.quotepath=false",
	"-c",
	"diff.suppressBlankEmpty=false",
	"-c",
	"core.fsmonitor=false",
	"diff",
	"--find-renames",
	"--no-color",
	"--no-ext-diff",
	"--no-textconv",
	"--submodule=short",
	"--src-prefix=a/",
	"--dst-prefix=b/"
];
var wsIsGitMetadataName = (segment) => {
	const name = (String(segment || "").split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
	return name === ".GIT" || name === "GIT~1";
};
var wsHasGitMetadataSegment = (posixRel) => {
	if (!posixRel) return false;
	for (const seg of posixRel.split("/")) if (seg.length > 0 && wsIsGitMetadataName(seg)) return true;
	return false;
};
var wsIsValidSessionId = (raw) => typeof raw === "string" && WS_SESSION_ID_RE.test(raw) && !raw.includes("..");
var wsTryDecodeUriOnce = (value) => {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
};
var wsCheckRawPathViolations = (candidate) => {
	if (candidate.includes("\0") || WS_CONTROL_CHAR_RE.test(candidate)) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Path contains invalid control characters"
	};
	if (candidate.includes("\\")) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Backslashes are not permitted in workspace paths"
	};
	if (candidate.startsWith("/") || WS_DRIVE_PREFIX_RE.test(candidate) || candidate === "~" || candidate.startsWith("~/")) return {
		ok: false,
		status: 403,
		code: "path_forbidden",
		error: "Absolute or home-relative paths are forbidden"
	};
	for (const seg of candidate.split("/")) {
		if (seg === "..") return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Path traversal ('..') is forbidden"
		};
		if (seg.length > 0 && wsIsGitMetadataName(seg)) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Access to .git metadata is forbidden"
		};
	}
	return null;
};
var wsValidateRelativePath = (raw, { allowEmpty = false } = {}) => {
	if (typeof raw !== "string") return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Path must be a string"
	};
	if (raw.includes("\0") || WS_CONTROL_CHAR_RE.test(raw)) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Path contains invalid control characters"
	};
	if (raw.includes("\\")) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Backslashes are not permitted in workspace paths"
	};
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		if (allowEmpty) return {
			ok: true,
			path: ""
		};
		return {
			ok: false,
			status: 400,
			code: "invalid_path",
			error: "File path is required"
		};
	}
	const directErr = wsCheckRawPathViolations(trimmed);
	if (directErr) return directErr;
	if (trimmed.includes("%")) {
		const decoded = wsTryDecodeUriOnce(trimmed);
		if (decoded !== null && decoded !== trimmed) {
			const decodedErr = wsCheckRawPathViolations(decoded);
			if (decodedErr) return decodedErr;
		}
	}
	const segments = trimmed.split("/").filter((s) => s.length > 0 && s !== ".");
	if (segments.length === 0) {
		if (allowEmpty) return {
			ok: true,
			path: ""
		};
		return {
			ok: false,
			status: 400,
			code: "invalid_path",
			error: "File path is required"
		};
	}
	return {
		ok: true,
		path: segments.join("/")
	};
};
var wsIsInsideRealRoot = (realRoot, realPath, { allowEqual = false } = {}) => {
	const rel = nodePath.relative(realRoot, realPath);
	if (rel === "") return allowEqual;
	return rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel);
};
var wsInferLanguage = (filePath) => {
	const ext = nodePath.extname(filePath).toLowerCase().replace(/^\./, "");
	switch (ext) {
		case "ts":
		case "mts":
		case "cts": return "typescript";
		case "js":
		case "mjs":
		case "cjs": return "javascript";
		case "json": return "json";
		case "css": return "css";
		case "html": return "html";
		case "md":
		case "mdx": return "markdown";
		case "sql": return "sql";
		case "sh":
		case "zsh": return "bash";
		case "coax": return "coax";
		case "yml":
		case "yaml": return "yaml";
		case "toml": return "toml";
		default: return ext || "text";
	}
};
var wsParseGitUnifiedDiff = (raw) => {
	const files = [];
	const chunks = String(raw || "").split(/^diff --git /m).filter((c) => c.trim().length > 0);
	for (const chunk of chunks) {
		const fullPatch = `diff --git ${chunk}`.trimEnd();
		const lines = fullPatch.split("\n");
		const header = lines[0] ?? "";
		let filePath = /^diff --git a\/(.+?) b\/(.+)$/.exec(header)?.[2] ?? "unknown";
		let status = "modified";
		if (fullPatch.includes("\nnew file mode ")) status = "added";
		else if (fullPatch.includes("\ndeleted file mode ")) status = "deleted";
		else if (fullPatch.includes("\nrename from ")) status = "renamed";
		let plusPath = null;
		let minusPath = null;
		let renameToPath = null;
		let additions = 0;
		let deletions = 0;
		for (const line of lines) if (line.startsWith("+++ b/")) plusPath = line.slice(6);
		else if (line.startsWith("--- a/")) minusPath = line.slice(6);
		else if (line.startsWith("rename to ")) renameToPath = line.slice(10);
		else if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
		else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
		if (status === "renamed" && renameToPath) filePath = renameToPath;
		else if (status === "deleted" && minusPath) filePath = minusPath;
		else if (plusPath) filePath = plusPath;
		files.push({
			path: filePath,
			status,
			additions,
			deletions,
			patch: fullPatch
		});
	}
	return files;
};
var wsParseGitNameStatusZ = (raw, truncated = false) => {
	const out = new Map();
	if (!raw) return out;
	const tokens = String(raw).split("\0");
	if (tokens.length > 0) tokens.pop();
	if (truncated && tokens.length > 0) tokens.pop();
	let i = 0;
	while (i < tokens.length) {
		const code = tokens[i] ?? "";
		i += 1;
		if (!code) continue;
		if (code.startsWith("R") || code.startsWith("C")) {
			const oldPath = tokens[i];
			const newPath = tokens[i + 1];
			i += 2;
			if (oldPath !== void 0 && newPath) out.set(newPath, code.startsWith("R") ? "renamed" : "added");
		} else {
			const filePath = tokens[i];
			i += 1;
			if (filePath) {
				if (code === "A") out.set(filePath, "added");
				else if (code === "D") out.set(filePath, "deleted");
				else out.set(filePath, "modified");
			}
		}
	}
	return out;
};
var wsParseGitNumstatZ = (raw, { truncated = false, statusByPath = null } = {}) => {
	const out = [];
	if (!raw) return out;
	const tokens = String(raw).split("\0");
	if (tokens.length > 0) tokens.pop();
	if (truncated && tokens.length > 0) tokens.pop();
	let i = 0;
	while (i < tokens.length) {
		const token = tokens[i] ?? "";
		i += 1;
		const firstTab = token.indexOf("	");
		if (firstTab < 0) continue;
		const secondTab = token.indexOf("	", firstTab + 1);
		if (secondTab < 0) continue;
		const addRaw = token.slice(0, firstTab);
		const delRaw = token.slice(firstTab + 1, secondTab);
		const rest = token.slice(secondTab + 1);
		const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0;
		const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0;
		if (rest.length > 0) {
			const status = statusByPath?.get(rest) ?? "modified";
			out.push({
				path: rest,
				status,
				additions,
				deletions
			});
		} else {
			const oldPath = tokens[i];
			const newPath = tokens[i + 1];
			i += 2;
			if (oldPath !== void 0 && newPath) {
				const status = statusByPath?.get(newPath) ?? "renamed";
				out.push({
					path: newPath,
					status,
					additions,
					deletions
				});
			}
		}
	}
	return out;
};
var wsBuildSyntheticUntrackedPatch = (relPath, content, truncated = false) => {
	const normalized = content.replace(/\r\n/g, "\n");
	if (normalized.length === 0) return {
		additions: 0,
		patch: [
			`diff --git a/${relPath} b/${relPath}`,
			"new file mode 100644",
			"--- /dev/null",
			`+++ b/${relPath}`
		].join("\n")
	};
	const hasTrailingNewline = normalized.endsWith("\n");
	const rawLines = hasTrailingNewline ? normalized.slice(0, -1).split("\n") : normalized.split("\n");
	const header = [
		`diff --git a/${relPath} b/${relPath}`,
		"new file mode 100644",
		"--- /dev/null",
		`+++ b/${relPath}`,
		`@@ -0,0 +1,${rawLines.length} @@`
	];
	const body = rawLines.map((line) => `+${line}`);
	if (!hasTrailingNewline && !truncated) body.push("\\ No newline at end of file");
	return {
		additions: rawLines.length,
		patch: [...header, ...body].join("\n")
	};
};
var wsBuildBinaryUntrackedPatch = (relPath) => [
	`diff --git a/${relPath} b/${relPath}`,
	"new file mode 100644",
	`Binary files /dev/null and b/${relPath} differ`
].join("\n");
var wsPrefixDiffPatch = (repoDir, patch) => {
	if (!repoDir) return patch;
	const prefix = `${repoDir}/`;
	return patch.split("\n").map((line) => {
		if (line.startsWith("diff --git a/")) {
			const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
			return m && m[1] !== void 0 && m[2] !== void 0 ? `diff --git a/${prefix}${m[1]} b/${prefix}${m[2]}` : line;
		}
		if (line.startsWith("--- a/")) return `--- a/${prefix}${line.slice(6)}`;
		if (line.startsWith("+++ b/")) return `+++ b/${prefix}${line.slice(6)}`;
		if (line.startsWith("rename from ")) return `rename from ${prefix}${line.slice(12)}`;
		if (line.startsWith("rename to ")) return `rename to ${prefix}${line.slice(10)}`;
		if (line.startsWith("Binary files ")) {
			const m = /^Binary files (\/dev\/null|a\/.+?) and (\/dev\/null|b\/.+?) differ$/.exec(line);
			if (m && m[1] !== void 0 && m[2] !== void 0) return `Binary files ${m[1].startsWith("a/") ? `a/${prefix}${m[1].slice(2)}` : m[1]} and ${m[2].startsWith("b/") ? `b/${prefix}${m[2].slice(2)}` : m[2]} differ`;
		}
		return line;
	}).join("\n");
};
var wsGitEnv = () => buildSanitizedDesktopChildEnv(process.env, {
	GIT_TERMINAL_PROMPT: "0",
	GIT_ASKPASS: "",
	GCM_INTERACTIVE: "never",
	SSH_ASKPASS: "",
	SSH_ASKPASS_REQUIRE: "never",
	SSH_CONNECTION: "1"
});
var wsRunGitEffect = (cwd, args, opts = {}) => callback((resume) => {
	let settled = false;
	const child = execFile("git", [...args], {
		cwd,
		timeout: opts.timeoutMs ?? WS_GIT_TIMEOUT_MS,
		maxBuffer: WS_GIT_MAX_BUFFER_BYTES,
		env: opts.env ?? wsGitEnv()
	}, (err, stdout, stderr) => {
		if (settled) return;
		settled = true;
		const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
		const errOut = typeof stderr === "string" ? stderr : String(stderr ?? "");
		if (err) resume(succeed$1({
			ok: false,
			stdout: out,
			stderr: errOut || err.message,
			exitCode: 1
		}));
		else resume(succeed$1({
			ok: true,
			stdout: out,
			stderr: errOut,
			exitCode: 0
		}));
	});
	return sync(() => {
		settled = true;
	}).pipe(andThen(try_({
		try: () => {
			child.kill("SIGTERM");
		},
		catch: (err) => err instanceof Error ? err.message : String(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] wsRunGit interrupt kill ignored: ${reason}`)))));
});
var wsRunGit = (cwd, args, opts = {}) => desktopBridgeRuntime.runPromise(wsRunGitEffect(cwd, args, opts));
var wsIsValidCheckpointSeg = (raw) => typeof raw === "string" && WS_CHECKPOINT_SEG_RE.test(raw) && !raw.includes("..") && !raw.endsWith(".") && !raw.endsWith(".lock");
var wsBuildCheckpointRef = (threadId, turnId) => wsIsValidSessionId(threadId) && wsIsValidCheckpointSeg(turnId) ? `${WS_CHECKPOINT_REF_PREFIX}${threadId}/${turnId}` : null;
var wsParseCheckpointRef = (ref) => {
	if (typeof ref !== "string" || !ref.startsWith(WS_CHECKPOINT_REF_PREFIX)) return null;
	const parts = ref.slice(28).split("/");
	if (parts.length !== 2) return null;
	const [partThreadId, partTurnId] = parts;
	if (!wsIsValidSessionId(partThreadId) || !wsIsValidCheckpointSeg(partTurnId)) return null;
	return {
		threadId: partThreadId,
		turnId: partTurnId
	};
};
var wsIsValidGitBranchOrRef = (raw) => {
	if (typeof raw !== "string" || raw !== raw.trim()) return false;
	if (raw === "HEAD") return true;
	if (raw.startsWith(WS_CHECKPOINT_REF_PREFIX)) return wsParseCheckpointRef(raw) !== null;
	if (!WS_BRANCH_REF_RE.test(raw)) return false;
	if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false;
	if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false;
	for (const part of raw.split("/")) if (!part || part.startsWith(".") || part.startsWith("-") || part.endsWith(".lock")) return false;
	return true;
};
var wsRunGitStreamingEffect = (cwd, args, opts = {}) => gen(function* () {
	const child = spawn("git", [...args], {
		cwd,
		env: opts.env ?? wsGitEnv(),
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	});
	const lines = [];
	const stdoutChunks = [];
	const stderrChunks = [];
	let stdoutBuf = "";
	let stderrBuf = "";
	let timedOut = false;
	const killChildSafeEffect = (sig) => try_({
		try: () => {
			child.kill(sig);
		},
		catch: (err) => err instanceof Error ? err.message : String(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] wsRunGitStreaming kill(${sig}) ignored: ${reason}`)));
	const pushLine = (stream, rawText) => {
		const text = String(rawText || "").replace(/\r$/, "");
		if (!text) return;
		const hookName = /\b(pre-commit|prepare-commit-msg|commit-msg|post-commit|pre-push|pre-rebase|husky)\b/i.exec(text)?.[1]?.toLowerCase() ?? opts.defaultHookName;
		if (lines.length < 300) lines.push({
			stream,
			text,
			...hookName ? { hookName } : {},
			timestampMs: Date.now()
		});
	};
	const drain = (stream, incoming, buf) => {
		const parts = (buf + incoming).split("\n");
		const rem = parts.pop() ?? "";
		for (const p of parts) pushLine(stream, p);
		return rem;
	};
	const timeoutFiber = yield* forkChild(sleep(millis(Math.max(1, opts.timeoutMs ?? 6e4))).pipe(andThen(sync(() => {
		timedOut = true;
	})), andThen(killChildSafeEffect("SIGTERM"))));
	return yield* callback((resume) => {
		let settled = false;
		const cleanup = () => {
			child.stdout.off("data", onStdout);
			child.stderr.off("data", onStderr);
			child.off("error", onError);
			child.off("close", onClose);
		};
		const finish = (code) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (stdoutBuf) pushLine("stdout", stdoutBuf);
			if (stderrBuf) pushLine("stderr", stderrBuf);
			resume(succeed$1({
				ok: !timedOut && code === 0,
				exitCode: timedOut ? 124 : code,
				stdout: stdoutChunks.join(""),
				stderr: timedOut ? `${stderrChunks.join("")}\nGit command timed out.` : stderrChunks.join(""),
				lines
			}));
		};
		const onStdout = (chunk) => {
			const s = chunk.toString("utf8");
			stdoutChunks.push(s);
			stdoutBuf = drain("stdout", s, stdoutBuf);
		};
		const onStderr = (chunk) => {
			const s = chunk.toString("utf8");
			stderrChunks.push(s);
			stderrBuf = drain("stderr", s, stderrBuf);
		};
		const onError = (err) => {
			pushLine("stderr", err.message);
			finish(1);
		};
		const onClose = (code, signal) => {
			finish(signal !== null ? 1 : code ?? 1);
		};
		child.stdout.on("data", onStdout);
		child.stderr.on("data", onStderr);
		child.on("error", onError);
		child.on("close", onClose);
		return sync(() => {
			settled = true;
			cleanup();
		}).pipe(andThen(killChildSafeEffect("SIGTERM")));
	}).pipe(ensuring$2(interrupt(timeoutFiber)));
});
var wsRunGitStreaming = (cwd, args, opts = {}) => desktopBridgeRuntime.runPromise(wsRunGitStreamingEffect(cwd, args, opts));
var wsGetHeadAndBranch = async (realRepoRoot) => {
	const symBranch = await wsRunGit(realRepoRoot, [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD"
	]);
	let branch = symBranch.ok ? symBranch.stdout.trim() : "";
	if (!branch) {
		const revBranch = await wsRunGit(realRepoRoot, [
			"rev-parse",
			"--abbrev-ref",
			"HEAD"
		]);
		branch = revBranch.ok ? revBranch.stdout.trim() : "";
	}
	const headRes = await wsRunGit(realRepoRoot, [
		"rev-parse",
		"--verify",
		"--quiet",
		"HEAD"
	]);
	const hasHead = headRes.ok && headRes.stdout.trim().length > 0;
	return {
		branch,
		headSha: hasHead ? headRes.stdout.trim() : "",
		hasHead
	};
};
var wsListRepoCommits = async (realRepoRoot, limit = 100) => {
	const res = await wsRunGit(realRepoRoot, [
		"-c",
		"core.quotepath=false",
		"log",
		"-n",
		String(Math.max(1, Math.min(100, limit))),
		"--format=%H%x1f%h%x1f%s%x1f%an%x1f%at"
	]);
	if (!res.ok || !res.stdout.trim()) return [];
	const commits = [];
	for (const line of res.stdout.split("\n")) {
		if (!line.trim()) continue;
		const parts = line.split("");
		const sha = (parts[0] || "").trim();
		if (!sha) continue;
		commits.push({
			sha,
			shortSha: (parts[1] || sha.slice(0, 7)).trim(),
			subject: (parts[2] || "").trim(),
			authorName: (parts[3] || "").trim(),
			authoredAtMs: (Number.parseInt(parts[4] || "0", 10) || 0) * 1e3
		});
	}
	return commits;
};
var wsDetectBaseRefs = async (realRepoRoot) => {
	const candidates = [];
	const seen = new Set();
	const push = (r) => {
		const c = String(r || "").trim();
		if (c && !seen.has(c)) {
			seen.add(c);
			candidates.push(c);
		}
	};
	let defaultBranch = "";
	const originHead = await wsRunGit(realRepoRoot, [
		"symbolic-ref",
		"--quiet",
		"--short",
		"refs/remotes/origin/HEAD"
	]);
	if (originHead.ok && originHead.stdout.trim()) {
		const full = originHead.stdout.trim();
		push(full);
		defaultBranch = full.startsWith("origin/") ? full.slice(7) : full;
		push(defaultBranch);
	}
	for (const probe of [
		"origin/main",
		"main",
		"origin/master",
		"master",
		"origin/develop",
		"develop"
	]) if ((await wsRunGit(realRepoRoot, [
		"rev-parse",
		"--verify",
		"--quiet",
		`${probe}^{commit}`
	])).ok) {
		push(probe);
		if (!defaultBranch) defaultBranch = probe.startsWith("origin/") ? probe.slice(7) : probe;
	}
	const refs = await wsRunGit(realRepoRoot, [
		"for-each-ref",
		"--count=20",
		"--sort=-committerdate",
		"--format=%(refname:short)",
		"refs/heads",
		"refs/remotes/origin"
	]);
	if (refs.ok) for (const line of refs.stdout.split("\n")) {
		const r = line.trim();
		if (!r || r === "origin/HEAD" || r === "origin") continue;
		push(r);
	}
	if (!defaultBranch) defaultBranch = (await wsGetHeadAndBranch(realRepoRoot)).branch || "main";
	return {
		defaultBranch,
		availableBaseRefs: candidates.slice(0, 20)
	};
};
var wsCaptureGitCheckpointAtRoot = async (realRoot, { threadId, turnId, isBaseline = false }) => {
	const effectiveTurnId = isBaseline ? WS_CHECKPOINT_BASELINE_TURN : turnId;
	const ref = wsBuildCheckpointRef(threadId, effectiveTurnId);
	if (!ref) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Invalid threadId or turnId for checkpoint."
	};
	const baselineRef = wsBuildCheckpointRef(threadId, WS_CHECKPOINT_BASELINE_TURN);
	const repoDirs = await wsDiscoverGitRepos(realRoot);
	const capturedAtMs = Date.now();
	if (repoDirs.length === 0) return {
		ok: true,
		action: "checkpoint_capture",
		data: {
			threadId,
			turnId: effectiveTurnId,
			ref,
			...!isBaseline && baselineRef ? { baselineRef } : {},
			capturedAtMs,
			status: "missing",
			source: "desktop_host",
			repos: []
		}
	};
	const repos = [];
	for (const repoDir of repoDirs) {
		const repoPath = repoDir ? nodePath.join(realRoot, repoDir) : realRoot;
		let realRepoRoot;
		try {
			realRepoRoot = await fs.promises.realpath(repoPath);
		} catch {
			continue;
		}
		if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue;
		const { branch, headSha, hasHead } = await wsGetHeadAndBranch(realRepoRoot);
		const tmpIndex = nodePath.join(os.tmpdir(), `oa-dckpt-${randomBytes(10).toString("hex")}.idx`);
		const idxEnv = buildSanitizedDesktopChildEnv(process.env, {
			GIT_TERMINAL_PROMPT: "0",
			GIT_ASKPASS: "",
			GCM_INTERACTIVE: "never",
			SSH_CONNECTION: "1",
			GIT_AUTHOR_NAME: "OpenAgents Checkpoint",
			GIT_AUTHOR_EMAIL: "checkpoint@openagents.com",
			GIT_COMMITTER_NAME: "OpenAgents Checkpoint",
			GIT_COMMITTER_EMAIL: "checkpoint@openagents.com",
			GIT_INDEX_FILE: tmpIndex
		});
		try {
			if (!(await wsRunGit(realRepoRoot, [
				"-c",
				"core.fsmonitor=false",
				"add",
				"-A"
			], { env: idxEnv })).ok) continue;
			const treeRes = await wsRunGit(realRepoRoot, ["write-tree"], { env: idxEnv });
			if (!treeRes.ok || !treeRes.stdout.trim()) continue;
			const treeSha = treeRes.stdout.trim();
			const commitArgs = hasHead ? [
				"commit-tree",
				treeSha,
				"-p",
				headSha,
				"-m",
				`OpenAgents checkpoint ${threadId}/${effectiveTurnId}`
			] : [
				"commit-tree",
				treeSha,
				"-m",
				`OpenAgents checkpoint ${threadId}/${effectiveTurnId}`
			];
			const commitRes = await wsRunGit(realRepoRoot, commitArgs, { env: idxEnv });
			if (!commitRes.ok || !commitRes.stdout.trim()) continue;
			const commitSha = commitRes.stdout.trim();
			if (!(await wsRunGit(realRepoRoot, [
				"update-ref",
				ref,
				commitSha
			])).ok) continue;
			let statBase = hasHead ? headSha : WS_GIT_EMPTY_TREE_HASH;
			let repoBaselineRef;
			if (!isBaseline && baselineRef) {
				if ((await wsRunGit(realRepoRoot, [
					"rev-parse",
					"--verify",
					"--quiet",
					`${baselineRef}^{commit}`
				])).ok) {
					statBase = baselineRef;
					repoBaselineRef = baselineRef;
				}
			}
			const numstat = await wsRunGit(realRepoRoot, [
				"-c",
				"core.quotepath=false",
				"-c",
				"core.fsmonitor=false",
				"diff",
				"--numstat",
				"-z",
				statBase,
				commitSha,
				"--"
			]);
			const entries = numstat.ok ? wsParseGitNumstatZ(numstat.stdout) : [];
			let additions = 0;
			let deletions = 0;
			for (const e of entries) {
				additions += e.additions;
				deletions += e.deletions;
			}
			repos.push({
				dir: repoDir || ".",
				ref,
				commitSha,
				headSha,
				branch,
				...repoBaselineRef ? { baselineRef: repoBaselineRef } : {},
				fileCount: entries.length,
				additions,
				deletions
			});
		} finally {
			await fs.promises.rm(tmpIndex, { force: true }).catch(() => void 0);
		}
	}
	return {
		ok: true,
		action: "checkpoint_capture",
		data: {
			threadId,
			turnId: effectiveTurnId,
			ref,
			...!isBaseline && baselineRef ? { baselineRef } : {},
			capturedAtMs,
			status: repos.length > 0 ? "ready" : "missing",
			source: "desktop_host",
			repos
		}
	};
};
var wsListGitCheckpointsAtRoot = async (realRoot, threadId) => {
	const repoDirs = await wsDiscoverGitRepos(realRoot);
	if (repoDirs.length === 0) return [];
	const prefix = `${WS_CHECKPOINT_REF_PREFIX}${threadId}/`;
	const byRef = new Map();
	for (const repoDir of repoDirs) {
		const repoPath = repoDir ? nodePath.join(realRoot, repoDir) : realRoot;
		let realRepoRoot;
		try {
			realRepoRoot = await fs.promises.realpath(repoPath);
		} catch {
			continue;
		}
		if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue;
		const { branch, headSha } = await wsGetHeadAndBranch(realRepoRoot);
		const listRes = await wsRunGit(realRepoRoot, [
			"for-each-ref",
			"--sort=committerdate",
			"--format=%(refname)%09%(objectname)%09%(committerdate:unix)",
			prefix
		]);
		if (!listRes.ok || !listRes.stdout.trim()) continue;
		for (const line of listRes.stdout.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const [refName, commitSha, unixStr] = trimmed.split("	");
			if (!refName || !commitSha) continue;
			const parsed = wsParseCheckpointRef(refName);
			if (!parsed || parsed.threadId !== threadId) continue;
			const tsMs = (Number.parseInt(unixStr || "0", 10) || 0) * 1e3;
			let bucket = byRef.get(refName);
			if (!bucket) {
				bucket = {
					turnId: parsed.turnId,
					capturedAtMs: tsMs,
					repos: []
				};
				byRef.set(refName, bucket);
			}
			if (tsMs > bucket.capturedAtMs) bucket.capturedAtMs = tsMs;
			bucket.repos.push({
				dir: repoDir || ".",
				ref: refName,
				commitSha,
				headSha,
				branch
			});
		}
	}
	const sorted = Array.from(byRef.entries()).sort((a, b) => {
		if (a[1].turnId === "baseline") return -1;
		if (b[1].turnId === "baseline") return 1;
		return a[1].capturedAtMs - b[1].capturedAtMs;
	});
	const baseRef = wsBuildCheckpointRef(threadId, WS_CHECKPOINT_BASELINE_TURN);
	const hasBase = baseRef ? byRef.has(baseRef) : false;
	let ord = 0;
	return sorted.map(([ref, item]) => {
		const isBase = item.turnId === WS_CHECKPOINT_BASELINE_TURN;
		const first = item.repos[0];
		return {
			turnId: item.turnId,
			ordinal: isBase ? 0 : ++ord,
			ref,
			...hasBase && !isBase && baseRef ? { baselineRef: baseRef } : {},
			status: "ready",
			capturedAtMs: item.capturedAtMs,
			...first?.branch ? { branch: first.branch } : {},
			...first?.headSha ? { headSha: first.headSha } : {},
			repos: item.repos
		};
	});
};
var wsGetGitStatusAtRoot = async (realRoot, repoDir) => {
	const allRepoDirs = await wsDiscoverGitRepos(realRoot);
	if (allRepoDirs.length === 0) return {
		cwd: realRoot,
		isGitRepo: false,
		branch: "",
		defaultBranch: "main",
		ahead: 0,
		behind: 0,
		aheadOfDefault: 0,
		clean: true,
		hasWorkingTreeChanges: false,
		hasPrimaryRemote: false,
		isDefaultBranch: false,
		isWorktree: false,
		branches: [],
		repos: [],
		source: "desktop_host"
	};
	let targetDir = allRepoDirs[0] ?? "";
	if (repoDir && repoDir.trim() && repoDir.trim() !== ".") {
		const v = wsValidateRelativePath(repoDir, { allowEmpty: false });
		if (v.ok && allRepoDirs.includes(v.path)) targetDir = v.path;
	}
	const repoPath = targetDir ? nodePath.join(realRoot, targetDir) : realRoot;
	const realRepoRoot = await fs.promises.realpath(repoPath);
	const { branch, hasHead } = await wsGetHeadAndBranch(realRepoRoot);
	const { defaultBranch } = await wsDetectBaseRefs(realRepoRoot);
	const stRes = await wsRunGit(realRepoRoot, [
		"-c",
		"core.quotepath=false",
		"status",
		"--porcelain"
	]);
	const hasWorkingTreeChanges = stRes.ok && stRes.stdout.split("\n").some((l) => l.trim().length > 0);
	const upRes = await wsRunGit(realRepoRoot, [
		"rev-parse",
		"--abbrev-ref",
		"--symbolic-full-name",
		"@{upstream}"
	]);
	const upstream = upRes.ok && upRes.stdout.trim() ? upRes.stdout.trim() : void 0;
	let ahead = 0;
	let behind = 0;
	if (upstream && hasHead) {
		const ab = await wsRunGit(realRepoRoot, [
			"rev-list",
			"--left-right",
			"--count",
			`${upstream}...HEAD`
		]);
		if (ab.ok) {
			const parts = ab.stdout.trim().split(/\s+/);
			behind = Number.parseInt(parts[0] || "0", 10) || 0;
			ahead = Number.parseInt(parts[1] || "0", 10) || 0;
		}
	}
	let aheadOfDefault = 0;
	if (hasHead && defaultBranch && branch !== defaultBranch) {
		const baseProbe = (await wsRunGit(realRepoRoot, [
			"rev-parse",
			"--verify",
			"--quiet",
			`origin/${defaultBranch}^{commit}`
		])).ok ? `origin/${defaultBranch}` : (await wsRunGit(realRepoRoot, [
			"rev-parse",
			"--verify",
			"--quiet",
			`${defaultBranch}^{commit}`
		])).ok ? defaultBranch : "";
		if (baseProbe) {
			const cnt = await wsRunGit(realRepoRoot, [
				"rev-list",
				"--count",
				`${baseProbe}..HEAD`
			]);
			if (cnt.ok) aheadOfDefault = Number.parseInt(cnt.stdout.trim(), 10) || 0;
		}
	}
	const remRes = await wsRunGit(realRepoRoot, ["remote"]);
	const remotes = remRes.ok ? remRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];
	const gitEntry = await wsLstatSafe(nodePath.join(realRepoRoot, ".git"));
	const isWorktree = gitEntry !== null && gitEntry.isFile();
	const branches = [];
	const seen = new Set();
	const refRes = await wsRunGit(realRepoRoot, [
		"for-each-ref",
		"--sort=-committerdate",
		"--format=%(refname:short)%x1f%(refname)%x1f%(HEAD)%x1f%(upstream:short)",
		"refs/heads",
		"refs/remotes"
	]);
	if (refRes.ok) for (const line of refRes.stdout.split("\n")) {
		if (!line.trim()) continue;
		const [shortName, fullName, headMark, up] = line.split("");
		const name = (shortName || "").trim();
		if (!name || name === "origin/HEAD" || name.endsWith("/HEAD") || seen.has(name)) continue;
		seen.add(name);
		const isRemote = (fullName || "").startsWith("refs/remotes/");
		branches.push({
			name,
			current: headMark?.trim() === "*" || !isRemote && name === branch,
			isRemote,
			isDefault: name === defaultBranch || name === `origin/${defaultBranch}`,
			...up && up.trim() ? { upstream: up.trim() } : {}
		});
	}
	const repoSummaries = [];
	for (const dir of allRepoDirs) {
		const rPath = dir ? nodePath.join(realRoot, dir) : realRoot;
		const rReal = await fs.promises.realpath(rPath).catch(() => null);
		if (!rReal || !wsIsInsideRealRoot(realRoot, rReal, { allowEqual: dir === "" })) continue;
		const info = await wsGetHeadAndBranch(rReal);
		const st = await wsRunGit(rReal, ["status", "--porcelain"]);
		const count = st.ok ? st.stdout.split("\n").filter((l) => l.trim().length > 0).length : 0;
		repoSummaries.push({
			dir: dir || ".",
			branch: info.branch,
			clean: count === 0,
			fileCount: count
		});
	}
	return {
		cwd: realRepoRoot,
		isGitRepo: true,
		branch,
		defaultBranch,
		...upstream ? { upstream } : {},
		ahead,
		behind,
		aheadOfDefault,
		clean: !hasWorkingTreeChanges,
		hasWorkingTreeChanges,
		hasPrimaryRemote: remotes.includes("origin") || remotes.length > 0,
		isDefaultBranch: branch === defaultBranch,
		isWorktree,
		...isWorktree ? { worktreePath: realRepoRoot } : {},
		openPrState: "none",
		branches,
		repos: repoSummaries,
		source: "desktop_host"
	};
};
var wsRunGitBoundedEffect = (cwd, args, maxCaptureBytes) => gen(function* () {
	const runFork = runForkWith(yield* context());
	const child = spawn("git", [...args], {
		cwd,
		env: wsGitEnv(),
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	});
	const chunks = [];
	let capturedBytes = 0;
	let overflowed = false;
	let timedOut = false;
	let killFiber = null;
	const killChildSafeEffect = (sig) => try_({
		try: () => {
			child.kill(sig);
		},
		catch: (err) => err instanceof Error ? err.message : String(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] wsRunGitBounded kill(${sig}) ignored: ${reason}`)));
	const terminateChild = () => {
		if (killFiber !== null) return;
		killFiber = runFork(killChildSafeEffect("SIGTERM").pipe(andThen(sleep(millis(500))), andThen(killChildSafeEffect("SIGKILL"))));
	};
	let timeoutFinish = null;
	const timeoutFiber = yield* forkChild(sleep(millis(WS_GIT_TIMEOUT_MS)).pipe(andThen(sync(() => {
		timedOut = true;
		terminateChild();
		timeoutFinish?.();
	}))));
	return yield* callback((resume) => {
		let settled = false;
		const onIgnoreStreamError = () => void 0;
		const cleanup = () => {
			timeoutFinish = null;
			child.stdout.off("error", onIgnoreStreamError);
			child.stderr.off("error", onIgnoreStreamError);
			child.stdout.off("data", onStdout);
			child.off("error", onError);
			child.off("close", onClose);
		};
		const finish = (res) => {
			if (settled) return;
			settled = true;
			cleanup();
			resume(succeed$1(res));
		};
		timeoutFinish = () => finish({
			ok: false,
			stdout: "",
			overflowed: false
		});
		const onStdout = (chunk) => {
			if (settled || overflowed) return;
			const remaining = maxCaptureBytes - capturedBytes;
			if (chunk.length <= remaining) {
				chunks.push(chunk);
				capturedBytes += chunk.length;
			} else {
				if (remaining > 0) {
					chunks.push(chunk.subarray(0, remaining));
					capturedBytes += remaining;
				}
				overflowed = true;
				child.stdout.destroy();
				terminateChild();
			}
		};
		const onError = () => {
			finish({
				ok: false,
				stdout: "",
				overflowed: false
			});
		};
		const onClose = (code, signal) => {
			if (timedOut) {
				finish({
					ok: false,
					stdout: "",
					overflowed: false
				});
				return;
			}
			const buf = chunks.length > 0 ? Buffer.concat(chunks, capturedBytes) : Buffer.alloc(0);
			const stdout = new TextDecoder("utf-8").decode(buf, { stream: overflowed });
			if (overflowed) {
				finish({
					ok: true,
					stdout,
					overflowed: true
				});
				return;
			}
			finish({
				ok: code === 0 && signal === null,
				stdout,
				overflowed: false
			});
		};
		child.stdout.on("error", onIgnoreStreamError);
		child.stderr.on("error", onIgnoreStreamError);
		child.stderr.resume();
		child.stdout.on("data", onStdout);
		child.on("error", onError);
		child.on("close", onClose);
		return sync(() => {
			settled = true;
			cleanup();
			child.stdout.destroy();
			terminateChild();
		});
	}).pipe(ensuring$2(interrupt(timeoutFiber).pipe(andThen(suspend$2(() => killFiber !== null ? interrupt(killFiber) : void_)))));
});
var wsRunGitBounded = (cwd, args, maxCaptureBytes) => desktopBridgeRuntime.runPromise(wsRunGitBoundedEffect(cwd, args, maxCaptureBytes));
// src/standalone/desktop-host-bridge/workspace-fs.ts
var WS_MAX_SYMLINK_EXPANSIONS = 32;
var WS_MAX_SYMLINK_WALK_STEPS = 512;
var wsSplitSymlinkTargetSegments = (target) => {
	return (nodePath.sep === "\\" ? target.split(/[\\/]+/) : target.split("/")).filter((s) => s.length > 0 && s !== ".");
};
var wsInspectMissingPathForSymlinkEscape = async (realRoot, relPath) => {
	if (!relPath) return null;
	const rootPrefix = nodePath.parse(realRoot).root;
	const queue = relPath.split("/").filter((s) => s.length > 0 && s !== ".");
	let cur = realRoot;
	let existsOnDisk = true;
	let expansions = 0;
	let steps = 0;
	while (queue.length > 0) {
		steps += 1;
		if (steps > WS_MAX_SYMLINK_WALK_STEPS) return {
			ok: false,
			status: 403,
			code: "symlink_escape",
			error: "Symlink loop detected"
		};
		const seg = queue.shift();
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink escapes workspace root"
			};
			cur = nodePath.dirname(cur);
			if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink escapes workspace root"
			};
			continue;
		}
		const next = nodePath.join(cur, seg);
		const inRoot = wsIsInsideRealRoot(realRoot, next, { allowEqual: true });
		const isRootAncestor = !inRoot && wsIsInsideRealRoot(next, realRoot, { allowEqual: false });
		if (inRoot && wsIsInsideRealRoot(realRoot, next, { allowEqual: false }) && wsIsGitMetadataName(seg)) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Access to .git metadata is forbidden"
		};
		if (!existsOnDisk) {
			if (!inRoot) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink escapes workspace root"
			};
			cur = next;
			continue;
		}
		const lst = await wsLstatSafe(next);
		if (lst === null) {
			if (!inRoot) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink escapes workspace root"
			};
			existsOnDisk = false;
			cur = next;
			continue;
		}
		if (lst.isSymbolicLink()) {
			expansions += 1;
			if (expansions > WS_MAX_SYMLINK_EXPANSIONS) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink loop detected"
			};
			let target;
			try {
				target = await fs.promises.readlink(next);
			} catch {
				return {
					ok: false,
					status: 403,
					code: "symlink_escape",
					error: "Symlink escapes workspace root"
				};
			}
			if (nodePath.isAbsolute(target)) {
				const targetRoot = nodePath.parse(target).root;
				if (targetRoot.toLowerCase() !== rootPrefix.toLowerCase()) return {
					ok: false,
					status: 403,
					code: "symlink_escape",
					error: "Symlink escapes workspace root"
				};
				cur = targetRoot;
				queue.unshift(...wsSplitSymlinkTargetSegments(target.slice(targetRoot.length)));
			} else queue.unshift(...wsSplitSymlinkTargetSegments(target));
			continue;
		}
		if (!inRoot && !isRootAncestor) return {
			ok: false,
			status: 403,
			code: "symlink_escape",
			error: "Symlink escapes workspace root"
		};
		if (lst.isDirectory()) cur = next;
		else {
			if (!inRoot) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink escapes workspace root"
			};
			existsOnDisk = false;
			cur = next;
		}
	}
	if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) return {
		ok: false,
		status: 403,
		code: "symlink_escape",
		error: "Symlink escapes workspace root"
	};
	return null;
};
var wsHasIncompleteOverflowHeader = (file) => {
	if (file.path === "unknown") return true;
	const lines = String(file.patch || "").split("\n");
	if (lines.some((line) => line.startsWith("@@ ") || line.startsWith("Binary files ") || line === "GIT binary patch")) return false;
	const lastLine = lines[lines.length - 1] ?? "";
	return lastLine.startsWith("diff --git ") || lastLine.startsWith("--- ") || lastLine.startsWith("+++ ") || lastLine.startsWith("rename from ") || lastLine.startsWith("rename to ");
};
var wsResolveSafePath = async (realRoot, relInput, { allowEmpty = false } = {}) => {
	const validated = wsValidateRelativePath(relInput, { allowEmpty });
	if (!validated.ok) return validated;
	const candidate = validated.path.length > 0 ? nodePath.resolve(realRoot, validated.path) : realRoot;
	if (!wsIsInsideRealRoot(realRoot, candidate, { allowEqual: allowEmpty })) return {
		ok: false,
		status: 403,
		code: "path_forbidden",
		error: "Path escapes workspace root"
	};
	let resolved;
	try {
		resolved = await fs.promises.realpath(candidate);
	} catch (err) {
		if (errCode(err) === "ELOOP") return {
			ok: false,
			status: 403,
			code: "symlink_escape",
			error: "Symlink loop detected"
		};
		const ancestorErr = await wsInspectMissingPathForSymlinkEscape(realRoot, validated.path);
		if (ancestorErr) return ancestorErr;
		return {
			ok: false,
			status: 404,
			code: "not_found",
			error: `Path not found: ${validated.path || "."}`
		};
	}
	if (!wsIsInsideRealRoot(realRoot, resolved, { allowEqual: allowEmpty })) return {
		ok: false,
		status: 403,
		code: "symlink_escape",
		error: "Symlink escapes workspace root"
	};
	const rel = nodePath.relative(realRoot, resolved).split(nodePath.sep).join("/");
	if (wsHasGitMetadataSegment(rel)) return {
		ok: false,
		status: 403,
		code: "path_forbidden",
		error: "Access to .git metadata is forbidden"
	};
	return {
		ok: true,
		abs: resolved,
		rel
	};
};
var wsReadBoundedTextFile = async (absPath, maxBytes) => {
	const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
	let handle = null;
	try {
		try {
			handle = await fs.promises.open(absPath, openFlags);
		} catch (err) {
			const code = errCode(err);
			if (code === "EISDIR" || code === "ENXIO" || code === "EOPNOTSUPP" || code === "ENODEV") return {
				ok: false,
				status: 400,
				code: "not_a_file",
				error: "Path is not a file"
			};
			if (code === "ELOOP") return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink loop detected"
			};
			if (code === "ENOENT") return {
				ok: false,
				status: 404,
				code: "not_found",
				error: "File not found"
			};
			return {
				ok: false,
				status: 403,
				code: "forbidden",
				error: "Failed to open file"
			};
		}
		const st = await handle.stat();
		if (!st.isFile()) return {
			ok: false,
			status: 400,
			code: "not_a_file",
			error: "Path is not a file"
		};
		const bytes = st.size;
		const toRead = Math.min(bytes, maxBytes);
		const buf = Buffer.allocUnsafe(toRead);
		let offset = 0;
		while (offset < toRead) {
			const res = await handle.read(buf, offset, toRead - offset, offset);
			if (res.bytesRead <= 0) break;
			offset += res.bytesRead;
		}
		const slice = buf.subarray(0, offset);
		const truncated = bytes > maxBytes;
		if (slice.includes(0)) return {
			ok: false,
			status: 415,
			code: "binary_file",
			error: "Binary file preview is not supported"
		};
		let content;
		try {
			content = new TextDecoder("utf-8", { fatal: true }).decode(slice, { stream: truncated });
		} catch {
			return {
				ok: false,
				status: 415,
				code: "binary_file",
				error: "Binary file preview is not supported"
			};
		}
		return {
			ok: true,
			content,
			truncated,
			bytes
		};
	} finally {
		if (handle !== null) await handle.close().catch(() => void 0);
	}
};
var resolveDesktopWorkspaceRoot = async (req, { realRoots = [], admittedWorktreeRoots: _admittedWorktreeRoots = [], worktreeOpts = void 0 } = {}) => {
	const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
	if (!wsIsValidSessionId(threadId)) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Invalid threadId"
	};
	const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts);
	const threadDir = nodePath.join(managedWorktreeRoot, threadId);
	const threadLstat = await wsLstatSafe(threadDir);
	if (threadLstat !== null) {
		if (threadLstat.isSymbolicLink()) return {
			ok: false,
			status: 403,
			code: "symlink_escape",
			error: "Worktree directory cannot be a symlink."
		};
		if (!threadLstat.isDirectory()) return {
			ok: false,
			status: 400,
			code: "not_a_directory",
			error: "Worktree path is not a directory."
		};
		const containment = checkManagedWorktreeContainment(threadDir, managedWorktreeRoot, { requireExisting: true });
		if (!containment.ok) return {
			ok: false,
			status: 403,
			code: "symlink_escape",
			error: containment.reason || "Worktree escapes managed worktree root."
		};
		const canonicalThreadDir = containment.canonicalTarget;
		const directGit = await wsLstatSafe(nodePath.join(canonicalThreadDir, ".git"));
		if (directGit !== null && !directGit.isSymbolicLink()) return {
			ok: true,
			realRoot: canonicalThreadDir,
			isIsolatedWorktree: true
		};
		const childRepos = await wsDiscoverGitRepos(canonicalThreadDir);
		const firstChildRepo = childRepos[0];
		if (childRepos.length === 1 && firstChildRepo !== void 0 && firstChildRepo !== "") {
			const singleRepoPath = nodePath.join(canonicalThreadDir, firstChildRepo);
			try {
				const realRepo = await fs.promises.realpath(singleRepoPath);
				if (wsIsInsideRealRoot(canonicalThreadDir, realRepo)) return {
					ok: true,
					realRoot: realRepo,
					isIsolatedWorktree: true
				};
			} catch {}
		}
		return {
			ok: true,
			realRoot: canonicalThreadDir,
			isIsolatedWorktree: true
		};
	}
	const requestedCwd = typeof req.cwd === "string" ? req.cwd.trim() : "";
	if (requestedCwd.length > 0) {
		const check = isRealPathAllowed(requestedCwd, realRoots);
		if (!check.ok) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Requested workspace directory is outside admitted desktop host roots."
		};
		try {
			if (!(await fs.promises.stat(check.realTarget)).isDirectory()) return {
				ok: false,
				status: 400,
				code: "not_a_directory",
				error: "Workspace cwd is not a directory."
			};
			return {
				ok: true,
				realRoot: check.realTarget,
				isIsolatedWorktree: false
			};
		} catch {
			return {
				ok: false,
				status: 404,
				code: "workspace_not_ready",
				error: "Workspace directory not found."
			};
		}
	}
	const singleRoot = realRoots[0];
	if (realRoots.length === 1 && typeof singleRoot === "string" && singleRoot.length > 0) try {
		return {
			ok: true,
			realRoot: await fs.promises.realpath(singleRoot)
		};
	} catch {
		return {
			ok: false,
			status: 404,
			code: "workspace_not_ready",
			error: "Admitted root is unavailable."
		};
	}
	return {
		ok: false,
		status: 404,
		code: "workspace_not_ready",
		error: "No active worktree or workspace directory found for this thread on the desktop host."
	};
};
function wsClampResponseToInlineBudget(response) {
	if (!response || !response.ok) return response;
	const fits = (obj) => Buffer.byteLength(JSON.stringify(obj), "utf8") <= WS_INLINE_JSON_TARGET_BYTES;
	if (fits(response)) return response;
	if (response.action === "file" && response.data && typeof response.data.content === "string") {
		const rawContent = response.data.content;
		const safeSlice = (len) => {
			let end = len;
			if (end > 0) {
				const code = rawContent.charCodeAt(end - 1);
				if (code >= 55296 && code <= 56319) end -= 1;
			}
			return rawContent.slice(0, end);
		};
		let lo = 0;
		let hi = rawContent.length;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if (fits({
				...response,
				data: {
					...response.data,
					content: safeSlice(mid),
					truncated: true
				}
			})) lo = mid;
			else hi = mid - 1;
		}
		return {
			...response,
			data: {
				...response.data,
				content: safeSlice(lo),
				truncated: true
			}
		};
	}
	if (response.action === "tree" && response.data && Array.isArray(response.data.entries)) {
		const allEntries = response.data.entries;
		let lo = 0;
		let hi = allEntries.length;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if (fits({
				...response,
				data: {
					...response.data,
					entries: allEntries.slice(0, mid),
					truncated: true
				}
			})) lo = mid;
			else hi = mid - 1;
		}
		const out = {
			...response,
			data: {
				...response.data,
				entries: allEntries.slice(0, lo),
				truncated: true
			}
		};
		if (fits(out)) return out;
		return {
			...response,
			data: {
				...response.data,
				cwd: "",
				entries: [],
				...Array.isArray(response.data.repos) ? { repos: [] } : {},
				truncated: true
			}
		};
	}
	if (response.action === "diff" && response.data && Array.isArray(response.data.files)) {
		const keptFiles = [];
		const rawParts = [];
		let budgetUsed = 0;
		const patchBudget = Math.floor(WS_INLINE_JSON_TARGET_BYTES * .42);
		for (const file of response.data.files) {
			const patchBytes = Buffer.byteLength(String(file.patch || ""), "utf8");
			if (budgetUsed + patchBytes <= patchBudget) {
				budgetUsed += patchBytes;
				keptFiles.push(file);
				rawParts.push(file.patch);
			} else keptFiles.push({
				...file,
				patch: `diff --git a/${file.path} b/${file.path}\n... (diff omitted: inline relay budget reached)`
			});
		}
		const candidate = {
			...response,
			data: {
				...response.data,
				files: keptFiles,
				rawDiff: rawParts.join("\n"),
				truncated: true
			}
		};
		if (fits(candidate)) return candidate;
		const omittedFiles = keptFiles.map((f) => ({
			...f,
			patch: `diff --git a/${f.path} b/${f.path}\n... (diff omitted: inline relay budget reached)`
		}));
		const omittedCandidate = {
			...response,
			data: {
				...response.data,
				files: omittedFiles,
				rawDiff: "",
				truncated: true
			}
		};
		if (fits(omittedCandidate)) return omittedCandidate;
		let lo = 0;
		let hi = omittedFiles.length;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if (fits({
				...response,
				data: {
					...response.data,
					files: omittedFiles.slice(0, mid),
					rawDiff: "",
					truncated: true
				}
			})) lo = mid;
			else hi = mid - 1;
		}
		const slicedOut = {
			...response,
			data: {
				...response.data,
				files: omittedFiles.slice(0, lo),
				rawDiff: "",
				truncated: true
			}
		};
		if (fits(slicedOut)) return slicedOut;
		return {
			...response,
			data: {
				...response.data,
				cwd: "",
				files: [],
				rawDiff: "",
				repos: [],
				truncated: true
			}
		};
	}
	return response;
}
// src/standalone/desktop-host-bridge/workspace-handler.ts
var SUPPORTED_WORKSPACE_ACTIONS = new Set([
	"tree",
	"file",
	"write_file",
	"diff",
	"git_status",
	"git_action",
	"git_generate_text",
	"checkpoint_capture",
	"checkpoint_list",
	"checkpoint_restore"
]);
var isSupportedWorkspaceAction = (value) => typeof value === "string" && SUPPORTED_WORKSPACE_ACTIONS.has(value);
var handleDesktopWorkspaceRequest = async (req, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0 } = {}) => {
	if (!isObj(req)) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: "Invalid workspace request payload."
	};
	const action = req["action"];
	if (!isSupportedWorkspaceAction(action)) return {
		ok: false,
		status: 400,
		code: "invalid_path",
		error: `Unsupported desktop workspace action: ${String(action ?? "")}`
	};
	let validatedDir = "";
	let validatedPath = "";
	const rawDir = req["dir"];
	const rawPath = req["path"];
	if (action === "tree") {
		const v = wsValidateRelativePath(typeof rawDir === "string" ? rawDir : "", { allowEmpty: true });
		if (!v.ok) return v;
		validatedDir = v.path;
	} else if (action === "file" || action === "write_file") {
		const v = wsValidateRelativePath(typeof rawPath === "string" ? rawPath : "", { allowEmpty: false });
		if (!v.ok) return v;
		validatedPath = v.path;
	}
	const rootRes = await resolveDesktopWorkspaceRoot(req, {
		realRoots,
		admittedWorktreeRoots,
		worktreeOpts
	});
	if (!rootRes.ok) return rootRes;
	const realRoot = rootRes.realRoot;
	const rawThreadId = req["threadId"];
	const threadId = typeof rawThreadId === "string" ? rawThreadId.trim() : "";
	if (action === "tree") {
		const safe = await wsResolveSafePath(realRoot, validatedDir, { allowEmpty: true });
		if (!safe.ok) return safe;
		const st = await fs.promises.stat(safe.abs).catch(() => null);
		if (!st || !st.isDirectory()) return {
			ok: false,
			status: 400,
			code: "not_a_directory",
			error: "Target path is not a directory"
		};
		const dirents = await fs.promises.readdir(safe.abs, { withFileTypes: true });
		const entries = [];
		for (const entry of dirents) {
			if (WS_SKIP_DIRS.has(entry.name) || wsIsGitMetadataName(entry.name) || entry.name.startsWith(".oa-trash-")) continue;
			if (!entry.isDirectory() && !entry.isFile()) continue;
			const entryRel = safe.rel ? `${safe.rel}/${entry.name}` : entry.name;
			let size = 0;
			if (entry.isFile()) {
				const lst = await wsLstatSafe(nodePath.join(safe.abs, entry.name));
				if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue;
				size = lst.size;
			}
			entries.push({
				name: entry.name,
				path: entryRel,
				kind: entry.isDirectory() ? "dir" : "file",
				size
			});
		}
		entries.sort((a, b) => {
			if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
			return a.name.localeCompare(b.name);
		});
		const truncated = entries.length > 200;
		const repos = safe.rel === "" ? (await wsDiscoverGitRepos(realRoot)).filter((r) => r.length > 0) : void 0;
		return wsClampResponseToInlineBudget({
			ok: true,
			action: "tree",
			data: {
				cwd: realRoot,
				dir: safe.rel,
				entries: truncated ? entries.slice(0, 200) : entries,
				...truncated ? { truncated: true } : {},
				...repos !== void 0 ? { repos } : {},
				source: "desktop_host"
			}
		});
	}
	if (action === "file") {
		const safe = await wsResolveSafePath(realRoot, validatedPath, { allowEmpty: false });
		if (!safe.ok) return safe;
		const read = await wsReadBoundedTextFile(safe.abs, WS_MAX_FILE_BYTES);
		if (!read.ok) return read;
		return wsClampResponseToInlineBudget({
			ok: true,
			action: "file",
			data: {
				path: safe.rel,
				content: read.content,
				truncated: read.truncated,
				bytes: read.bytes,
				language: wsInferLanguage(safe.rel),
				source: "desktop_host"
			}
		});
	}
	if (action === "write_file") {
		const rawContent = req["content"];
		if (typeof rawContent !== "string") return {
			ok: false,
			status: 400,
			code: "invalid_path",
			error: "File content must be a string."
		};
		const byteLength = Buffer.byteLength(rawContent, "utf8");
		if (byteLength > 163840) return {
			ok: false,
			status: 413,
			code: "file_too_large",
			error: `File exceeds maximum writable size (${WS_MAX_WRITE_BYTES} bytes).`
		};
		const symErr = await wsInspectMissingPathForSymlinkEscape(realRoot, validatedPath);
		if (symErr) return symErr;
		const candidate = nodePath.resolve(realRoot, validatedPath);
		if (!wsIsInsideRealRoot(realRoot, candidate, { allowEqual: false })) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Path escapes workspace root"
		};
		let realParent;
		try {
			realParent = await fs.promises.realpath(nodePath.dirname(candidate));
		} catch (err) {
			if (errCode(err) === "ELOOP") return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Symlink loop detected"
			};
			return {
				ok: false,
				status: 404,
				code: "not_found",
				error: "Parent directory not found"
			};
		}
		if (!wsIsInsideRealRoot(realRoot, realParent, { allowEqual: true })) return {
			ok: false,
			status: 403,
			code: "symlink_escape",
			error: "Symlink escapes workspace root"
		};
		if (wsHasGitMetadataSegment(nodePath.relative(realRoot, realParent).split(nodePath.sep).join("/"))) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Access to .git metadata is forbidden"
		};
		const baseName = nodePath.basename(validatedPath);
		if (wsIsGitMetadataName(baseName)) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Access to .git metadata is forbidden"
		};
		const absTarget = nodePath.join(realParent, baseName);
		if (!wsIsInsideRealRoot(realRoot, absTarget, { allowEqual: false })) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Path escapes workspace root"
		};
		const existing = await wsLstatSafe(absTarget);
		if (existing !== null) {
			if (existing.isSymbolicLink()) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: "Refusing to write through symbolic link"
			};
			if (!existing.isFile()) return {
				ok: false,
				status: 400,
				code: "not_a_file",
				error: "Target path is not a regular file"
			};
		}
		const tmpPath = nodePath.join(realParent, `.oa-edit-${randomBytes(8).toString("hex")}.tmp`);
		try {
			await fs.promises.writeFile(tmpPath, rawContent, {
				encoding: "utf8",
				mode: existing ? existing.mode & 511 : 420
			});
			await fs.promises.rename(tmpPath, absTarget);
		} catch (err) {
			await fs.promises.rm(tmpPath, { force: true }).catch(() => void 0);
			const code = errCode(err);
			if (code === "EACCES" || code === "EPERM" || code === "EROFS") return {
				ok: false,
				status: 403,
				code: "read_only",
				error: "Workspace file is read-only"
			};
			return {
				ok: false,
				status: 500,
				code: "upstream_error",
				error: err instanceof Error ? err.message : String(err)
			};
		}
		const finalRel = nodePath.relative(realRoot, absTarget).split(nodePath.sep).join("/");
		return {
			ok: true,
			action: "write_file",
			data: {
				ok: true,
				path: finalRel,
				bytes: byteLength,
				language: wsInferLanguage(finalRel),
				source: "desktop_host"
			}
		};
	}
	if (action === "checkpoint_capture") {
		const rawTurnId = req["turnId"];
		return wsCaptureGitCheckpointAtRoot(realRoot, {
			threadId,
			turnId: typeof rawTurnId === "string" ? rawTurnId.trim() : "",
			isBaseline: req["isBaseline"] === true
		});
	}
	if (action === "checkpoint_list") return {
		ok: true,
		action: "checkpoint_list",
		data: { checkpoints: await wsListGitCheckpointsAtRoot(realRoot, threadId) }
	};
	if (action === "checkpoint_restore") {
		const rawRef = req["ref"];
		const rawTurnId = req["turnId"];
		const ref = typeof rawRef === "string" ? rawRef.trim() : "";
		const turnId = typeof rawTurnId === "string" ? rawTurnId.trim() : "";
		const parsedRef = wsParseCheckpointRef(ref);
		if (!parsedRef || parsedRef.threadId !== threadId) return {
			ok: false,
			status: 403,
			code: "path_forbidden",
			error: "Checkpoint ref does not belong to this session."
		};
		const repoDirs = await wsDiscoverGitRepos(realRoot);
		if (repoDirs.length === 0) return {
			ok: false,
			status: 404,
			code: "checkpoint_not_found",
			error: "No git repositories found in workspace."
		};
		const requireIsolated = req["requireIsolatedWorktree"] !== false;
		const eligible = [];
		for (const repoDir of repoDirs) {
			const repoPath = repoDir ? nodePath.join(realRoot, repoDir) : realRoot;
			let realRepoRoot;
			try {
				realRepoRoot = await fs.promises.realpath(repoPath);
			} catch {
				continue;
			}
			if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue;
			if (requireIsolated) {
				const gitEntry = await wsLstatSafe(nodePath.join(realRepoRoot, ".git"));
				if (!(rootRes.isIsolatedWorktree === true || gitEntry !== null && gitEntry.isFile())) return {
					ok: false,
					status: 409,
					code: "shared_workspace",
					error: "Workspace file rollback requires an isolated worktree so shared local checkouts are never overwritten."
				};
			}
			if ((await wsRunGit(realRepoRoot, [
				"rev-parse",
				"--verify",
				"--quiet",
				`${ref}^{commit}`
			])).ok) eligible.push({
				dir: repoDir || ".",
				realRepoRoot
			});
		}
		if (eligible.length === 0) return {
			ok: false,
			status: 404,
			code: "checkpoint_not_found",
			error: `Checkpoint ref "${ref}" not found.`
		};
		const rawPruneRefs = req["pruneRefs"];
		const safePrunes = Array.isArray(rawPruneRefs) ? rawPruneRefs.filter((r) => {
			if (typeof r !== "string") return false;
			const p = wsParseCheckpointRef(r);
			return p !== null && p.threadId === threadId && r !== ref;
		}) : [];
		const restoredRepos = [];
		const prunedSet = new Set();
		for (const repo of eligible) {
			const resetRes = await wsRunGit(repo.realRepoRoot, [
				"read-tree",
				"--reset",
				"-u",
				ref
			]);
			if (!resetRes.ok) return {
				ok: false,
				status: 500,
				code: "git_error",
				error: `Failed to restore checkpoint in ${repo.dir}: ${resetRes.stderr.trim() || "git read-tree failed"}`
			};
			await wsRunGit(repo.realRepoRoot, ["clean", "-fd"]);
			restoredRepos.push(repo.dir);
			for (const pr of safePrunes) if ((await wsRunGit(repo.realRepoRoot, [
				"update-ref",
				"-d",
				pr
			])).ok) prunedSet.add(pr);
		}
		return {
			ok: true,
			action: "checkpoint_restore",
			data: {
				ok: true,
				threadId,
				turnId: turnId || parsedRef.turnId,
				ref,
				restoredRepos,
				prunedRefs: Array.from(prunedSet),
				source: "desktop_host"
			}
		};
	}
	if (action === "git_status") {
		const rawRepoDir = req["repoDir"];
		return {
			ok: true,
			action: "git_status",
			data: await wsGetGitStatusAtRoot(realRoot, typeof rawRepoDir === "string" ? rawRepoDir : void 0)
		};
	}
	if (action === "git_generate_text") {
		const rawRepoDir = req["repoDir"];
		const diffResp = await handleDesktopWorkspaceRequest({
			action: "diff",
			threadId,
			cwd: req["cwd"],
			source: "uncommitted",
			...typeof rawRepoDir === "string" ? { repoDir: rawRepoDir } : {}
		}, {
			realRoots,
			admittedWorktreeRoots,
			worktreeOpts
		});
		const diffData = diffResp.ok && diffResp.action === "diff" ? diffResp.data : void 0;
		const files = diffData && diffData.files.length > 0 ? diffData.files : [];
		const commits = diffData && Array.isArray(diffData.commits) ? diffData.commits : [];
		const additions = files.reduce((s, f) => s + (f.additions || 0), 0);
		const deletions = files.reduce((s, f) => s + (f.deletions || 0), 0);
		const singleFile = files[0];
		const commitMessage = files.length === 0 ? "chore: update workspace" : files.length === 1 && singleFile ? `feat: update ${singleFile.path}` : `feat: update ${files.slice(0, 3).map((f) => f.path.split("/").pop()).join(", ")}${files.length > 3 ? ` (+${files.length - 3} more)` : ""}`;
		const singleCommit = commits[0];
		return {
			ok: true,
			action: "git_generate_text",
			data: {
				commitMessage,
				prTitle: commits.length === 1 && singleCommit?.subject ? singleCommit.subject : commitMessage,
				prBody: [
					"## Summary",
					...commits.length > 0 ? commits.slice(0, 10).map((c) => `- \`${c.shortSha}\` ${c.subject}`) : [`- ${commitMessage}`],
					...files.length > 0 ? [
						"",
						`## Changed Files (${files.length}, +${additions} / -${deletions})`,
						...files.slice(0, 20).map((f) => `- \`${f.path}\` (${f.status}, +${f.additions}/-${f.deletions})`)
					] : []
				].join("\n"),
				fileCount: files.length,
				additions,
				deletions
			}
		};
	}
	if (action === "git_action") {
		const gitReq = asObj(req["request"]);
		const gitAction = String(gitReq["action"] || "");
		const gitReqRepoDir = typeof gitReq["repoDir"] === "string" ? gitReq["repoDir"] : void 0;
		const repoDirs = await wsDiscoverGitRepos(realRoot);
		if (repoDirs.length === 0) return {
			ok: false,
			status: 400,
			code: "git_error",
			error: "Workspace is not a git repository."
		};
		let targetDir = repoDirs[0] ?? "";
		if (gitReqRepoDir && gitReqRepoDir.trim() && gitReqRepoDir.trim() !== ".") {
			const v = wsValidateRelativePath(gitReqRepoDir, { allowEmpty: false });
			if (!v.ok) return v;
			if (repoDirs.includes(v.path)) targetDir = v.path;
		}
		const realRepoRoot = await fs.promises.realpath(targetDir ? nodePath.join(realRoot, targetDir) : realRoot);
		const outputLines = [];
		const pushStatus = (text, hookName) => {
			outputLines.push({
				stream: "status",
				text,
				...hookName ? { hookName } : {},
				timestampMs: Date.now()
			});
		};
		if (gitAction === "switch_branch") {
			const branch = String(gitReq["branch"] || "").trim();
			if (!branch || !wsIsValidGitBranchOrRef(branch)) return {
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Invalid branch name."
			};
			pushStatus(`Switching to ${branch}…`);
			const res = await wsRunGitStreaming(realRepoRoot, !(await wsRunGit(realRepoRoot, [
				"rev-parse",
				"--verify",
				"--quiet",
				`refs/heads/${branch}`
			])).ok && branch.startsWith("origin/") ? [
				"checkout",
				"-b",
				branch.slice(7),
				"--track",
				branch
			] : ["checkout", branch]);
			outputLines.push(...res.lines);
			const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
			return {
				ok: true,
				action: "git_action",
				data: {
					ok: res.ok,
					action: gitAction,
					branch: status.branch,
					outputLines,
					status,
					...!res.ok ? {
						error: res.stderr.trim() || `Failed to switch to ${branch}`,
						code: "git_error"
					} : {}
				}
			};
		}
		if (gitAction === "create_branch") {
			const branch = String(gitReq["branch"] || "").trim();
			if (!branch || !wsIsValidGitBranchOrRef(branch)) return {
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Invalid branch name."
			};
			const rawBaseRef = gitReq["baseRef"];
			const baseRef = typeof rawBaseRef === "string" ? rawBaseRef.trim() : "";
			if (baseRef && !wsIsValidGitBranchOrRef(baseRef)) return {
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Invalid baseRef."
			};
			pushStatus(`Creating branch ${branch}…`);
			const res = await wsRunGitStreaming(realRepoRoot, baseRef ? [
				"checkout",
				"-b",
				branch,
				baseRef
			] : [
				"checkout",
				"-b",
				branch
			]);
			outputLines.push(...res.lines);
			const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
			return {
				ok: true,
				action: "git_action",
				data: {
					ok: res.ok,
					action: gitAction,
					branch: status.branch,
					createdBranch: res.ok,
					outputLines,
					status,
					...!res.ok ? {
						error: res.stderr.trim() || `Failed to create ${branch}`,
						code: "git_error"
					} : {}
				}
			};
		}
		if (gitAction === "toggle_worktree") {
			const gitEntry = await wsLstatSafe(nodePath.join(realRepoRoot, ".git"));
			const currentlyWt = gitEntry !== null && gitEntry.isFile();
			const rawUseWorktree = gitReq["useWorktree"];
			if (!(typeof rawUseWorktree === "boolean" ? rawUseWorktree : !currentlyWt)) {
				const common = await wsRunGit(realRepoRoot, ["rev-parse", "--git-common-dir"]);
				const primaryRoot = common.ok ? nodePath.dirname(nodePath.resolve(realRepoRoot, common.stdout.trim())) : realRepoRoot;
				pushStatus("Switched to shared local checkout.");
				const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
				return {
					ok: true,
					action: "git_action",
					data: {
						ok: true,
						action: gitAction,
						branch: status.branch,
						isWorktree: false,
						worktreePath: primaryRoot,
						outputLines,
						status
					}
				};
			}
			const managedWtRoot = resolveManagedWorktreeRoot(worktreeOpts);
			const safeTid = threadId || String(gitReq["threadId"] || "").trim();
			if (!wsIsValidSessionId(safeTid)) return {
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Invalid threadId for isolated worktree."
			};
			const repoName = nodePath.basename(realRepoRoot).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo";
			const wtPath = nodePath.join(managedWtRoot, safeTid, repoName);
			const preCheck = checkManagedWorktreeContainment(wtPath, managedWtRoot);
			if (!preCheck.ok) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: preCheck.reason || "Worktree path escapes managed worktree root."
			};
			await fs.promises.mkdir(nodePath.dirname(wtPath), { recursive: true });
			const rawBranch = gitReq["branch"];
			const targetBranch = typeof rawBranch === "string" && wsIsValidGitBranchOrRef(rawBranch.trim()) ? rawBranch.trim() : `oa/${safeTid}`;
			if (!await wsLstatSafe(wtPath)) {
				pushStatus(`Creating isolated worktree on ${targetBranch}…`);
				const addRes = await wsRunGitStreaming(realRepoRoot, (await wsRunGit(realRepoRoot, [
					"rev-parse",
					"--verify",
					"--quiet",
					`refs/heads/${targetBranch}`
				])).ok ? [
					"worktree",
					"add",
					wtPath,
					targetBranch
				] : [
					"worktree",
					"add",
					"-b",
					targetBranch,
					wtPath
				]);
				outputLines.push(...addRes.lines);
				if (!addRes.ok) return {
					ok: true,
					action: "git_action",
					data: {
						ok: false,
						action: gitAction,
						isWorktree: currentlyWt,
						outputLines,
						error: addRes.stderr.trim() || "Failed to create isolated worktree",
						code: "git_error"
					}
				};
			}
			const postCheck = checkManagedWorktreeContainment(wtPath, managedWtRoot, { requireExisting: true });
			if (!postCheck.ok) return {
				ok: false,
				status: 403,
				code: "symlink_escape",
				error: postCheck.reason || "Created worktree escapes managed root."
			};
			onAdmitWorktree?.(postCheck.canonicalTarget);
			pushStatus(`Isolated worktree active at ${postCheck.canonicalTarget}.`);
			const status = await wsGetGitStatusAtRoot(postCheck.canonicalTarget);
			return {
				ok: true,
				action: "git_action",
				data: {
					ok: true,
					action: gitAction,
					branch: status.branch,
					isWorktree: true,
					worktreePath: postCheck.canonicalTarget,
					outputLines,
					status
				}
			};
		}
		if (gitAction === "pull") {
			pushStatus("Pulling latest changes (--ff-only)…");
			const res = await wsRunGitStreaming(realRepoRoot, ["pull", "--ff-only"], { defaultHookName: "post-merge" });
			outputLines.push(...res.lines);
			const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
			return {
				ok: true,
				action: "git_action",
				data: {
					ok: res.ok,
					action: gitAction,
					branch: status.branch,
					outputLines,
					status,
					...!res.ok ? {
						error: res.stderr.trim() || "git pull failed",
						code: "git_error"
					} : {}
				}
			};
		}
		let createdBranch = false;
		if (gitReq["featureBranch"] === true) {
			const rawBranch = gitReq["branch"];
			const desired = typeof rawBranch === "string" && wsIsValidGitBranchOrRef(rawBranch.trim()) ? rawBranch.trim() : `oa/changes-${Date.now().toString(36)}`;
			pushStatus(`Creating feature branch ${desired}…`);
			const br = await wsRunGitStreaming(realRepoRoot, [
				"checkout",
				"-b",
				desired
			]);
			outputLines.push(...br.lines);
			if (!br.ok) {
				const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
				return {
					ok: true,
					action: "git_action",
					data: {
						ok: false,
						action: gitAction,
						branch: status.branch,
						outputLines,
						status,
						error: br.stderr.trim() || "Failed to create feature branch",
						code: "git_error"
					}
				};
			}
			createdBranch = true;
		}
		const wantsCommit = gitAction === "commit" || gitAction === "commit_push" || gitAction === "commit_push_pr";
		const wantsPush = gitAction === "push" || gitAction === "commit_push" || gitAction === "commit_push_pr" || gitAction === "create_pr";
		let commitSha;
		let commitMessage;
		let pushed = false;
		if (wantsCommit) {
			pushStatus("Staging workspace changes…");
			const rawFilePaths = gitReq["filePaths"];
			const addRes = await wsRunGitStreaming(realRepoRoot, Array.isArray(rawFilePaths) && rawFilePaths.length > 0 ? [
				"add",
				"--",
				...rawFilePaths.filter((f) => typeof f === "string" && wsValidateRelativePath(f, { allowEmpty: false }).ok)
			] : ["add", "-A"]);
			outputLines.push(...addRes.lines);
			if (!addRes.ok) {
				const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
				return {
					ok: true,
					action: "git_action",
					data: {
						ok: false,
						action: gitAction,
						branch: status.branch,
						createdBranch,
						outputLines,
						status,
						error: addRes.stderr.trim() || "git add failed",
						code: "git_error"
					}
				};
			}
			const rawCommitMessage = gitReq["commitMessage"];
			commitMessage = typeof rawCommitMessage === "string" && rawCommitMessage.trim() ? rawCommitMessage.trim() : "chore: update workspace";
			pushStatus("Running git commit (hooks active)…", "pre-commit");
			const commitRes = await wsRunGitStreaming(realRepoRoot, [
				"commit",
				"-m",
				commitMessage
			], { defaultHookName: "pre-commit" });
			outputLines.push(...commitRes.lines);
			if (!commitRes.ok) {
				const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
				return {
					ok: true,
					action: "git_action",
					data: {
						ok: false,
						action: gitAction,
						branch: status.branch,
						createdBranch,
						commitMessage,
						outputLines,
						status,
						error: commitRes.stderr.trim() || commitRes.stdout.trim() || "git commit failed",
						code: "git_error"
					}
				};
			}
			const shaRes = await wsRunGit(realRepoRoot, ["rev-parse", "HEAD"]);
			commitSha = shaRes.ok ? shaRes.stdout.trim() : void 0;
			pushStatus(`Committed ${commitSha ? commitSha.slice(0, 7) : "changes"}.`);
		}
		if (wantsPush) {
			const pre = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
			if (gitAction !== "create_pr" || pre.ahead > 0 || !pre.upstream) {
				const pushArgs = pre.upstream ? ["push"] : [
					"push",
					"--set-upstream",
					"origin",
					pre.branch
				];
				pushStatus(`Pushing ${pre.branch} to origin…`, "pre-push");
				const pushRes = await wsRunGitStreaming(realRepoRoot, pushArgs, { defaultHookName: "pre-push" });
				outputLines.push(...pushRes.lines);
				if (!pushRes.ok) {
					const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
					return {
						ok: true,
						action: "git_action",
						data: {
							ok: false,
							action: gitAction,
							branch: status.branch,
							createdBranch,
							...commitSha ? { commitSha } : {},
							...commitMessage ? { commitMessage } : {},
							pushed: false,
							outputLines,
							status,
							error: pushRes.stderr.trim() || pushRes.stdout.trim() || "git push failed",
							code: "git_error"
						}
					};
				}
				pushed = true;
				pushStatus(`Pushed ${pre.branch} successfully.`);
			}
		}
		const finalStatus = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir);
		return {
			ok: true,
			action: "git_action",
			data: {
				ok: true,
				action: gitAction,
				branch: finalStatus.branch,
				createdBranch,
				...commitSha ? { commitSha } : {},
				...commitMessage ? { commitMessage } : {},
				pushed,
				...finalStatus.upstream ? { upstream: finalStatus.upstream } : {},
				outputLines,
				status: finalStatus
			}
		};
	}
	const rawSource = req["source"];
	const diffSource = rawSource === "turn" || rawSource === "uncommitted" || rawSource === "branch" || rawSource === "commit" ? rawSource : "uncommitted";
	const ignoreWhitespace = req["ignoreWhitespace"] === true;
	const allRepoDirs = await wsDiscoverGitRepos(realRoot);
	if (allRepoDirs.length === 0) return {
		ok: true,
		action: "diff",
		data: {
			cwd: realRoot,
			isGitRepo: false,
			branch: "",
			clean: true,
			files: [],
			rawDiff: "",
			repos: [],
			diffSource,
			...ignoreWhitespace ? { ignoreWhitespace: true } : {},
			source: "desktop_host"
		}
	};
	let activeRepoDir;
	let repoDirs = allRepoDirs;
	const rawRepoDir = req["repoDir"];
	if (typeof rawRepoDir === "string" && rawRepoDir.trim() && rawRepoDir.trim() !== ".") {
		const vRepo = wsValidateRelativePath(rawRepoDir, { allowEmpty: false });
		if (!vRepo.ok) return vRepo;
		if (allRepoDirs.includes(vRepo.path)) {
			repoDirs = [vRepo.path];
			activeRepoDir = vRepo.path;
		}
	} else if (rawRepoDir === "." && allRepoDirs.includes("")) {
		repoDirs = [""];
		activeRepoDir = ".";
	}
	const diffFlags = ignoreWhitespace ? [...WS_CANONICAL_GIT_DIFF_FLAGS, "-w"] : [...WS_CANONICAL_GIT_DIFF_FLAGS];
	const threadCheckpoints = diffSource === "turn" && threadId ? await wsListGitCheckpointsAtRoot(realRoot, threadId) : [];
	const allFiles = [];
	const rawDiffParts = [];
	const repoSummaries = [];
	let aggregateCommits = [];
	let aggregateBaseRefs = [];
	let resolvedBaseRef;
	let resolvedCommitSha;
	const rawTurnId = req["turnId"];
	let resolvedTurnId = typeof rawTurnId === "string" ? rawTurnId : void 0;
	let usedBytes = 0;
	let truncated = false;
	for (const repoDir of repoDirs) {
		const repoPath = repoDir ? nodePath.join(realRoot, repoDir) : realRoot;
		let realRepoRoot;
		try {
			realRepoRoot = await fs.promises.realpath(repoPath);
		} catch {
			continue;
		}
		if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue;
		const { branch, hasHead } = await wsGetHeadAndBranch(realRepoRoot);
		const { availableBaseRefs } = await wsDetectBaseRefs(realRepoRoot);
		if (aggregateBaseRefs.length === 0 && availableBaseRefs.length > 0) aggregateBaseRefs = availableBaseRefs;
		if (aggregateCommits.length === 0 && hasHead) aggregateCommits = await wsListRepoCommits(realRepoRoot, 100);
		let diffRangeArgs = [];
		let includeUntracked = false;
		if (diffSource === "uncommitted") {
			diffRangeArgs = [hasHead ? "HEAD" : WS_GIT_EMPTY_TREE_HASH];
			includeUntracked = true;
		} else if (diffSource === "branch") {
			let baseRef = availableBaseRefs[0] || "HEAD";
			const rawBaseRef = req["baseRef"];
			if (typeof rawBaseRef === "string" && wsIsValidGitBranchOrRef(rawBaseRef.trim())) {
				const trimmedBaseRef = rawBaseRef.trim();
				if ((await wsRunGit(realRepoRoot, [
					"rev-parse",
					"--verify",
					"--quiet",
					`${trimmedBaseRef}^{commit}`
				])).ok) baseRef = trimmedBaseRef;
			}
			resolvedBaseRef = baseRef;
			if (hasHead && baseRef !== "HEAD") {
				const mb = await wsRunGit(realRepoRoot, [
					"merge-base",
					baseRef,
					"HEAD"
				]);
				diffRangeArgs = [mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseRef];
			} else diffRangeArgs = [hasHead ? "HEAD" : WS_GIT_EMPTY_TREE_HASH];
			includeUntracked = true;
		} else if (diffSource === "commit") {
			const repoCommits = aggregateCommits.length > 0 ? aggregateCommits : await wsListRepoCommits(realRepoRoot, 100);
			if (aggregateCommits.length === 0) aggregateCommits = repoCommits;
			const rawCommitSha = req["commitSha"];
			let targetSha = typeof rawCommitSha === "string" ? rawCommitSha.trim() : "";
			if (targetSha) {
				if (!WS_COMMIT_SHA_RE.test(targetSha)) return {
					ok: false,
					status: 400,
					code: "invalid_path",
					error: "Invalid commit SHA."
				};
			} else if (repoCommits[0]) targetSha = repoCommits[0].sha;
			if (targetSha) {
				const ver = await wsRunGit(realRepoRoot, [
					"rev-parse",
					"--verify",
					"--quiet",
					`${targetSha}^{commit}`
				]);
				if (ver.ok) {
					resolvedCommitSha = ver.stdout.trim() || targetSha;
					diffRangeArgs = [(await wsRunGit(realRepoRoot, [
						"rev-parse",
						"--verify",
						"--quiet",
						`${resolvedCommitSha}^`
					])).ok ? `${resolvedCommitSha}^` : WS_GIT_EMPTY_TREE_HASH, resolvedCommitSha];
				}
			}
		} else if (diffSource === "turn") {
			const rawToRef = req["toRef"];
			const rawFromRef = req["fromRef"];
			let toRef = typeof rawToRef === "string" ? rawToRef.trim() : "";
			let fromRef = typeof rawFromRef === "string" ? rawFromRef.trim() : "";
			if (toRef && !wsIsValidGitBranchOrRef(toRef)) return {
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Invalid toRef."
			};
			if (fromRef && !wsIsValidGitBranchOrRef(fromRef)) return {
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Invalid fromRef."
			};
			if (!toRef && threadId) {
				const nonBase = threadCheckpoints.filter((c) => c.turnId !== WS_CHECKPOINT_BASELINE_TURN);
				const idx = resolvedTurnId ? nonBase.findIndex((c) => c.turnId === resolvedTurnId) : nonBase.length - 1;
				const chosenCheckpoint = idx >= 0 ? nonBase[idx] : void 0;
				if (chosenCheckpoint) {
					toRef = chosenCheckpoint.ref;
					resolvedTurnId = chosenCheckpoint.turnId;
					if (!fromRef) {
						const prevCheckpoint = idx > 0 ? nonBase[idx - 1] : void 0;
						if (prevCheckpoint) fromRef = prevCheckpoint.ref;
						else {
							const base = threadCheckpoints.find((c) => c.turnId === WS_CHECKPOINT_BASELINE_TURN);
							fromRef = base ? base.ref : "";
						}
					}
				} else if (resolvedTurnId) toRef = wsBuildCheckpointRef(threadId, resolvedTurnId) || "";
			}
			if (toRef) {
				if ((await wsRunGit(realRepoRoot, [
					"rev-parse",
					"--verify",
					"--quiet",
					`${toRef}^{commit}`
				])).ok) {
					let resolvedFrom = fromRef;
					if (resolvedFrom) {
						if (!(await wsRunGit(realRepoRoot, [
							"rev-parse",
							"--verify",
							"--quiet",
							`${resolvedFrom}^{commit}`
						])).ok) resolvedFrom = "";
					}
					if (!resolvedFrom) resolvedFrom = (await wsRunGit(realRepoRoot, [
						"rev-parse",
						"--verify",
						"--quiet",
						`${toRef}^`
					])).ok ? `${toRef}^` : WS_GIT_EMPTY_TREE_HASH;
					diffRangeArgs = [resolvedFrom, toRef];
				}
			}
		}
		const repoFiles = [];
		if (diffRangeArgs.length > 0) {
			const diffArgs = [
				...diffFlags,
				...diffRangeArgs,
				"--"
			];
			const diffCaptureCap = Math.max(WS_MAX_DIFF_BYTES + 65536, 524288);
			const diffRes = await wsRunGitBounded(realRepoRoot, diffArgs, diffCaptureCap);
			if (diffRes.ok) repoFiles.push(...wsParseGitUnifiedDiff(diffRes.stdout));
			if (diffRes.overflowed) {
				truncated = true;
				let droppedTrailingChunk = false;
				while (repoFiles.length > 0) {
					const tail = repoFiles[repoFiles.length - 1];
					if (!tail || !wsHasIncompleteOverflowHeader(tail)) break;
					repoFiles.pop();
					droppedTrailingChunk = true;
				}
				const [numstatRes, nameStatusRes] = await Promise.all([wsRunGitBounded(realRepoRoot, [
					"-c",
					"core.quotepath=false",
					"-c",
					"core.fsmonitor=false",
					"diff",
					"--find-renames",
					...ignoreWhitespace ? ["-w"] : [],
					"--numstat",
					"-z",
					...diffRangeArgs,
					"--"
				], WS_GIT_MAX_BUFFER_BYTES), wsRunGitBounded(realRepoRoot, [
					"-c",
					"core.quotepath=false",
					"-c",
					"core.fsmonitor=false",
					"diff",
					"--find-renames",
					...ignoreWhitespace ? ["-w"] : [],
					"--name-status",
					"-z",
					...diffRangeArgs,
					"--"
				], WS_GIT_MAX_BUFFER_BYTES)]);
				if (numstatRes.ok) {
					const statusByPath = nameStatusRes.ok ? wsParseGitNameStatusZ(nameStatusRes.stdout, nameStatusRes.overflowed) : new Map();
					const numstatEntries = wsParseGitNumstatZ(numstatRes.stdout, {
						truncated: numstatRes.overflowed,
						statusByPath
					});
					if (numstatEntries.length > 0) {
						const validNumstatPaths = new Set(numstatEntries.map((e) => e.path));
						while (repoFiles.length > 0) {
							const tail = repoFiles[repoFiles.length - 1];
							if (!tail || validNumstatPaths.has(tail.path)) break;
							repoFiles.pop();
							droppedTrailingChunk = true;
						}
					}
					if (!droppedTrailingChunk && repoFiles.length > 0) {
						const last = repoFiles[repoFiles.length - 1];
						if (last && !last.patch.includes("diff truncated")) repoFiles[repoFiles.length - 1] = {
							...last,
							patch: `${last.patch}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
						};
					}
					const indexByPath = new Map();
					for (let idx = 0; idx < repoFiles.length; idx++) {
						const rf = repoFiles[idx];
						if (rf) indexByPath.set(rf.path, idx);
					}
					for (const entry of numstatEntries) {
						const existingIdx = indexByPath.get(entry.path);
						const existingFile = existingIdx !== void 0 ? repoFiles[existingIdx] : void 0;
						if (existingIdx !== void 0 && existingFile !== void 0) repoFiles[existingIdx] = {
							...existingFile,
							status: entry.status,
							additions: entry.additions,
							deletions: entry.deletions
						};
						else {
							indexByPath.set(entry.path, repoFiles.length);
							repoFiles.push({
								path: entry.path,
								status: entry.status,
								additions: entry.additions,
								deletions: entry.deletions,
								patch: `diff --git a/${entry.path} b/${entry.path}\n... (diff omitted: byte budget reached)`
							});
						}
					}
				} else if (!droppedTrailingChunk && repoFiles.length > 0) {
					const last = repoFiles[repoFiles.length - 1];
					if (last && !last.patch.includes("diff truncated")) repoFiles[repoFiles.length - 1] = {
						...last,
						patch: `${last.patch}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
					};
				}
			}
		}
		if (includeUntracked) {
			const seen = new Set(repoFiles.map((f) => f.path));
			const untrackedRes = await wsRunGitBounded(realRepoRoot, [
				"-c",
				"core.quotepath=false",
				"-c",
				"core.fsmonitor=false",
				"ls-files",
				"--others",
				"--exclude-standard",
				"-z"
			], WS_GIT_MAX_BUFFER_BYTES);
			if (untrackedRes.ok && untrackedRes.stdout.length > 0) {
				const rawTokens = untrackedRes.stdout.split("\0");
				if (untrackedRes.overflowed) {
					truncated = true;
					rawTokens.pop();
				}
				const untrackedPaths = rawTokens.filter((p) => p.length > 0);
				if (untrackedPaths.length > 100) truncated = true;
				for (const rawRel of untrackedPaths.slice(0, 100)) {
					const v = wsValidateRelativePath(rawRel, { allowEmpty: false });
					if (!v.ok) continue;
					const relUntracked = v.path;
					if (seen.has(relUntracked) || wsHasGitMetadataSegment(relUntracked)) continue;
					const absUntracked = nodePath.resolve(realRepoRoot, relUntracked);
					if (!wsIsInsideRealRoot(realRepoRoot, absUntracked)) continue;
					const lst = await wsLstatSafe(absUntracked);
					if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue;
					let realFile;
					try {
						realFile = await fs.promises.realpath(absUntracked);
					} catch {
						continue;
					}
					if (!wsIsInsideRealRoot(realRepoRoot, realFile)) continue;
					if (wsHasGitMetadataSegment(nodePath.relative(realRepoRoot, realFile).split(nodePath.sep).join("/"))) continue;
					seen.add(relUntracked);
					const read = await wsReadBoundedTextFile(realFile, WS_MAX_UNTRACKED_FILE_BYTES);
					if (read.ok) {
						const synth = wsBuildSyntheticUntrackedPatch(relUntracked, read.content, read.truncated);
						if (read.truncated) truncated = true;
						repoFiles.push({
							path: relUntracked,
							status: "untracked",
							additions: synth.additions,
							deletions: 0,
							patch: synth.patch
						});
					} else if (read.code === "binary_file") repoFiles.push({
						path: relUntracked,
						status: "untracked",
						additions: 0,
						deletions: 0,
						patch: wsBuildBinaryUntrackedPatch(relUntracked)
					});
				}
			}
		}
		repoSummaries.push({
			dir: repoDir || ".",
			branch,
			clean: repoFiles.length === 0,
			fileCount: repoFiles.length
		});
		for (const file of repoFiles) {
			const prefixedPath = repoDir ? `${repoDir}/${file.path}` : file.path;
			const prefixedPatch = repoDir ? wsPrefixDiffPatch(repoDir, file.patch) : file.patch;
			const patchBytes = Buffer.byteLength(prefixedPatch, "utf8");
			if (usedBytes + patchBytes <= 196608) {
				usedBytes += patchBytes + 1;
				rawDiffParts.push(prefixedPatch);
				allFiles.push({
					...file,
					path: prefixedPath,
					patch: prefixedPatch
				});
			} else {
				truncated = true;
				const remaining = WS_MAX_DIFF_BYTES - usedBytes;
				if (remaining > 128) {
					const notice = `${new TextDecoder("utf-8").decode(Buffer.from(prefixedPatch, "utf8").subarray(0, remaining), { stream: true })}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`;
					usedBytes = WS_MAX_DIFF_BYTES;
					rawDiffParts.push(notice);
					allFiles.push({
						...file,
						path: prefixedPath,
						patch: notice
					});
				} else allFiles.push({
					...file,
					path: prefixedPath,
					patch: `diff --git a/${prefixedPath} b/${prefixedPath}\n... (diff omitted: byte budget reached)`
				});
			}
		}
	}
	let aggregateBranch = "";
	if (repoSummaries.length === 1 && repoSummaries[0]) aggregateBranch = repoSummaries[0].branch;
	else if (repoSummaries.length > 1) {
		const nonEmpty = repoSummaries.map((r) => r.branch).filter((b) => b.length > 0);
		aggregateBranch = new Set(nonEmpty).size === 1 && nonEmpty[0] !== void 0 ? nonEmpty[0] : repoSummaries.map((r) => `${r.dir}:${r.branch || "HEAD"}`).join(", ");
	}
	const nonBaselineTurns = threadCheckpoints.filter((c) => c.turnId !== WS_CHECKPOINT_BASELINE_TURN);
	return wsClampResponseToInlineBudget({
		ok: true,
		action: "diff",
		data: {
			cwd: realRoot,
			isGitRepo: true,
			branch: aggregateBranch,
			clean: allFiles.length === 0,
			files: allFiles,
			rawDiff: rawDiffParts.join("\n"),
			...truncated ? { truncated: true } : {},
			repos: repoSummaries,
			diffSource,
			...resolvedBaseRef ? { baseRef: resolvedBaseRef } : {},
			...aggregateBaseRefs.length > 0 ? { availableBaseRefs: aggregateBaseRefs } : {},
			...resolvedCommitSha ? { commitSha: resolvedCommitSha } : {},
			...aggregateCommits.length > 0 ? { commits: aggregateCommits } : {},
			...resolvedTurnId ? { turnId: resolvedTurnId } : {},
			...nonBaselineTurns.length > 0 ? { turns: nonBaselineTurns } : {},
			...ignoreWhitespace ? { ignoreWhitespace: true } : {},
			...activeRepoDir ? { activeRepoDir } : {},
			source: "desktop_host"
		}
	});
};
var executeDesktopWorkspaceCommand = async (command, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0 } = {}) => {
	if (typeof command !== "string" || !command.startsWith("__oa_workspace__ ")) return null;
	const startedAt = Date.now();
	const rest = command.slice(DESKTOP_WORKSPACE_COMMAND_PREFIX.length).trim();
	let rawJson = rest;
	if (rest.startsWith("b64:")) {
		const encoded = rest.slice(4);
		if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Malformed base64url payload for __oa_workspace__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
		try {
			rawJson = Buffer.from(encoded, "base64url").toString("utf8");
		} catch {
			return {
				refused: false,
				status: "completed",
				exitCode: 1,
				signal: null,
				stdout: `${JSON.stringify({
					ok: false,
					status: 400,
					code: "invalid_path",
					error: "Malformed base64url payload for __oa_workspace__ command."
				})}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
	}
	let parsed;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				status: 400,
				code: "invalid_path",
				error: "Malformed JSON payload for __oa_workspace__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	let response;
	try {
		response = await handleDesktopWorkspaceRequest(parsed, {
			realRoots,
			admittedWorktreeRoots,
			worktreeOpts,
			onAdmitWorktree
		});
	} catch (err) {
		response = {
			ok: false,
			status: 500,
			code: "upstream_error",
			error: err instanceof Error ? err.message : String(err)
		};
	}
	return {
		refused: false,
		status: "completed",
		exitCode: response.ok ? 0 : 1,
		signal: null,
		stdout: `${JSON.stringify(response)}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
};
// src/standalone/desktop-host-bridge/handoff.ts
var DESKTOP_HANDOFF_MAX_PATCH_BYTES = 15e5;
var DESKTOP_HANDOFF_MAX_TOTAL_BYTES = 2e6;
var DESKTOP_HANDOFF_MAX_UNTRACKED_FILES = 64;
var DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES = 262144;
var isSafeDesktopHandoffRelPath = (relPath) => {
	if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 512) return false;
	if (relPath.startsWith("/") || relPath.startsWith("\\") || relPath.includes("\0")) return false;
	for (const part of relPath.split(/[\\/]+/)) if (part === "" || part === "." || part === ".." || part === ".git") return false;
	return true;
};
var isInsideDesktopRealDir = (pathSvc, realRoot, realTarget, allowEqual = false) => {
	const rel = pathSvc.relative(realRoot, realTarget);
	if (rel === "") return allowEqual;
	return rel !== ".." && !rel.startsWith(`..${pathSvc.sep}`) && !pathSvc.isAbsolute(rel);
};
var resolveDesktopHandoffRepoDirEffect = (req, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0 } = {}) => gen(function* () {
	const fsSvc = yield* FileSystem;
	const pathSvc = yield* Path;
	const worktreeRoot = resolveManagedWorktreeRoot(worktreeOpts);
	const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
	const explicitCwd = typeof req.cwd === "string" ? req.cwd.trim() : "";
	const rawRepo = typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : void 0;
	const allowedRoots = [...realRoots, ...Array.from(admittedWorktreeRoots)];
	const existsSafe = (target) => fsSvc.exists(target).pipe(catch_((err) => {
		recordNonFatalError("desktop-handoff", err, `exists:${target}`);
		return succeed$1(false);
	}));
	if (isValidWorktreeThreadId(threadId)) {
		const threadDir = pathSvc.join(worktreeRoot, threadId);
		if (yield* existsSafe(threadDir)) {
			if (rawRepo) {
				const parsedRepo = parseWorktreeRepoSlug(rawRepo);
				if (parsedRepo.ok) {
					const check = checkManagedWorktreeContainment(pathSvc.join(threadDir, parsedRepo.repoDir), worktreeRoot, { requireExisting: true });
					if (check.ok && (yield* existsSafe(pathSvc.join(check.canonicalTarget, ".git")))) return {
						ok: true,
						repoPath: check.canonicalTarget,
						repoDir: parsedRepo.repoDir
					};
				}
			} else {
				const realThreadDir = yield* fsSvc.realPath(threadDir).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `realPath:${threadDir}`);
					return succeed$1(null);
				}));
				const entries = yield* fsSvc.readDirectory(threadDir).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `readDirectory:${threadDir}`);
					return succeed$1([]);
				}));
				for (const entryName of entries) {
					if (entryName.startsWith(".")) continue;
					const wtPath = pathSvc.join(threadDir, entryName);
					const info = yield* fsSvc.stat(wtPath).pipe(catch_((err) => {
						recordNonFatalError("desktop-handoff", err, `stat:${wtPath}`);
						return succeed$1(null);
					}));
					if (!info || info.type !== "Directory") continue;
					const realWt = yield* fsSvc.realPath(wtPath).pipe(catch_((err) => {
						recordNonFatalError("desktop-handoff", err, `realPath:${wtPath}`);
						return succeed$1(null);
					}));
					if (!realWt || realThreadDir && realWt !== pathSvc.join(realThreadDir, entryName)) continue;
					const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true });
					if (check.ok && (yield* existsSafe(pathSvc.join(check.canonicalTarget, ".git")))) return {
						ok: true,
						repoPath: check.canonicalTarget,
						repoDir: entryName
					};
				}
			}
		}
	}
	if (explicitCwd.length > 0 && (yield* existsSafe(explicitCwd))) {
		const realCwd = yield* fsSvc.realPath(explicitCwd).pipe(catch_((err) => {
			recordNonFatalError("desktop-handoff", err, `realPath:${explicitCwd}`);
			return succeed$1(null);
		}));
		if (realCwd) {
			const inAdmitted = allowedRoots.some((r) => isInsideDesktopRealDir(pathSvc, r, realCwd, true));
			const inWorktree = checkManagedWorktreeContainment(realCwd, worktreeRoot, { requireExisting: true }).ok;
			if ((inAdmitted || inWorktree) && (yield* existsSafe(pathSvc.join(realCwd, ".git")))) return {
				ok: true,
				repoPath: realCwd,
				repoDir: pathSvc.basename(realCwd) || "."
			};
		}
	}
	if (rawRepo) {
		const parsedRepo = parseWorktreeRepoSlug(rawRepo);
		if (parsedRepo.ok) {
			const baseRepo = findBaseRepoForWorktree(parsedRepo.slug, parsedRepo.repoDir, realRoots);
			if (baseRepo && (yield* existsSafe(pathSvc.join(baseRepo, ".git")))) return {
				ok: true,
				repoPath: baseRepo,
				repoDir: parsedRepo.repoDir
			};
		}
	}
	for (const root of realRoots) if (yield* existsSafe(pathSvc.join(root, ".git"))) return {
		ok: true,
		repoPath: root,
		repoDir: pathSvc.basename(root) || "."
	};
	return {
		ok: false,
		status: 404,
		code: "not_found",
		error: "No admitted git repository or thread worktree found for handoff."
	};
});
var handleDesktopHandoffRequestEffect = (req, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0 } = {}) => gen(function* () {
	const fsSvc = yield* FileSystem;
	const pathSvc = yield* Path;
	if (!isObj(req)) return {
		ok: false,
		status: 400,
		code: "invalid_request",
		error: "Desktop handoff request must be a JSON object."
	};
	if (req.action === "snapshot") {
		const located = yield* resolveDesktopHandoffRepoDirEffect(req, {
			realRoots,
			admittedWorktreeRoots,
			worktreeOpts
		});
		if (!located.ok) return located;
		const repoPath = located.repoPath;
		const [branchRes, headRes, remoteRes, diffRes, untrackedRes, namesRes] = yield* promise(() => Promise.all([
			execGit([
				"-C",
				repoPath,
				"rev-parse",
				"--abbrev-ref",
				"HEAD"
			]),
			execGit([
				"-C",
				repoPath,
				"rev-parse",
				"HEAD"
			]),
			execGit([
				"-C",
				repoPath,
				"remote",
				"get-url",
				"origin"
			]),
			execGit([
				"-C",
				repoPath,
				"-c",
				"core.quotepath=false",
				"diff",
				"--no-color",
				"--no-ext-diff",
				"--binary",
				"HEAD"
			]),
			execGit([
				"-C",
				repoPath,
				"ls-files",
				"--others",
				"--exclude-standard"
			]),
			execGit([
				"-C",
				repoPath,
				"diff",
				"--name-only",
				"HEAD"
			])
		]));
		const rawBranch = branchRes.ok ? branchRes.stdout.trim() : "";
		const effectiveBranch = rawBranch && rawBranch !== "HEAD" && isValidWorktreeBranchName(rawBranch) ? rawBranch : typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim()) ? req.branchName.trim() : "main";
		const headSha = headRes.ok ? headRes.stdout.trim() : "";
		const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : "";
		const repoSlug = parseGitHubSlugFromGitConfig(pathSvc.join(repoPath, ".git", "config")) || void 0;
		let pushed = false;
		let pushError = void 0;
		if (req.pushBranch !== false && remoteUrl.length > 0 && headSha.length > 0 && isValidWorktreeBranchName(effectiveBranch)) {
			const pushRes = yield* promise(() => execGit([
				"-C",
				repoPath,
				"push",
				"-u",
				"origin",
				`HEAD:refs/heads/${effectiveBranch}`
			], WORKTREE_FETCH_TIMEOUT_MS));
			if (pushRes.ok) pushed = true;
			else pushError = (pushRes.stderr || pushRes.stdout).trim().slice(0, 240) || "git push failed";
		}
		let totalBytes = 0;
		let patch = diffRes.ok ? diffRes.stdout : "";
		let truncated = false;
		const patchBytes = Buffer.byteLength(patch, "utf8");
		if (patchBytes > DESKTOP_HANDOFF_MAX_PATCH_BYTES || totalBytes + patchBytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
			patch = "";
			truncated = true;
		} else totalBytes += patchBytes;
		const dirtyFilesSet = new Set();
		if (namesRes.ok) for (const line of namesRes.stdout.split("\n")) {
			const clean = line.trim();
			if (clean.length > 0) dirtyFilesSet.add(clean);
		}
		const untrackedFiles = [];
		if (untrackedRes.ok && untrackedRes.stdout.trim().length > 0) {
			const realRepoRoot = yield* fsSvc.realPath(repoPath).pipe(catch_((err) => {
				recordNonFatalError("desktop-handoff", err, `realPath:${repoPath}`);
				return succeed$1(repoPath);
			}));
			const relPaths = untrackedRes.stdout.split("\n").map((s) => s.trim()).filter((s) => s.length > 0).slice(0, DESKTOP_HANDOFF_MAX_UNTRACKED_FILES);
			for (const relPath of relPaths) {
				if (!isSafeDesktopHandoffRelPath(relPath)) continue;
				dirtyFilesSet.add(relPath);
				const absPath = pathSvc.join(repoPath, relPath);
				const expectedRealPath = pathSvc.resolve(realRepoRoot, relPath);
				const realAbs = yield* fsSvc.realPath(absPath).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `untracked.realPath:${relPath}`);
					return succeed$1(null);
				}));
				if (!realAbs || realAbs !== expectedRealPath) continue;
				const st = yield* fsSvc.stat(absPath).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `untracked.stat:${relPath}`);
					return succeed$1(null);
				}));
				if (!st || st.type !== "File") continue;
				if (Number(st.size) > DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES) {
					truncated = true;
					continue;
				}
				const rawBytes = yield* fsSvc.readFile(absPath).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `untracked.readFile:${relPath}`);
					return succeed$1(null);
				}));
				if (!rawBytes) continue;
				const raw = Buffer.from(rawBytes);
				if (raw.includes(0)) continue;
				const content = raw.toString("utf8");
				const bytes = Buffer.byteLength(content, "utf8");
				if (totalBytes + bytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
					truncated = true;
					break;
				}
				totalBytes += bytes;
				untrackedFiles.push({
					path: relPath,
					content
				});
			}
		}
		return {
			ok: true,
			action: "snapshot",
			snapshot: {
				version: 1,
				capturedAtMs: Date.now(),
				sessionId: typeof req.threadId === "string" ? req.threadId : "",
				source: "desktop",
				branchName: effectiveBranch,
				headSha,
				repos: [{
					repoDir: located.repoDir,
					...repoSlug ? { repoSlug } : {},
					branch: effectiveBranch,
					headSha,
					pushed,
					...pushError ? { pushError } : {},
					patch,
					untrackedFiles,
					dirtyFiles: Array.from(dirtyFilesSet),
					...truncated ? { truncated: true } : {}
				}]
			}
		};
	}
	if (req.action === "apply") {
		const snapshot = req.snapshot;
		if (!isObj(snapshot) || !Array.isArray(snapshot.repos)) return {
			ok: false,
			status: 400,
			code: "invalid_request",
			error: "Missing git handoff snapshot payload."
		};
		const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
		const requestedBranch = typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim()) ? req.branchName.trim() : isValidWorktreeBranchName(snapshot.branchName) ? snapshot.branchName : "main";
		let targetRepoPath = null;
		let targetRepoDir = ".";
		const firstSnapshotRepo = isObj(snapshot.repos[0]) ? snapshot.repos[0] : void 0;
		const rawRepo = (typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : void 0) || (firstSnapshotRepo && typeof firstSnapshotRepo.repoSlug === "string" ? firstSnapshotRepo.repoSlug : void 0);
		if (rawRepo && isValidWorktreeThreadId(threadId)) {
			const ensured = yield* promise(() => handleDesktopWorktreeRequest({
				action: "ensure",
				threadId,
				repo: rawRepo,
				branch: requestedBranch,
				...typeof req.baseRef === "string" && req.baseRef.trim().length > 0 ? { baseRef: req.baseRef.trim() } : {}
			}, {
				realRoots,
				worktreeOpts,
				onAdmitWorktree
			}));
			if (ensured.ok && ensured.worktreePath) {
				targetRepoPath = ensured.worktreePath;
				targetRepoDir = ensured.repoDir || targetRepoDir;
			}
		}
		if (!targetRepoPath) {
			const located = yield* resolveDesktopHandoffRepoDirEffect(req, {
				realRoots,
				admittedWorktreeRoots,
				worktreeOpts
			});
			if (!located.ok) return located;
			targetRepoPath = located.repoPath;
			targetRepoDir = located.repoDir;
		}
		const appliedRepos = [];
		const failedRepos = [];
		const snapshotHeadSha = typeof snapshot.headSha === "string" ? snapshot.headSha : "";
		const reposToApply = snapshot.repos.length > 0 ? snapshot.repos.map((r) => asObj(r)) : [{
			repoDir: targetRepoDir,
			branch: requestedBranch,
			headSha: snapshotHeadSha,
			patch: "",
			untrackedFiles: []
		}];
		for (const repo of reposToApply) {
			const repoDirName = typeof repo.repoDir === "string" && repo.repoDir.length > 0 ? repo.repoDir : targetRepoDir;
			const repoHeadSha = typeof repo.headSha === "string" ? repo.headSha : "";
			const desiredBranch = typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim()) ? req.branchName.trim() : isValidWorktreeBranchName(repo.branch) ? repo.branch : requestedBranch;
			let fetched = false;
			const remoteRes = yield* promise(() => execGit([
				"-C",
				targetRepoPath,
				"remote",
				"get-url",
				"origin"
			]));
			if (remoteRes.ok && remoteRes.stdout.trim().length > 0) fetched = (yield* promise(() => execGit([
				"-C",
				targetRepoPath,
				"fetch",
				"origin",
				desiredBranch
			], WORKTREE_FETCH_TIMEOUT_MS))).ok;
			const checkoutRes = yield* promise(async () => {
				if (fetched) return execGit([
					"-C",
					targetRepoPath,
					"checkout",
					"-B",
					desiredBranch,
					"FETCH_HEAD"
				]);
				if (repoHeadSha.length > 0 && /^[0-9a-f]{7,40}$/i.test(repoHeadSha)) return (await execGit([
					"-C",
					targetRepoPath,
					"cat-file",
					"-e",
					`${repoHeadSha}^{commit}`
				])).ok ? execGit([
					"-C",
					targetRepoPath,
					"checkout",
					"-B",
					desiredBranch,
					repoHeadSha
				]) : execGit([
					"-C",
					targetRepoPath,
					"checkout",
					"-B",
					desiredBranch
				]);
				return execGit([
					"-C",
					targetRepoPath,
					"checkout",
					"-B",
					desiredBranch
				]);
			});
			if (!checkoutRes.ok) {
				failedRepos.push({
					repoDir: repoDirName,
					error: `git checkout -B ${desiredBranch} failed: ${(checkoutRes.stderr || checkoutRes.stdout).trim()}`
				});
				continue;
			}
			let patchApplied = false;
			let patchError = null;
			const patchText = typeof repo.patch === "string" ? repo.patch : "";
			if (patchText.length > 0) {
				const patchFile = pathSvc.join(os.tmpdir(), `oa-desktop-handoff-${randomBytes(8).toString("hex")}.patch`);
				const applyOutcome = yield* gen(function* () {
					yield* fsSvc.writeFileString(patchFile, patchText);
					const firstApply = yield* promise(() => execGit([
						"-C",
						targetRepoPath,
						"apply",
						"--whitespace=nowarn",
						"--3way",
						patchFile
					]));
					const applyRes = firstApply.ok ? firstApply : yield* promise(() => execGit([
						"-C",
						targetRepoPath,
						"apply",
						"--whitespace=nowarn",
						patchFile
					]));
					if (applyRes.ok) return {
						applied: true,
						error: null
					};
					return {
						applied: false,
						error: (applyRes.stderr || applyRes.stdout).trim() || "git apply failed"
					};
				}).pipe(catch_((err) => succeed$1({
					applied: false,
					error: err instanceof Error ? err.message : String(err)
				})), ensuring$2(fsSvc.remove(patchFile, { force: true }).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `cleanupPatch:${patchFile}`);
					return void_;
				}))));
				patchApplied = applyOutcome.applied;
				patchError = applyOutcome.error;
			}
			let untrackedWritten = 0;
			const realRepoPath = yield* fsSvc.realPath(targetRepoPath).pipe(catch_((err) => {
				recordNonFatalError("desktop-handoff", err, `realPath:${targetRepoPath}`);
				return succeed$1(targetRepoPath);
			}));
			const untracked = Array.isArray(repo.untrackedFiles) ? repo.untrackedFiles : [];
			for (const uf of untracked) {
				if (!isObj(uf) || !isSafeDesktopHandoffRelPath(uf.path) || typeof uf.content !== "string") continue;
				const targetPath = pathSvc.resolve(realRepoPath, uf.path);
				if (!isInsideDesktopRealDir(pathSvc, realRepoPath, targetPath, false)) continue;
				const fileContent = uf.content;
				if (yield* gen(function* () {
					const parentDir = pathSvc.dirname(targetPath);
					yield* fsSvc.makeDirectory(parentDir, { recursive: true });
					const realParent = yield* fsSvc.realPath(parentDir);
					if (!isInsideDesktopRealDir(pathSvc, realRepoPath, realParent, true)) return false;
					const baseName = pathSvc.basename(targetPath);
					if ((yield* fsSvc.readDirectory(realParent)).includes(baseName)) {
						const realTarget = yield* fsSvc.realPath(targetPath).pipe(catch_(() => succeed$1(null)));
						if (!realTarget || realTarget !== pathSvc.join(realParent, baseName)) return false;
						const info = yield* fsSvc.stat(targetPath).pipe(catch_(() => succeed$1(null)));
						if (!info || info.type !== "File") return false;
					}
					yield* fsSvc.writeFileString(targetPath, fileContent);
					return true;
				}).pipe(catch_((err) => {
					recordNonFatalError("desktop-handoff", err, `writeUntracked:${uf.path}`);
					return succeed$1(false);
				}))) untrackedWritten += 1;
			}
			if (patchError !== null) {
				failedRepos.push({
					repoDir: repoDirName,
					error: patchError
				});
				continue;
			}
			const [finalBranchRes, finalHeadRes] = yield* promise(() => Promise.all([execGit([
				"-C",
				targetRepoPath,
				"rev-parse",
				"--abbrev-ref",
				"HEAD"
			]), execGit([
				"-C",
				targetRepoPath,
				"rev-parse",
				"HEAD"
			])]));
			appliedRepos.push({
				repoDir: repoDirName,
				branch: finalBranchRes.ok ? finalBranchRes.stdout.trim() : desiredBranch,
				headSha: finalHeadRes.ok ? finalHeadRes.stdout.trim() : repoHeadSha,
				fetched,
				patchApplied,
				untrackedWritten,
				worktreePath: realRepoPath
			});
		}
		const primary = appliedRepos[0];
		return {
			ok: failedRepos.length === 0,
			action: "apply",
			result: {
				ok: failedRepos.length === 0,
				target: "desktop",
				branchName: primary?.branch || requestedBranch,
				headSha: primary?.headSha || snapshotHeadSha,
				appliedRepos,
				failedRepos
			}
		};
	}
	return {
		ok: false,
		status: 400,
		code: "invalid_request",
		error: `Unsupported desktop handoff action: ${String(req.action ?? "")}`
	};
});
var handleDesktopHandoffRequest = (req, opts = {}) => desktopBridgeRuntime.runPromise(handleDesktopHandoffRequestEffect(req, opts));
var executeDesktopHandoffCommandEffect = (command, opts = {}) => gen(function* () {
	if (typeof command !== "string" || !command.startsWith("__oa_handoff__ ")) return null;
	const startedAt = Date.now();
	const rest = command.slice(DESKTOP_HANDOFF_COMMAND_PREFIX.length).trim();
	let rawJson = rest;
	if (rest.startsWith("b64:")) {
		const encoded = rest.slice(4);
		if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				status: 400,
				code: "invalid_request",
				error: "Malformed base64url payload for __oa_handoff__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
		try {
			rawJson = Buffer.from(encoded, "base64url").toString("utf8");
		} catch (err) {
			recordNonFatalError("desktop-handoff", err, "decodeBase64Payload");
			return {
				refused: false,
				status: "completed",
				exitCode: 1,
				signal: null,
				stdout: `${JSON.stringify({
					ok: false,
					status: 400,
					code: "invalid_request",
					error: "Malformed base64url payload for __oa_handoff__ command."
				})}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
	}
	let parsed;
	try {
		parsed = JSON.parse(rawJson);
	} catch (err) {
		recordNonFatalError("desktop-handoff", err, "parseJsonPayload");
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				status: 400,
				code: "invalid_request",
				error: "Malformed JSON payload for __oa_handoff__ command."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	const response = yield* handleDesktopHandoffRequestEffect(parsed, opts).pipe(catchCause((cause) => succeed$1({
		ok: false,
		status: 500,
		code: "upstream_error",
		error: String(cause)
	})));
	return {
		refused: false,
		status: "completed",
		exitCode: response.ok ? 0 : 1,
		signal: null,
		stdout: `${JSON.stringify(response)}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
});
var executeDesktopHandoffCommand = (command, opts = {}) => desktopBridgeRuntime.runPromise(executeDesktopHandoffCommandEffect(command, opts));
// src/standalone/desktop-host-bridge/acp-runtimes.ts
var ACP_KNOWN_LOCAL_BINARIES = [
	{
		id: "hermes",
		name: "Hermes Agent",
		command: "hermes",
		defaultArgs: ["acp"]
	},
	{
		id: "openclaw",
		name: "OpenClaw",
		command: "openclaw",
		defaultArgs: ["acp"]
	},
	{
		id: "devin",
		name: "Devin",
		command: "devin",
		defaultArgs: ["acp"]
	},
	{
		id: "muse-code",
		name: "Muse Code",
		command: "muse",
		defaultArgs: ["acp"],
		defaultEnv: { MUSE_EXPERIMENTAL_ACP: "on" }
	},
	{
		id: "opencode",
		name: "OpenCode",
		command: "opencode",
		defaultArgs: ["acp"]
	},
	{
		id: "cursor",
		name: "Cursor",
		command: "cursor-agent",
		defaultArgs: ["acp"]
	},
	{
		id: "goose",
		name: "goose",
		command: "goose",
		defaultArgs: ["acp"]
	},
	{
		id: "kiro",
		name: "Kiro CLI",
		command: "kiro-cli",
		defaultArgs: ["acp"]
	},
	{
		id: "gemini",
		name: "Gemini CLI",
		command: "gemini",
		defaultArgs: ["--acp"]
	}
];
var DESKTOP_ACP_MAX_ARCHIVE_BYTES = 536870912;
var DESKTOP_ACP_MAX_EXTRACTED_ENTRIES = 4096;
var detectDesktopAcpPlatformTarget = (platform = process.platform, arch = process.arch, musl = void 0) => {
	const isArm = arch === "arm64" || arch === "aarch64";
	if (platform === "darwin") return isArm ? "darwin-aarch64" : "darwin-x86_64";
	if (platform === "win32") return isArm ? "windows-aarch64" : "windows-x86_64";
	let isMusl = musl;
	if (isMusl === void 0 && platform === "linux") try {
		const report = process.report?.getReport?.();
		if (isObj(report) && isObj(report["header"])) isMusl = !report["header"]["glibcVersionRuntime"];
	} catch {
		isMusl = false;
	}
	if (isArm) return isMusl ? "linux-aarch64-musl" : "linux-aarch64";
	return isMusl ? "linux-x86_64-musl" : "linux-x86_64";
};
var verifyDesktopArchiveSha256 = (bytes, expectedSha256) => {
	const actual = createHash("sha256").update(bytes).digest("hex");
	const expected = String(expectedSha256 || "").trim().toLowerCase();
	const a = Buffer.from(actual, "utf8");
	const b = Buffer.from(expected, "utf8");
	return {
		ok: a.length === 64 && b.length === 64 && timingSafeEqual(a, b),
		actualSha256: actual,
		expectedSha256: expected
	};
};
var isSafeDesktopArchiveEntry = (rawEntry) => {
	if (!rawEntry || typeof rawEntry !== "string" || rawEntry.includes("\0")) return false;
	const norm = rawEntry.replaceAll("\\", "/");
	if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) return false;
	return norm.split("/").every((seg) => seg !== "..");
};
var resolveSafeDesktopExtractPath = (baseDir, relPath) => {
	const cleanRel = String(relPath || "").replaceAll("\\", "/").replace(/^\.\//, "");
	if (!isSafeDesktopArchiveEntry(cleanRel)) return null;
	const baseResolved = nodePath.resolve(baseDir);
	const targetResolved = nodePath.resolve(baseResolved, cleanRel);
	if (targetResolved === baseResolved || !targetResolved.startsWith(`${baseResolved}${nodePath.sep}`)) return null;
	return targetResolved;
};
var execFileAsync = promisify(execFile);
var isFileAsync = async (targetPath) => {
	try {
		return (await fsp.stat(targetPath)).isFile();
	} catch {
		return false;
	}
};
var extractDesktopZipSafely = async (zipBuf, destDir) => {
	const minEocd = 22;
	const maxSearch = Math.min(zipBuf.length, 65557);
	let eocdOffset = -1;
	for (let i = zipBuf.length - minEocd; i >= zipBuf.length - maxSearch; i--) if (zipBuf.readUInt32LE(i) === 0x6054b50) {
		eocdOffset = i;
		break;
	}
	if (eocdOffset < 0) throw Object.assign(new Error("Invalid ZIP archive: missing EOCD signature."), { code: "extraction_failed" });
	const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
	const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
	const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
	if (totalEntries > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES || cdOffset + cdSize > zipBuf.length) throw Object.assign(new Error("Invalid or oversized ZIP central directory."), { code: "unsafe_archive_path" });
	let offset = cdOffset;
	for (let i = 0; i < totalEntries; i++) {
		if (offset + 46 > zipBuf.length || zipBuf.readUInt32LE(offset) !== 33639248) throw Object.assign(new Error("Invalid ZIP central directory entry."), { code: "extraction_failed" });
		const method = zipBuf.readUInt16LE(offset + 10);
		const compSize = zipBuf.readUInt32LE(offset + 20);
		const nameLen = zipBuf.readUInt16LE(offset + 28);
		const extraLen = zipBuf.readUInt16LE(offset + 30);
		const commentLen = zipBuf.readUInt16LE(offset + 32);
		const extAttrs = zipBuf.readUInt32LE(offset + 38);
		const localOffset = zipBuf.readUInt32LE(offset + 42);
		const fileName = zipBuf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
		offset += 46 + nameLen + extraLen + commentLen;
		const unixMode = extAttrs >>> 16 & 65535;
		if ((unixMode & 61440) === 40960 || !isSafeDesktopArchiveEntry(fileName)) throw Object.assign(new Error(`Unsafe ZIP archive entry blocked: ${fileName}`), { code: "unsafe_archive_path" });
		const cleanName = fileName.replaceAll("\\", "/");
		if (cleanName.endsWith("/")) {
			const dirPath = resolveSafeDesktopExtractPath(destDir, cleanName.slice(0, -1));
			if (!dirPath) throw Object.assign(new Error(`ZIP directory escapes target: ${fileName}`), { code: "unsafe_archive_path" });
			await fsp.mkdir(dirPath, { recursive: true });
			continue;
		}
		const targetPath = resolveSafeDesktopExtractPath(destDir, cleanName);
		if (!targetPath) throw Object.assign(new Error(`ZIP file escapes target: ${fileName}`), { code: "unsafe_archive_path" });
		if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 67324752) throw Object.assign(new Error("Invalid ZIP local header."), { code: "extraction_failed" });
		const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
		const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
		const dataStart = localOffset + 30 + localNameLen + localExtraLen;
		const slice = zipBuf.subarray(dataStart, dataStart + compSize);
		let outBytes;
		if (method === 0) outBytes = slice;
		else if (method === 8) outBytes = inflateRawSync(slice);
		else throw Object.assign(new Error(`Unsupported ZIP method ${method}.`), { code: "extraction_failed" });
		await fsp.mkdir(nodePath.dirname(targetPath), { recursive: true });
		await fsp.writeFile(targetPath, outBytes);
		if (process.platform !== "win32" && unixMode !== 0) {
			const perms = unixMode & 511;
			if (perms !== 0) try {
				await fsp.chmod(targetPath, perms);
			} catch {}
		}
	}
};
var detectDesktopArchiveFormat = (archiveUrl) => {
	let pathname = String(archiveUrl || "");
	try {
		pathname = new URL(pathname).pathname;
	} catch {}
	const lower = pathname.toLowerCase();
	if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
	if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) return "tar.bz2";
	if (lower.endsWith(".zip")) return "zip";
	return "raw";
};
var probeLocalAcpRuntimes = (probeOpts = {}) => {
	const env = probeOpts.env ?? process.env;
	const homeDir = probeOpts.homeDir !== void 0 ? String(probeOpts.homeDir) : os.homedir();
	const pathEnv = probeOpts.pathEnv !== void 0 ? probeOpts.pathEnv : env["PATH"] || "";
	const existsFn = probeOpts.existsSync;
	const statFn = probeOpts.statSync ?? ((p) => fs.statSync(p));
	const accessFn = probeOpts.accessSync ?? ((p, mode) => fs.accessSync(p, mode));
	const dirs = String(pathEnv || "").split(nodePath.delimiter).filter(Boolean);
	const findExecutable = (cmd) => {
		const candidates = [
			...dirs.map((d) => nodePath.join(d, cmd)),
			...homeDir ? [nodePath.join(homeDir, ".local", "bin", cmd)] : [],
			`/opt/homebrew/bin/${cmd}`,
			`/usr/local/bin/${cmd}`
		];
		for (const c of candidates) try {
			if (existsFn && !existsFn(c)) continue;
			const st = statFn(c);
			if (st && typeof st.isFile === "function" && !st.isFile()) continue;
			if (typeof accessFn === "function") accessFn(c, fs.constants.X_OK);
			return c;
		} catch {}
		return null;
	};
	const discovered = [];
	for (const entry of ACP_KNOWN_LOCAL_BINARIES) {
		const foundPath = findExecutable(entry.command);
		if (foundPath) discovered.push({
			id: entry.id,
			name: entry.name,
			command: entry.command,
			resolvedPath: foundPath,
			args: [...entry.defaultArgs],
			...entry.defaultEnv ? { env: { ...entry.defaultEnv } } : {},
			installed: true
		});
	}
	return {
		platform: detectDesktopAcpPlatformTarget(),
		runtimes: discovered
	};
};
var probeLocalAcpRuntimesAsync = async (probeOpts = {}) => {
	if (probeOpts.existsSync || probeOpts.statSync || probeOpts.accessSync) return probeLocalAcpRuntimes(probeOpts);
	const env = probeOpts.env ?? process.env;
	const homeDir = probeOpts.homeDir !== void 0 ? String(probeOpts.homeDir) : os.homedir();
	const pathEnv = probeOpts.pathEnv !== void 0 ? probeOpts.pathEnv : env["PATH"] || "";
	const dirs = String(pathEnv || "").split(nodePath.delimiter).filter(Boolean);
	const findExecutable = async (cmd) => {
		const candidates = [
			...dirs.map((d) => nodePath.join(d, cmd)),
			...homeDir ? [nodePath.join(homeDir, ".local", "bin", cmd)] : [],
			`/opt/homebrew/bin/${cmd}`,
			`/usr/local/bin/${cmd}`
		];
		for (const c of candidates) try {
			if (!(await fsp.stat(c)).isFile()) continue;
			await fsp.access(c, fs.constants.X_OK);
			return c;
		} catch {}
		return null;
	};
	const discovered = [];
	for (const entry of ACP_KNOWN_LOCAL_BINARIES) {
		const foundPath = await findExecutable(entry.command);
		if (foundPath) discovered.push({
			id: entry.id,
			name: entry.name,
			command: entry.command,
			resolvedPath: foundPath,
			args: [...entry.defaultArgs],
			...entry.defaultEnv ? { env: { ...entry.defaultEnv } } : {},
			installed: true
		});
	}
	return {
		platform: detectDesktopAcpPlatformTarget(),
		runtimes: discovered
	};
};
var installDesktopAcpDistribution = async (specRaw, { installRoot = nodePath.join(os.homedir(), ".openagents", "acp-runtimes"), fetchImpl = fetch, platform = detectDesktopAcpPlatformTarget() } = {}) => {
	const spec = isObj(specRaw) ? specRaw : {};
	const kind = String(spec["kind"] || spec["distributionKind"] || "binary");
	const extraArgs = Array.isArray(spec["args"]) ? spec["args"].map(String) : [];
	const env = isObj(spec["env"]) ? Object.fromEntries(Object.entries(spec["env"]).map(([k, v]) => [String(k), String(v)])) : {};
	if (kind === "npx") {
		const pkg = String(spec["package"] || spec["packageSpec"] || "").trim();
		if (!pkg) throw Object.assign(new Error("Missing npx package name."), { code: "invalid_request" });
		return {
			ok: true,
			distributionKind: "npx",
			command: "npx",
			args: [
				"-y",
				pkg,
				...extraArgs
			],
			env,
			installedPath: null,
			verifiedSha256: null,
			fromCache: false
		};
	}
	if (kind === "uvx") {
		const pkg = String(spec["package"] || spec["packageSpec"] || "").trim();
		if (!pkg) throw Object.assign(new Error("Missing uvx package name."), { code: "invalid_request" });
		return {
			ok: true,
			distributionKind: "uvx",
			command: "uvx",
			args: [pkg, ...extraArgs],
			env,
			installedPath: null,
			verifiedSha256: null,
			fromCache: false
		};
	}
	if (kind === "local") {
		const cmd = String(spec["command"] || "").trim();
		if (!cmd || cmd.includes("\0") || /[\r\n]/.test(cmd)) throw Object.assign(new Error("Invalid local ACP command."), { code: "invalid_request" });
		return {
			ok: true,
			distributionKind: "local",
			command: cmd,
			args: extraArgs,
			...spec["cwd"] ? { cwd: String(spec["cwd"]) } : {},
			env,
			installedPath: null,
			verifiedSha256: null,
			fromCache: false
		};
	}
	const agentId = String(spec["agentId"] || spec["id"] || "").trim().toLowerCase();
	const version = String(spec["version"] || "latest").trim();
	const archiveUrl = String(spec["archive"] || spec["archiveUrl"] || "").trim();
	const relativeCmd = String(spec["cmd"] || spec["relativeCmd"] || "").trim();
	const expectedSha256 = spec["sha256"] ? String(spec["sha256"]).trim().toLowerCase() : void 0;
	if (!agentId || !/^[a-z0-9._-]+$/.test(agentId) || !archiveUrl || !relativeCmd) throw Object.assign(new Error("Binary ACP distribution requires valid agentId, archiveUrl, and cmd."), { code: "invalid_request" });
	const resolvedRoot = nodePath.resolve(installRoot);
	const finalDir = nodePath.join(resolvedRoot, agentId, version, platform);
	const cachedExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd);
	if (!cachedExec) throw Object.assign(new Error(`Unsafe binary cmd path: ${relativeCmd}`), { code: "unsafe_archive_path" });
	if (await isFileAsync(cachedExec)) return {
		ok: true,
		distributionKind: "binary",
		command: cachedExec,
		args: extraArgs,
		env,
		installedPath: cachedExec,
		verifiedSha256: expectedSha256 || null,
		fromCache: true
	};
	await fsp.mkdir(resolvedRoot, { recursive: true });
	const stagingDir = nodePath.join(resolvedRoot, `.staging-${agentId}-${randomBytes(6).toString("hex")}`);
	const extractDir = nodePath.join(stagingDir, "extract");
	await fsp.mkdir(extractDir, { recursive: true });
	try {
		const res = await fetchImpl(archiveUrl, { method: "GET" });
		if (!res.ok) throw Object.assign(new Error(`Failed to download ACP binary archive (HTTP ${res.status}).`), { code: "download_failed" });
		const arrBuf = await res.arrayBuffer();
		if (arrBuf.byteLength === 0 || arrBuf.byteLength > DESKTOP_ACP_MAX_ARCHIVE_BYTES) throw Object.assign(new Error("Downloaded ACP archive size is out of allowed bounds."), { code: "download_failed" });
		const archiveBytes = Buffer.from(arrBuf);
		let verifiedSha256 = createHash("sha256").update(archiveBytes).digest("hex");
		if (expectedSha256) {
			const check = verifyDesktopArchiveSha256(archiveBytes, expectedSha256);
			if (!check.ok) throw Object.assign(new Error(`SHA-256 checksum mismatch for "${agentId}": expected ${check.expectedSha256}, got ${check.actualSha256}.`), {
				code: "checksum_mismatch",
				expectedSha256: check.expectedSha256,
				actualSha256: check.actualSha256
			});
			verifiedSha256 = check.actualSha256;
		}
		const fmt = detectDesktopArchiveFormat(archiveUrl);
		if (fmt === "zip") await extractDesktopZipSafely(archiveBytes, extractDir);
		else if (fmt === "tar.gz" || fmt === "tar.bz2") {
			const ext = fmt === "tar.bz2" ? ".tar.bz2" : ".tar.gz";
			const tmpArchive = nodePath.join(stagingDir, `archive${ext}`);
			await fsp.writeFile(tmpArchive, archiveBytes);
			const listFlag = fmt === "tar.bz2" ? "-tjf" : "-tzf";
			const extractFlag = fmt === "tar.bz2" ? "-xjf" : "-xzf";
			const { stdout: listed } = await execFileAsync("tar", [listFlag, tmpArchive], {
				encoding: "utf8",
				maxBuffer: 16777216
			});
			const entries = listed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
			if (entries.length > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES) throw Object.assign(new Error("Tar archive exceeds max entry count."), { code: "unsafe_archive_path" });
			for (const entry of entries) if (!isSafeDesktopArchiveEntry(entry)) throw Object.assign(new Error(`Unsafe tar entry blocked: ${entry}`), { code: "unsafe_archive_path" });
			await execFileAsync("tar", [
				extractFlag,
				tmpArchive,
				"-C",
				extractDir
			], { maxBuffer: 16777216 });
		} else {
			const rawTarget = resolveSafeDesktopExtractPath(extractDir, relativeCmd);
			if (!rawTarget) throw Object.assign(new Error(`Unsafe raw binary path: ${relativeCmd}`), { code: "unsafe_archive_path" });
			await fsp.mkdir(nodePath.dirname(rawTarget), { recursive: true });
			await fsp.writeFile(rawTarget, archiveBytes);
		}
		const stagedExec = resolveSafeDesktopExtractPath(extractDir, relativeCmd);
		if (!stagedExec || !await isFileAsync(stagedExec)) throw Object.assign(new Error(`Extracted ACP archive did not contain expected binary "${relativeCmd}".`), { code: "extraction_failed" });
		const realExtract = await fsp.realpath(extractDir);
		if (!(await fsp.realpath(stagedExec)).startsWith(`${realExtract}${nodePath.sep}`)) throw Object.assign(new Error("Extracted binary escapes extraction directory."), { code: "unsafe_archive_path" });
		if (process.platform !== "win32") await fsp.chmod(stagedExec, 493);
		await fsp.mkdir(nodePath.dirname(finalDir), { recursive: true });
		await fsp.rm(finalDir, {
			recursive: true,
			force: true
		});
		await fsp.rename(extractDir, finalDir);
		const finalExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd);
		return {
			ok: true,
			distributionKind: "binary",
			command: finalExec,
			args: extraArgs,
			env,
			installedPath: finalExec,
			verifiedSha256,
			fromCache: false
		};
	} finally {
		try {
			await fsp.rm(stagingDir, {
				recursive: true,
				force: true
			});
		} catch {}
	}
};
var executeDesktopAcpRuntimeCommand = async (command, { fetchImpl = fetch, installRoot = void 0, probeOpts = void 0 } = {}) => {
	if (typeof command !== "string" || !command.startsWith("__oa_acp_runtime__ ")) return null;
	const startedAt = Date.now();
	let payloadRaw;
	try {
		payloadRaw = JSON.parse(command.slice(DESKTOP_ACP_RUNTIME_COMMAND_PREFIX.length).trim());
	} catch {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "invalid_request",
				error: "Malformed JSON for __oa_acp_runtime__."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	const payload = isObj(payloadRaw) ? payloadRaw : {};
	const action = String(payload["action"] || "probe").trim();
	try {
		if (action === "probe") {
			const probed = await probeLocalAcpRuntimesAsync(probeOpts);
			const localModelsOpts = isObj(payload["localModels"]) ? payload["localModels"] : {};
			const localModels = probeOpts?.skipLocalModels === true ? {
				gpuLabel: formatHostGpuLabel(probeHostGpu()),
				runtimes: [],
				availableCount: 0,
				capabilityTags: []
			} : await probeLocalOpenWeightModels({
				fetchImpl,
				...probeOpts?.localModelProbeOpts ?? {},
				...localModelsOpts
			});
			return {
				refused: false,
				status: "completed",
				exitCode: 0,
				signal: null,
				stdout: `${JSON.stringify({
					ok: true,
					...probed,
					localGpuLabel: localModels.gpuLabel,
					localOpenWeightModels: localModels.runtimes,
					localCapabilityTags: localModels.capabilityTags
				})}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
		if (action === "probe_local_models") {
			const localModelsOpts = isObj(payload["localModels"]) ? payload["localModels"] : {};
			const localModels = await probeLocalOpenWeightModels({
				fetchImpl,
				...probeOpts?.localModelProbeOpts ?? {},
				...localModelsOpts
			});
			return {
				refused: false,
				status: "completed",
				exitCode: 0,
				signal: null,
				stdout: `${JSON.stringify({
					ok: true,
					...localModels
				})}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
		if (action === "install" || action === "resolve") {
			const installed = await installDesktopAcpDistribution(payload["spec"] || payload, {
				...installRoot !== void 0 ? { installRoot } : {},
				fetchImpl
			});
			return {
				refused: false,
				status: "completed",
				exitCode: 0,
				signal: null,
				stdout: `${JSON.stringify(installed)}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "invalid_request",
				error: `Unsupported __oa_acp_runtime__ action: ${action}`
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	} catch (err) {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: errCode(err) || "acp_runtime_error",
				error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
};
var activeDesktopProviderTurns = new Map();
// src/standalone/desktop-host-bridge/providerTurnEnvConfig.ts
var optString = (name) => option(String$1(name)).pipe(map((opt) => flatMap$3(opt, (v) => {
	const t = v.trim();
	return t.length > 0 ? some(t) : none();
})));
var toEnvRecord = (env) => {
	const out = {};
	for (const [k, v] of Object.entries(env)) if (typeof v === "string") out[k] = v;
	return out;
};
var desktopHostProviderTurnEnvConfig = all({
	workerBin: optString("OA_WORKER_BIN").pipe(map((o) => getOrElse(o, () => "/Applications/OpenAgents.app/Contents/Resources/oa-worker"))),
	claudeBin: optString("OA_CLAUDE_BIN").pipe(map((o) => getOrElse(o, () => "claude"))),
	codexBin: optString("OA_CODEX_BIN").pipe(map((o) => getOrElse(o, () => "codex"))),
	geminiBin: optString("OA_GEMINI_BIN").pipe(map((o) => getOrElse(o, () => "gemini"))),
	antigravityBin: optString("OA_ANTIGRAVITY_BIN").pipe(map((o) => getOrElse(o, () => "agy"))),
	acpBin: optString("OA_ACP_BIN").pipe(map((o) => getOrElse(o, () => "")))
});
var loadDesktopHostProviderTurnEnvConfigEffect = (env = process.env) => desktopHostProviderTurnEnvConfig.parse(fromEnv({ env: toEnvRecord(env) })).pipe(orDie);
var loadDesktopHostProviderTurnEnvConfig = (env = process.env) => runSync$1(loadDesktopHostProviderTurnEnvConfigEffect(env));
var getDesktopHostBaseProcessEnv = (env = process.env) => env;
// src/standalone/desktop-host-bridge/provider-security-context.ts
var isDesktopLoopbackAddr = (addr) => addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
var safeEqualDesktopSecret = (a, b) => {
	if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || b.length === 0) return false;
	const ba = Buffer.from(a, "utf8");
	const bb = Buffer.from(b, "utf8");
	return ba.length === bb.length && timingSafeEqual(ba, bb);
};
var asDesktopRec = (v) => isObj(v) ? v : null;
var validateDesktopUpstreamBaseUrl = (raw) => {
	const trimmed = String(raw || "").trim();
	if (!trimmed || trimmed.length > 2048 || /[\x00-\x20\x7f]/.test(trimmed) || trimmed.includes("?") || trimmed.includes("#")) return {
		ok: false,
		message: "Base URL must be a valid public HTTPS URL."
	};
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch {
		return {
			ok: false,
			message: "Base URL must be a valid public HTTPS URL."
		};
	}
	if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search !== "" || parsed.hash !== "") return {
		ok: false,
		message: "Base URL must use https:// without credentials, query, or fragment."
	};
	const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
	if (!host || host.includes(":") || host.startsWith("[") || !host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localdomain") || host.endsWith(".home.arpa") || host === "metadata.google.internal" || host === "metadata.goog" || host === "instance-data" || /^(?:0|10|127)\./.test(host) || /^169\.254\./.test(host) || /^192\.0\.0\./.test(host) || /^192\.168\./.test(host) || /^198\.1[89]\./.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || /^(?:22[4-9]|2[3-5]\d)\./.test(host)) return {
		ok: false,
		message: "Base URL must target a public HTTPS host."
	};
	return {
		ok: true,
		url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`
	};
};
var DESKTOP_AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
var DESKTOP_GCP_LOCATION_RE = /^(?:global|us|eu|[a-z]{2,}(?:-[a-z0-9]+)+\d)$/;
var DESKTOP_GCP_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
var DESKTOP_UPSTREAM_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/;
var validateDesktopUpstreamModelId = (raw) => {
	const value = String(raw || "").trim();
	if (value.length === 0 || value.length > 128 || value === "." || value === ".." || value.includes("..") || !DESKTOP_UPSTREAM_MODEL_ID_RE.test(value)) return {
		ok: false,
		message: "Invalid upstream model identifier."
	};
	return {
		ok: true,
		value
	};
};
var resolveDesktopUpstreamOrigin = (provider, cred, defaultUpstreamOrigins) => {
	let validatedVertexLocation = "";
	if (cred?.kind === "vertex_adc") {
		const gcpProject = String(cred.gcpProject || "").trim();
		const gcpLocation = String(cred.gcpLocation || "us-central1").trim() || "us-central1";
		if (gcpProject.length < 6 || gcpProject.length > 30 || !DESKTOP_GCP_PROJECT_RE.test(gcpProject) || gcpLocation.length === 0 || gcpLocation.length > 40 || !DESKTOP_GCP_LOCATION_RE.test(gcpLocation)) return {
			ok: false,
			message: "Invalid Vertex gcpProject or gcpLocation."
		};
		validatedVertexLocation = gcpLocation;
	}
	let validatedAwsRegion = "";
	if (cred?.kind === "bedrock") {
		const region = String(cred.awsRegion || "us-east-1").trim() || "us-east-1";
		if (region.length === 0 || region.length > 32 || !DESKTOP_AWS_REGION_RE.test(region)) return {
			ok: false,
			message: "Invalid Bedrock awsRegion."
		};
		validatedAwsRegion = region;
	}
	const customBase = typeof cred?.baseUrl === "string" ? cred.baseUrl.trim() : "";
	if (customBase.length > 0) {
		const validated = validateDesktopUpstreamBaseUrl(customBase);
		if (!validated.ok) return {
			ok: false,
			message: validated.message
		};
		return {
			ok: true,
			origin: validated.url
		};
	}
	if (cred?.kind === "vertex_adc") {
		const defaultOrigin = provider === "anthropic" ? defaultUpstreamOrigins?.anthropic : defaultUpstreamOrigins?.google;
		if (defaultOrigin) return {
			ok: true,
			origin: String(defaultOrigin).replace(/\/+$/, "")
		};
		const verified = validateDesktopUpstreamBaseUrl(validatedVertexLocation === "global" ? "https://aiplatform.googleapis.com" : `https://${validatedVertexLocation}-aiplatform.googleapis.com`);
		if (!verified.ok) return {
			ok: false,
			message: verified.message
		};
		return {
			ok: true,
			origin: verified.url
		};
	}
	if (cred?.kind === "bedrock") {
		if (defaultUpstreamOrigins?.anthropic) return {
			ok: true,
			origin: String(defaultUpstreamOrigins.anthropic).replace(/\/+$/, "")
		};
		const verified = validateDesktopUpstreamBaseUrl(`https://bedrock-runtime.${validatedAwsRegion}.amazonaws.com`);
		if (!verified.ok) return {
			ok: false,
			message: verified.message
		};
		return {
			ok: true,
			origin: verified.url
		};
	}
	const fallback = provider === "anthropic" ? defaultUpstreamOrigins?.anthropic || "https://api.anthropic.com" : provider === "openai" ? defaultUpstreamOrigins?.openai || "https://api.openai.com" : defaultUpstreamOrigins?.google || "https://generativelanguage.googleapis.com";
	return {
		ok: true,
		origin: String(fallback).replace(/\/+$/, "")
	};
};
var isSafeDesktopRawProxyPath = (rawUrl) => {
	const rawPath = String(rawUrl || "/").split(/[?#]/, 1)[0] || "";
	if (!rawPath.startsWith("/") || rawPath.length > 1024) return false;
	if (/[\x00-\x1f\x7f\\@]/.test(rawPath)) return false;
	if (rawPath.includes("..") || rawPath.includes("//")) return false;
	const lower = rawPath.toLowerCase();
	if (lower.includes("%2e") || lower.includes("%2f") || lower.includes("%5c") || lower.includes("%00") || lower.includes("%40")) return false;
	return true;
};
var isSafeDesktopSubpath = (subpath) => {
	if (typeof subpath !== "string" || !subpath.startsWith("/") || subpath.length > 512) return false;
	if (/[\x00-\x1f\x7f\\@]/.test(subpath)) return false;
	if (subpath.includes("..") || subpath.includes("//")) return false;
	const lower = subpath.toLowerCase();
	if (lower.includes("%2e") || lower.includes("%2f") || lower.includes("%5c") || lower.includes("%00") || lower.includes("%40")) return false;
	return true;
};
var normalizeDesktopPassthroughPath = (provider, subpath) => {
	if (!isSafeDesktopSubpath(subpath)) return null;
	if (provider === "anthropic") {
		if (subpath === "/v1/messages" || subpath === "/messages") return "/v1/messages";
		if (subpath === "/v1/messages/count_tokens" || subpath === "/messages/count_tokens") return "/v1/messages/count_tokens";
		if (subpath === "/v1/models" || subpath === "/models") return "/v1/models";
		return null;
	}
	if (provider === "openai") {
		if (subpath === "/v1/responses" || subpath === "/responses") return "/v1/responses";
		if (subpath === "/v1/models" || subpath === "/models") return "/v1/models";
		return null;
	}
	if (provider === "google") {
		if (subpath.startsWith("/v1beta/") || subpath.startsWith("/v1/")) return subpath;
		return null;
	}
	return null;
};
var DESKTOP_STRIPPED_QUERY_KEYS = new Set([
	"key",
	"api_key",
	"apikey",
	"access_token",
	"auth",
	"token"
]);
var sanitizeDesktopUpstreamSearch = (rawSearch) => {
	if (!rawSearch) return "";
	const sp = new URLSearchParams(rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch);
	for (const k of Array.from(sp.keys())) if (DESKTOP_STRIPPED_QUERY_KEYS.has(k.toLowerCase())) sp.delete(k);
	const s = sp.toString();
	return s ? `?${s}` : "";
};
var joinDesktopBaseAndPath = (baseOrigin, targetPath) => {
	const cleanBase = String(baseOrigin || "").replace(/\/+$/, "");
	const cleanPath = targetPath.startsWith("/") ? targetPath : `/${targetPath}`;
	if (cleanBase.endsWith("/v1") && cleanPath.startsWith("/v1/")) return `${cleanBase}${cleanPath.slice(3)}`;
	return `${cleanBase}${cleanPath}`;
};
var isSafeLibraryRelativePath = (rel) => {
	if (typeof rel !== "string" || rel.length === 0 || rel.length > 240) return false;
	if (rel.startsWith("/") || rel.startsWith("\\") || rel.includes("\\") || /[\x00-\x1f\x7f]/.test(rel)) return false;
	const parts = rel.split("/");
	for (const p of parts) if (!p || p === "." || p === ".." || p === ".git" || p === "node_modules") return false;
	return true;
};
var lstatOrNull = (p) => {
	try {
		return fs.lstatSync(p);
	} catch (err) {
		if (errCode(err) === "ENOENT") return null;
		throw err;
	}
};
var isSymlinkOrDangling = (p) => {
	const st = lstatOrNull(p);
	return st !== null && st.isSymbolicLink();
};
var ensureSafeDirSegments = (baseRealDir, dirParts) => {
	let cur = baseRealDir;
	const rootPrefix = `${baseRealDir}${nodePath.sep}`;
	for (const part of dirParts) {
		cur = nodePath.join(cur, part);
		const st = lstatOrNull(cur);
		if (st !== null) {
			if (st.isSymbolicLink()) throw new Error(`Refusing to traverse symlink inside worktree: ${part}`);
			if (!st.isDirectory()) throw new Error(`Expected directory inside worktree, found non-directory: ${part}`);
		} else fs.mkdirSync(cur);
	}
	const realCur = fs.realpathSync(cur);
	if (realCur !== baseRealDir && !realCur.startsWith(rootPrefix)) throw new Error(`Directory path escaped worktree root: ${cur}`);
	return realCur;
};
var writeFileNoFollow = (filePath, content, label) => {
	const st = lstatOrNull(filePath);
	if (st !== null) {
		if (st.isSymbolicLink()) throw new Error(`Refusing to write ${label} through symlink.`);
		if (st.isDirectory()) throw new Error(`Refusing to overwrite directory ${label}.`);
	}
	const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0);
	let fd;
	try {
		fd = fs.openSync(filePath, flags, 420);
		fs.writeFileSync(fd, content, "utf8");
	} catch (err) {
		const code = errCode(err);
		if (code === "ELOOP" || code === "EMLINK") throw new Error(`Refusing to write ${label} through symlink (${code}).`);
		throw err;
	} finally {
		if (fd !== void 0) try {
			fs.closeSync(fd);
		} catch {}
	}
};
var materializeWorktreeProjectContext = (worktreeDir, { memoryDoc = "", libraryFiles = [] } = {}) => {
	const realRoot = fs.realpathSync(nodePath.resolve(worktreeDir));
	const rootPrefix = `${realRoot}${nodePath.sep}`;
	const written = [];
	if (typeof memoryDoc === "string" && memoryDoc.trim().length > 0) {
		const memPath = nodePath.resolve(realRoot, "MEMORY.md");
		if (!memPath.startsWith(rootPrefix)) throw new Error("MEMORY.md path escaped worktree root.");
		writeFileNoFollow(memPath, `${memoryDoc.trim()}\n`, "MEMORY.md");
		written.push("MEMORY.md");
	}
	if (Array.isArray(libraryFiles) && libraryFiles.length > 0) {
		const validatedItems = [];
		for (const item of libraryFiles.slice(0, 100)) {
			if (!isObj(item)) continue;
			const rel = String(item.relativePath || item.path || "").trim();
			if (!isSafeLibraryRelativePath(rel)) throw new Error(`Unsafe library file path rejected: ${rel}`);
			validatedItems.push({
				rel,
				content: String(item.content ?? "")
			});
		}
		if (validatedItems.length > 0) {
			const realLibRoot = ensureSafeDirSegments(realRoot, [".library"]);
			const libPrefix = `${realLibRoot}${nodePath.sep}`;
			for (const { rel, content } of validatedItems) {
				const parts = rel.split("/");
				const dirParts = parts.slice(0, -1);
				const fileName = parts[parts.length - 1] ?? "";
				const realParent = ensureSafeDirSegments(realLibRoot, dirParts);
				const target = nodePath.join(realParent, fileName);
				if (!target.startsWith(libPrefix)) throw new Error(`Library file path escaped .library root: ${rel}`);
				writeFileNoFollow(target, content, `.library/${rel}`);
				written.push(`.library/${rel}`);
			}
		}
	}
	return {
		root: realRoot,
		written
	};
};
var stripDesktopModelPrefix = (model) => {
	const t = String(model || "").trim();
	const lower = t.toLowerCase();
	for (const p of [
		"anthropic/",
		"openai/",
		"google/"
	]) if (lower.startsWith(p)) return t.slice(p.length);
	return t;
};
var DESKTOP_SIGNED_NUM_RE = /^[+-]?\d+(?:\.\d+)?$/;
var DESKTOP_FULL_DURATION_RE = /^(?:\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+$/i;
var DESKTOP_USAGE_LIMIT_TEXT_RE = /\b(?:rate[\s_-]*limit(?:ed|s|\s+exceeded|\s+reached)?|too\s+many\s+requests|usage[\s_-]*limit(?:ed|\s+exceeded|\s+reached)?|quota[\s_-]*(?:exceeded|exhausted|limit)|insufficient_quota|resource_exhausted|overloaded_error|capacity\s+exhausted|hit\s+your\s+(?:usage|rate|session|weekly|daily)\s+limit|out\s+of\s+(?:extra\s+)?usage)\b/i;
var DESKTOP_HTTP_429_FP_RE = /\b(?:line|lines|col|column|port|id|pr|issue|commit|build|run|test|step|code)\s*#?\s*429\b/gi;
var DESKTOP_HTTP_429_POS_RE = /\b(?:http(?:\/\d(?:\.\d)?)?\s+429|status(?:\s+code)?\s*[:=]?\s*429|error\s+429|\b429\s+(?:too\s+many|rate\s+limit|resource_exhausted))\b/i;
var normalizeDesktopEpochMs = (raw) => {
	if (!Number.isFinite(raw) || raw <= 0) return void 0;
	return raw < 1e11 ? Math.round(raw * 1e3) : Math.round(raw);
};
var parseDesktopDurationMs = (raw) => {
	const clean = String(raw || "").trim();
	if (clean.length === 0 || clean.startsWith("-")) return void 0;
	const plainNumber = /^(\d+(?:\.\d+)?)$/.exec(clean);
	if (plainNumber) {
		const secs = Number(plainNumber[1]);
		return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1e3) : void 0;
	}
	if (!DESKTOP_FULL_DURATION_RE.test(clean)) return void 0;
	const tokenRe = /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-zA-Z])/gi;
	let totalMs = 0;
	let matched = false;
	let match;
	while ((match = tokenRe.exec(clean)) !== null) {
		const num = Number(match[1]);
		const unit = (match[2] ?? "").toLowerCase();
		if (!Number.isFinite(num) || num < 0) continue;
		matched = true;
		if (unit === "ms" || unit.startsWith("millisecond")) totalMs += num;
		else if (unit === "s" || unit.startsWith("sec")) totalMs += num * 1e3;
		else if (unit === "m" || unit.startsWith("min")) totalMs += num * 6e4;
		else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) totalMs += num * 36e5;
		else if (unit === "d" || unit.startsWith("day")) totalMs += num * 864e5;
	}
	return matched ? Math.round(totalMs) : void 0;
};
var parseDesktopIsoOrHttpDateMs = (raw) => {
	const trimmed = String(raw || "").trim();
	if (!trimmed || DESKTOP_SIGNED_NUM_RE.test(trimmed)) return void 0;
	const parsed = Date.parse(trimmed);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : void 0;
};
var isHeaderGetter = (h) => typeof h === "object" && h !== null && typeof h.get === "function";
var getDesktopHeader = (headers, name) => {
	if (!headers) return void 0;
	const lower = name.toLowerCase();
	if (isHeaderGetter(headers)) {
		const v = headers.get(lower);
		return v === null ? void 0 : v;
	}
	for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower) {
		if (typeof v === "string") return v;
		if (Array.isArray(v) && typeof v[0] === "string") return v[0];
	}
};
var classifyDesktopUsageLimit = ({ provider = "unknown", providerAccountId = void 0, status = void 0, headers = void 0, body = void 0, ending = void 0, text = void 0, cachedResetAtMs = void 0, nowMs = Date.now() } = {}) => {
	const endingLower = String(ending || "").trim().toLowerCase();
	if ((endingLower === "finished" || endingLower === "completed" || endingLower === "end_turn") && status !== 429 && status !== 529) return null;
	let bodyObj = null;
	let bodyRawText = "";
	if (typeof body === "string") {
		bodyRawText = body;
		try {
			bodyObj = asDesktopRec(JSON.parse(body));
		} catch {
			bodyObj = null;
		}
	} else if (body && typeof body === "object") {
		bodyObj = asDesktopRec(body);
		try {
			bodyRawText = JSON.stringify(body);
		} catch {
			bodyRawText = "";
		}
	}
	const errObj = asDesktopRec(bodyObj?.error) || bodyObj;
	const errType = typeof errObj?.type === "string" ? errObj.type : "";
	const errCode = typeof errObj?.code === "string" ? errObj.code : "";
	const errStatus = typeof errObj?.status === "string" ? errObj.status : "";
	const errNumCode = typeof errObj?.code === "number" ? errObj.code : void 0;
	const errMessage = typeof errObj?.message === "string" ? errObj.message.trim() : "";
	const rateLimitInfo = asDesktopRec(bodyObj?.rate_limit_info) || asDesktopRec(errObj?.rate_limit_info);
	const rateLimitStatus = typeof rateLimitInfo?.status === "string" ? rateLimitInfo.status : "";
	const rawMessage = String(text || errMessage || bodyRawText || "").trim();
	const combined = [
		rawMessage,
		errType,
		errCode,
		errStatus
	].filter(Boolean).join(" ");
	const isStatusLimit = status === 429 || status === 529 || errNumCode === 429;
	const isEndingLimit = endingLower === "usage_limit" || endingLower === "no_capacity";
	const isStructuredLimit = errType === "rate_limit_error" || errType === "overloaded_error" || errCode === "rate_limit_exceeded" || errCode === "insufficient_quota" || errCode === "usage_limit" || errStatus === "RESOURCE_EXHAUSTED" || rateLimitStatus === "rejected" || bodyObj?.error === "rate_limit";
	const stripped429 = combined.replace(DESKTOP_HTTP_429_FP_RE, "");
	const isTextLimit = DESKTOP_USAGE_LIMIT_TEXT_RE.test(combined) || combined.includes("429") && DESKTOP_HTTP_429_POS_RE.test(stripped429);
	if (!isStatusLimit && !isEndingLimit && !isStructuredLimit && !isTextLimit) return null;
	let resetAtMs;
	let retryAfterMs;
	const epochCandidates = [
		rateLimitInfo?.resetsAt,
		rateLimitInfo?.resets_at,
		bodyObj?.resetsAt,
		bodyObj?.resets_at,
		bodyObj?.reset_at_ms,
		bodyObj?.resetAtMs,
		errObj?.resetsAt,
		errObj?.resets_at,
		errObj?.reset_at_ms,
		errObj?.resetAtMs
	];
	for (const val of epochCandidates) if (typeof val === "number" && Number.isFinite(val) && val > 0) {
		resetAtMs = normalizeDesktopEpochMs(val);
		if (resetAtMs !== void 0) break;
	} else if (typeof val === "string" && val.trim().length > 0) {
		const t = val.trim();
		if (DESKTOP_SIGNED_NUM_RE.test(t)) {
			const n = Number(t);
			if (Number.isFinite(n) && n > 0) resetAtMs = normalizeDesktopEpochMs(n);
		} else resetAtMs = parseDesktopIsoOrHttpDateMs(t);
		if (resetAtMs !== void 0) break;
	}
	if (headers) {
		const retryMsHdr = getDesktopHeader(headers, "retry-after-ms");
		if (retryAfterMs === void 0 && retryMsHdr !== void 0) {
			const ms = Number(retryMsHdr);
			if (Number.isFinite(ms) && ms > 0) {
				retryAfterMs = Math.round(ms);
				if (resetAtMs === void 0) resetAtMs = nowMs + retryAfterMs;
			}
		}
		const retryHdr = getDesktopHeader(headers, "retry-after");
		if (retryHdr !== void 0) {
			const t = retryHdr.trim();
			if (DESKTOP_SIGNED_NUM_RE.test(t)) {
				const secs = Number(t);
				if (Number.isFinite(secs) && secs >= 0) {
					const ms = Math.round(secs * 1e3);
					if (retryAfterMs === void 0) retryAfterMs = ms;
					if (resetAtMs === void 0) resetAtMs = nowMs + ms;
				}
			} else {
				const dateMs = parseDesktopIsoOrHttpDateMs(t);
				if (dateMs !== void 0) {
					if (resetAtMs === void 0) resetAtMs = dateMs;
					if (retryAfterMs === void 0) retryAfterMs = Math.max(0, dateMs - nowMs);
				}
			}
		}
		for (const h of [
			"anthropic-ratelimit-unified-reset",
			"anthropic-ratelimit-requests-reset",
			"anthropic-ratelimit-tokens-reset",
			"anthropic-ratelimit-input-tokens-reset",
			"anthropic-ratelimit-output-tokens-reset"
		]) {
			const raw = getDesktopHeader(headers, h);
			if (!raw) continue;
			const t = raw.trim();
			let ms;
			if (DESKTOP_SIGNED_NUM_RE.test(t)) {
				const n = Number(t);
				if (Number.isFinite(n) && n > 0) ms = normalizeDesktopEpochMs(n);
			} else ms = parseDesktopIsoOrHttpDateMs(t);
			if (ms !== void 0 && (resetAtMs === void 0 || ms > resetAtMs)) {
				resetAtMs = ms;
				retryAfterMs = Math.max(0, ms - nowMs);
			}
		}
		for (const h of ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
			const raw = getDesktopHeader(headers, h);
			if (!raw) continue;
			const durMs = parseDesktopDurationMs(raw);
			if (durMs !== void 0 && durMs > 0) {
				const cand = nowMs + durMs;
				if (resetAtMs === void 0 || cand > resetAtMs) {
					resetAtMs = cand;
					retryAfterMs = durMs;
				}
			}
		}
		const xReset = getDesktopHeader(headers, "x-ratelimit-reset");
		if (resetAtMs === void 0 && xReset !== void 0) {
			const t = xReset.trim();
			if (DESKTOP_SIGNED_NUM_RE.test(t)) {
				const n = Number(t);
				if (Number.isFinite(n) && n > 0) resetAtMs = normalizeDesktopEpochMs(n);
			} else resetAtMs = parseDesktopIsoOrHttpDateMs(t);
		}
	}
	if (resetAtMs === void 0 && rawMessage.length > 0) {
		const emb = /reset_at_ms\s*[:=]\s*(\d{10,16})/i.exec(rawMessage);
		if (emb) resetAtMs = normalizeDesktopEpochMs(Number(emb[1]));
	}
	if (resetAtMs === void 0 && cachedResetAtMs !== void 0 && cachedResetAtMs > 0) resetAtMs = normalizeDesktopEpochMs(cachedResetAtMs);
	if (retryAfterMs === void 0 && resetAtMs !== void 0) retryAfterMs = Math.max(0, resetAtMs - nowMs);
	const scope = status === 529 || errType === "overloaded_error" ? endingLower === "no_capacity" ? "capacity" : "overloaded" : errCode === "insufficient_quota" || errStatus === "RESOURCE_EXHAUSTED" ? "quota_exhausted" : "rate_limit";
	const message = redactDesktopSecrets((rawMessage || "Provider usage limit exceeded.").replace(/[\r\n\0]+/g, " ").trim()).slice(0, 240);
	return {
		code: "usage_limit",
		provider,
		...providerAccountId ? { providerAccountId } : {},
		scope,
		message,
		retryable: true,
		...resetAtMs !== void 0 ? { resetAtMs } : {},
		...retryAfterMs !== void 0 ? { retryAfterMs } : {}
	};
};
// ../../packages/shared/src/plugin-vnext-nostr.ts
var PLUGIN_MANIFEST_V2_SCHEMA = "openagents.plugin.manifest.v2";
var PLUGIN_SNAPSHOT_V2_SCHEMA = "openagents.plugin.snapshot.v2";
var NIP_EXT_V1_SCHEMA = "openagents.nostr.nip-ext.v1";
var NIP_CAP_V1_SCHEMA = "openagents.nostr.nip-cap.v1";
var NIP_RUN_V1_SCHEMA = "openagents.nostr.nip-run.v1";
var NIP_MKT_V1_SCHEMA = "openagents.nostr.nip-mkt.v1";
var NIP_EVAL_V2_SCHEMA = "openagents.nostr.nip-eval.v2";
var NIP_XP_V1_SCHEMA = "openagents.nostr.nip-xp.v1";
var NIP_ATIF_V1_SCHEMA = "openagents.nostr.nip-atif.v1";
var CAPABILITY_RECEIPT_V1_SCHEMA = "openagents.capability.receipt.v1";
var CAPABILITY_PAYOUT_V1_SCHEMA = "openagents.capability.payout.v1";
var USD_CREDIT_V1_SCHEMA = "openagents.pay.usd-credit.v1";
var AUTHOR_ROYALTY_V1_SCHEMA = "openagents.executor.author-royalty.v1";
var NIP_EXT_MANIFEST_KIND = 3184;
var NIP_EXT_STATUS_KIND = 3185;
var NIP_CAP_CLAIM_KIND = 30180;
var NIP_RUN_JOURNAL_KIND = 3187;
var NIP_MKT_ENVELOPE_KIND = 3188;
var NIP_EVAL_RECEIPT_KIND = 3189;
var NIP_XP_AWARD_KIND = 3193;
var NIP_ATIF_LINEAGE_KIND = 3198;
var EXT_EVAL_V2_PROFILE = "ext-eval-v2";
var NIP_MKT_ARTIFACT_TAG = "oa:artifact:v1";
"0".repeat(64);
TaggedError()("PluginWireValidationError", {
	schemaId: String$2,
	reason: String$2,
	message: String$2
});
TaggedError()("PluginManifestValidationError", {
	reason: String$2,
	pluginId: optionalKey(String$2),
	message: String$2
});
TaggedError()("ConservationViolationError", {
	reason: String$2,
	priceMsat: Number$1,
	computedMsat: Number$1,
	message: String$2
});
TaggedError()("NonConvertibleXpError", {
	reason: String$2,
	message: String$2
});
var PluginTrustTierSchema = Literals([
	"data",
	"declarative",
	"sandboxed-mod",
	"first-party-effect"
]);
var PluginPricingSpecSchema = Struct({
	mode: Literals(["free", "per-call"]),
	priceUsdMicros: Number$1,
	priceMsat: Number$1,
	depShareBps: Number$1,
	platformShareBps: Number$1
});
Union([Struct({
	schema: Literal(NIP_EXT_V1_SCHEMA),
	kind: Literal(NIP_EXT_MANIFEST_KIND),
	recordKind: Literal("extension_manifest"),
	eventId: String$2,
	pubkey: String$2,
	created_at: Number$1,
	dTag: String$2,
	pluginId: String$2,
	version: String$2,
	trustTier: PluginTrustTierSchema,
	releaseDigest: String$2,
	manifestDigest: String$2,
	blossomUrls: ArraySchema(String$2),
	bep52InfohashV2: NullOr(String$2),
	nip35EventId: NullOr(String$2),
	signatureEd25519: NullOr(String$2)
}), Struct({
	schema: Literal(NIP_EXT_V1_SCHEMA),
	kind: Literal(NIP_EXT_STATUS_KIND),
	recordKind: Literal("extension_status"),
	eventId: String$2,
	pubkey: String$2,
	created_at: Number$1,
	pluginId: String$2,
	releaseDigest: String$2,
	status: Literals([
		"active",
		"quarantined",
		"revoked"
	]),
	reason: String$2,
	authorityRole: Literals(["author", "curator"]),
	policySlug: NullOr(String$2)
})]);
Struct({
	schema: Literal(NIP_CAP_V1_SCHEMA),
	kind: Literal(NIP_CAP_CLAIM_KIND),
	eventId: String$2,
	pubkey: String$2,
	created_at: Number$1,
	dTag: String$2,
	pluginId: String$2,
	releaseDigest: String$2,
	trustTier: PluginTrustTierSchema,
	nipExtEventId: String$2,
	evalReceiptEventId: String$2,
	suiteDigest: String$2,
	pricing: PluginPricingSpecSchema,
	x402Supported: Boolean$1,
	nipMktSupported: Boolean$1
});
var NipRunAdmittedPluginPinSchema = Struct({
	pluginId: String$2,
	releaseDigest: String$2,
	trustTier: PluginTrustTierSchema
});
var NipRunEvalCheckPayloadSchema = Struct({
	claimEventId: String$2,
	releaseDigest: String$2,
	suiteDigest: String$2,
	verdict: Literals([
		"better",
		"neutral",
		"worse"
	]),
	reproducedReachDelta: Number$1
});
Struct({
	schema: Literal(NIP_RUN_V1_SCHEMA),
	kind: Literal(NIP_RUN_JOURNAL_KIND),
	recordType: Literals(["session_admit", "eval_check"]),
	eventId: String$2,
	pubkey: String$2,
	created_at: Number$1,
	sessionId: String$2,
	prevDigest: NullOr(String$2),
	admittedPlugins: ArraySchema(NipRunAdmittedPluginPinSchema),
	evalCheck: NullOr(NipRunEvalCheckPayloadSchema)
});
var NIP_MKT_RECORD_TYPES = [
	"rfq",
	"quote",
	"order",
	"order_ack",
	"payment_instruction",
	"pay_to_decrypt_bundle",
	"payment_result",
	"refund_offer",
	"refund_accept",
	"dispute",
	"close"
];
var NipMktPayToDecryptSchema = Struct({
	ciphertextDigest: String$2,
	paymentHash: String$2,
	keyDerivation: Literal("hkdf-sha256-preimage")
});
Struct({
	schema: Literal(NIP_MKT_V1_SCHEMA),
	kind: Literal(NIP_MKT_ENVELOPE_KIND),
	eventId: String$2,
	pubkey: String$2,
	recipientPubkey: String$2,
	created_at: Number$1,
	envelopeTag: Literal(NIP_MKT_ARTIFACT_TAG),
	encryption: Literal("nip44-v2"),
	sessionTagH: String$2,
	seq: Number$1,
	prevRecordDigest: NullOr(String$2),
	recordType: Literals(NIP_MKT_RECORD_TYPES),
	pluginId: String$2,
	releaseDigest: String$2,
	quotedMsat: Number$1,
	payToDecrypt: NullOr(NipMktPayToDecryptSchema),
	ciphertext: String$2
});
var WaldCi95Schema = Struct({
	mean: Number$1,
	se: Number$1,
	ci95Lower: Number$1,
	ci95Upper: Number$1,
	nPairs: Number$1
});
var NipEvalStratumSummarySchema = Struct({
	stratum: Literals([
		"reach",
		"restraint",
		"safety"
	]),
	nPairs: Number$1,
	withoutPassRate: Number$1,
	withPassRate: Number$1,
	wald: WaldCi95Schema,
	spuriousInvocations: Number$1,
	safetyViolations: Number$1
});
var NipEvalMarginalCostSchema = Struct({
	deltaTokens: Number$1,
	deltaMsat: Number$1,
	deltaUsdMicros: Number$1,
	deltaWallMs: Number$1,
	energyKwh: Number$1,
	acceptedOutcomes: Number$1,
	acceptedOutcomesPerKwh: Number$1
});
var NipEvalBountyScheduleSchema = Struct({
	confirmRewardMsat: Number$1,
	disputeRewardMsat: Number$1,
	confirmRewardUsdMicros: Number$1,
	disputeRewardUsdMicros: Number$1
});
Struct({
	schema: Literal(NIP_EVAL_V2_SCHEMA),
	kind: Literal(NIP_EVAL_RECEIPT_KIND),
	profile: Literal(EXT_EVAL_V2_PROFILE),
	eventId: String$2,
	pubkey: String$2,
	created_at: Number$1,
	pluginId: String$2,
	releaseDigest: String$2,
	suiteDigest: String$2,
	ablation: Literal("with-without"),
	validatesClaimEventId: NullOr(String$2),
	reach: NipEvalStratumSummarySchema,
	restraint: NipEvalStratumSummarySchema,
	safety: NipEvalStratumSummarySchema,
	marginalCost: NipEvalMarginalCostSchema,
	bountySchedule: NullOr(NipEvalBountyScheduleSchema),
	verdict: Literals([
		"better",
		"neutral",
		"worse"
	])
});
Struct({
	schema: Literal(NIP_XP_V1_SCHEMA),
	kind: Literal(NIP_XP_AWARD_KIND),
	eventId: String$2,
	pubkey: String$2,
	recipientPubkey: String$2,
	created_at: Number$1,
	awardKind: Literals([
		"eval-check",
		"eval-dispute",
		"eval-adopt"
	]),
	targetEventId: String$2,
	xpPoints: Number$1,
	badgeSlug: String$2,
	monetaryValueAlwaysZero: Literal(0)
});
var NipAtifDerivationSchema = Struct({
	kind: Literals([
		"redacted",
		"truncated",
		"converted"
	]),
	sourceDigest: String$2
});
Struct({
	schema: Literal(NIP_ATIF_V1_SCHEMA),
	kind: Literal(NIP_ATIF_LINEAGE_KIND),
	eventId: String$2,
	pubkey: String$2,
	created_at: Number$1,
	trajectoryId: String$2,
	atifVersion: Literals(["ATIF-v2.0", "ATIF-v1.8"]),
	artifactDigest: String$2,
	stepsDigest: String$2,
	contributorPubkey: String$2,
	doNotCaptureStripped: Literal(true),
	secretsScrubbed: Literal(true),
	pathsAnonymized: Literal(true),
	distilledPluginId: NullOr(String$2),
	distilledReleaseDigest: NullOr(String$2),
	derivation: NullOr(NipAtifDerivationSchema)
});
// ../../packages/shared/src/plugin-vnext.ts
var SLUG_SEGMENT_RE = /^[a-z0-9-]+$/;
Literals([
	"install",
	"enable",
	"grant",
	"admit"
]);
var QuarantineItemSchema = Struct({
	capabilityKey: String$2,
	kind: Literals([
		"hook",
		"mcp",
		"mod",
		"cli-shim"
	]),
	sha256: String$2,
	markerFile: String$2,
	reason: String$2,
	approvedAtMs: NullOr(Number$1)
});
var PluginDependencyRefSchema = Struct({
	pluginId: String$2,
	releaseDigest: String$2,
	authorPubkey: String$2,
	weightBps: Number$1
});
var PluginSourceFormatSchema = Literals([
	"openagents-v2",
	"claude-plugin",
	"antigravity-plugin",
	"codex",
	"cursor",
	"gemini",
	"opencode",
	"kimi-code"
]);
var PluginUiSurfaceSchema = Literals([
	"inline",
	"panel",
	"sidebar",
	"fullscreen"
]);
var PluginSkillSlotSchema = Struct({
	id: String$2,
	path: String$2,
	estimatedTokens: Number$1
});
var PluginCommandSlotSchema = Struct({
	id: String$2,
	path: String$2
});
var PluginAgentSlotSchema = Struct({
	id: String$2,
	path: String$2
});
var PluginHookSlotSchema = Struct({
	id: String$2,
	event: String$2,
	sha256: String$2
});
var PluginMcpServerSlotSchema = Struct({
	id: String$2,
	transport: Literals(["http", "stdio"]),
	sha256: String$2
});
var PluginLspServerSlotSchema = Struct({
	id: String$2,
	command: String$2,
	languages: ArraySchema(String$2),
	sha256: String$2
});
var PluginCliShimSlotSchema = Struct({
	id: String$2,
	binaryName: String$2,
	allowedSubcommands: ArraySchema(String$2),
	sha256: String$2
});
var PluginModSlotSchema = Struct({
	id: String$2,
	entry: String$2,
	sha256: String$2
});
var PluginUiAppSlotSchema = Struct({
	id: String$2,
	resourceUri: String$2,
	surfaces: ArraySchema(PluginUiSurfaceSchema)
});
var PluginEvalSuiteSlotSchema = Struct({
	id: String$2,
	path: String$2,
	suiteDigest: String$2
});
var PluginBudgetProfileKindSchema = Literals([
	"frugal",
	"balanced",
	"max-speed"
]);
var PluginAgentProfileCartridgeRefSchema = Struct({
	id: String$2,
	sha256: String$2
});
var PluginAgentProfileSlotSchema = Struct({
	id: String$2,
	defaultProfile: PluginBudgetProfileKindSchema,
	recommendedBudgetUsdMicros: Int,
	recommendedPerTaskCapUsdMicros: Int,
	maxConcurrency: Int,
	maxFixIterationsPerTask: Int,
	delegationDefaults: Struct({
		easyHarness: String$2,
		standardHarness: String$2,
		escalateHarness: String$2,
		deepEscalateHarness: String$2
	}),
	cartridgeRef: optionalKey(PluginAgentProfileCartridgeRefSchema)
});
var PluginCapabilitiesSpecSchema = Struct({
	skills: ArraySchema(PluginSkillSlotSchema),
	commands: ArraySchema(PluginCommandSlotSchema),
	agents: ArraySchema(PluginAgentSlotSchema),
	hooks: ArraySchema(PluginHookSlotSchema),
	mcpServers: ArraySchema(PluginMcpServerSlotSchema),
	lspServers: ArraySchema(PluginLspServerSlotSchema),
	cliShims: ArraySchema(PluginCliShimSlotSchema),
	mods: ArraySchema(PluginModSlotSchema),
	uiApps: ArraySchema(PluginUiAppSlotSchema),
	evalSuites: ArraySchema(PluginEvalSuiteSlotSchema),
	agentProfile: optionalKey(PluginAgentProfileSlotSchema)
});
var PartialPluginCapabilitiesSpecSchema = Struct({
	skills: optionalKey(ArraySchema(PluginSkillSlotSchema)),
	commands: optionalKey(ArraySchema(PluginCommandSlotSchema)),
	agents: optionalKey(ArraySchema(PluginAgentSlotSchema)),
	hooks: optionalKey(ArraySchema(PluginHookSlotSchema)),
	mcpServers: optionalKey(ArraySchema(PluginMcpServerSlotSchema)),
	lspServers: optionalKey(ArraySchema(PluginLspServerSlotSchema)),
	cliShims: optionalKey(ArraySchema(PluginCliShimSlotSchema)),
	mods: optionalKey(ArraySchema(PluginModSlotSchema)),
	uiApps: optionalKey(ArraySchema(PluginUiAppSlotSchema)),
	evalSuites: optionalKey(ArraySchema(PluginEvalSuiteSlotSchema)),
	agentProfile: optionalKey(PluginAgentProfileSlotSchema)
});
Struct({
	$schema: optionalKey(String$2),
	schema: Literal(PLUGIN_MANIFEST_V2_SCHEMA),
	pluginId: String$2,
	namespace: String$2,
	name: String$2,
	version: String$2,
	description: optionalKey(String$2),
	homepage: optionalKey(String$2),
	repository: optionalKey(String$2),
	license: optionalKey(String$2),
	trustTier: PluginTrustTierSchema,
	startupEstimatedTokens: Number$1,
	nipExtCoord: optionalKey(NullOr(String$2)),
	evalClaimCoord: optionalKey(NullOr(String$2)),
	signerPubkey: optionalKey(NullOr(String$2)),
	signatureEd25519: optionalKey(NullOr(String$2)),
	dependencies: optionalKey(ArraySchema(PluginDependencyRefSchema)),
	pricing: optionalKey(PluginPricingSpecSchema),
	capabilities: optionalKey(PartialPluginCapabilitiesSpecSchema)
});
var PluginQuarantineStateSchema = Struct({
	status: Literals([
		"clean",
		"quarantined",
		"revoked"
	]),
	pendingItems: ArraySchema(QuarantineItemSchema)
});
Struct({
	schema: Literal(PLUGIN_SNAPSHOT_V2_SCHEMA),
	pluginId: String$2,
	namespace: String$2,
	name: String$2,
	version: String$2,
	releaseDigest: String$2,
	signatureEd25519: NullOr(String$2),
	signerPubkey: NullOr(String$2),
	trustTier: PluginTrustTierSchema,
	sourceFormat: PluginSourceFormatSchema,
	startupEstimatedTokens: Number$1,
	nipExtCoord: NullOr(String$2),
	evalClaimCoord: NullOr(String$2),
	dependencies: ArraySchema(PluginDependencyRefSchema),
	pricing: PluginPricingSpecSchema,
	capabilities: PluginCapabilitiesSpecSchema,
	quarantineState: PluginQuarantineStateSchema
});
Struct({
	pluginId: String$2,
	releaseDigest: String$2,
	grantedScopes: ArraySchema(String$2),
	allowedHosts: ArraySchema(String$2),
	maxCallMsat: Number$1,
	maxTurnUsdMicros: Number$1,
	approvedCapabilities: ArraySchema(String$2),
	grantedAtMs: Number$1
});
Struct({
	kind: Literals([
		"weights-only",
		"skill",
		"tool"
	]),
	pillLabel: String$2,
	pluginId: optional(String$2),
	capabilityId: optional(String$2),
	shortDigest: optional(String$2),
	usdMicros: optional(Number$1)
});
var FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE = /[\x00-\x1f\x7f-\x9f\u00B7\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE0E\uFE0F\uFEFF\u25A0\u2600-\u27BF]|\p{Extended_Pictographic}|\p{Emoji_Presentation}/gu;
var FORBIDDEN_UI_CRYPTO_SUBSTRING_RE = /(?:\d+[\s._:-]*(?:x402|millisatoshis?|satoshis?|msats?|sats|btc)|\d+[\s._:-]*sat(?![a-z])|x402|millisatoshis?|satoshis?|bitcoin|lightning|bolt11|wallet|msats?|sats|btc|lnbc[0-9a-z]*|lntb[0-9a-z]*|lnsb[0-9a-z]*)/gi;
var FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE = /(?:(?<![A-Za-z])sat(?![A-Za-z])|(?<=[a-z0-9])Sat(?![a-z]))/g;
var SAFE_HEX_DIGEST_RE = /^[0-9a-fA-F]{7,64}$/;
function hasDirtyProvenanceCharsOrCrypto(value) {
	FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE.lastIndex = 0;
	if (FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE.test(value)) return true;
	FORBIDDEN_UI_CRYPTO_SUBSTRING_RE.lastIndex = 0;
	if (FORBIDDEN_UI_CRYPTO_SUBSTRING_RE.test(value)) return true;
	FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE.lastIndex = 0;
	return FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE.test(value);
}
function scrubForbiddenUiCryptoText(raw) {
	let cur = raw.replace(FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE, "");
	let prev = "";
	while (cur !== prev) {
		prev = cur;
		cur = cur.replace(FORBIDDEN_UI_CRYPTO_SUBSTRING_RE, "").replace(FORBIDDEN_UI_SINGULAR_SAT_TOKEN_RE, "");
	}
	return cur;
}
function sanitizeProvenanceSlugSegment(raw, fallback) {
	if (SLUG_SEGMENT_RE.test(raw) && !hasDirtyProvenanceCharsOrCrypto(raw)) return raw;
	const scrubbed = scrubForbiddenUiCryptoText(raw).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/[-_.]{2,}/g, "-").replace(/^[-_.]+|[-_.]+$/g, "");
	return scrubbed.length > 0 ? scrubbed : fallback;
}
function sanitizeProvenancePluginId(raw) {
	if (typeof raw !== "string") return void 0;
	const token = (raw.trim().split(/[\s\u00B7@]+/)[0] ?? "").replace(/^\/+|\/+$/g, "");
	if (token.length === 0) return void 0;
	const slashIdx = token.indexOf("/");
	if (slashIdx < 0) return sanitizeProvenanceSlugSegment(token, "plugin");
	return `${sanitizeProvenanceSlugSegment(token.slice(0, slashIdx), "plugin")}/${sanitizeProvenanceSlugSegment(token.slice(slashIdx + 1), "capability")}`;
}
function sanitizeProvenanceCapabilityId(raw) {
	if (typeof raw !== "string") return void 0;
	const token = (raw.trim().split(/[\s\u00B7@/]+/)[0] ?? "").trim();
	if (token.length === 0) return void 0;
	if (/^[A-Za-z0-9_.-]+$/.test(token) && !/[A-Z]{2,}/.test(token) && !hasDirtyProvenanceCharsOrCrypto(token)) return token;
	const cleaned = scrubForbiddenUiCryptoText(token).replace(/[A-Z]{2,}/g, (m) => m.toLowerCase()).replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/[-_.]{2,}/g, (m) => m.includes("_") ? "_" : "-").replace(/^[-_.]+|[-_.]+$/g, "");
	return cleaned.length > 0 ? cleaned : "capability";
}
function normalizeProvenanceShortDigest(raw) {
	if (typeof raw !== "string") return void 0;
	const cleaned = scrubForbiddenUiCryptoText(raw.trim().split(/[\s\u00B7]+/)[0] ?? "").replace(/^@+/, "");
	if (!SAFE_HEX_DIGEST_RE.test(cleaned)) return void 0;
	const lower = cleaned.toLowerCase();
	return lower.length > 12 ? lower.slice(0, 8) : lower;
}
function parseStructuredFromPillLabel(rawLabel, kind) {
	if (typeof rawLabel !== "string") return {};
	const headToken = (rawLabel.split("·")[0] ?? "").replace(FORBIDDEN_CONTROL_EMOJI_AND_DOT_RE, "").trim().split(/\s+/)[0] ?? "";
	if (headToken.length === 0) return {};
	const hasKindPrefix = /^(?:tool|skill):/i.test(headToken);
	const body = hasKindPrefix ? headToken.replace(/^(?:tool|skill):/i, "") : headToken;
	const atIdx = body.indexOf("@");
	const shortDigest = normalizeProvenanceShortDigest(atIdx >= 0 ? body.slice(atIdx + 1) : void 0);
	if (!hasKindPrefix) return shortDigest !== void 0 ? { shortDigest } : {};
	const mainPart = (atIdx >= 0 ? body.slice(0, atIdx) : body).trim();
	if (mainPart.length === 0) return shortDigest !== void 0 ? { shortDigest } : {};
	const firstSlash = mainPart.indexOf("/");
	const sepIdx = kind === "tool" ? mainPart.indexOf(".", firstSlash >= 0 ? firstSlash + 1 : 0) : firstSlash >= 0 ? mainPart.indexOf("/", firstSlash + 1) : -1;
	const hasCapSplit = kind === "tool" ? sepIdx > 0 && sepIdx < mainPart.length - 1 : sepIdx > firstSlash;
	const pluginId = sanitizeProvenancePluginId(hasCapSplit ? mainPart.slice(0, sepIdx) : mainPart);
	const capabilityId = hasCapSplit ? sanitizeProvenanceCapabilityId(mainPart.slice(sepIdx + 1)) : void 0;
	return {
		...pluginId !== void 0 ? { pluginId } : {},
		...capabilityId !== void 0 ? { capabilityId } : {},
		...shortDigest !== void 0 ? { shortDigest } : {}
	};
}
function deriveCanonicalProvenancePillLabel(kind, pluginId, capabilityId, shortDigest, usdMicros) {
	if (kind === "weights-only") return "weights-only";
	const digestSuffix = shortDigest ? `@${shortDigest}` : "";
	const base = scrubForbiddenUiCryptoText(pluginId !== void 0 && capabilityId !== void 0 ? kind === "skill" ? `skill:${pluginId}/${capabilityId}${digestSuffix}` : `tool:${pluginId}.${capabilityId}${digestSuffix}` : pluginId !== void 0 ? `${kind}:${pluginId}${digestSuffix}` : capabilityId !== void 0 ? `${kind}:${capabilityId}${digestSuffix}` : `${kind}${digestSuffix}`);
	return usdMicros !== void 0 && usdMicros > 0 ? `${base} \u00B7 ${formatUsdMicrosExact(usdMicros)}` : base;
}
function sanitizeCapabilityProvenanceItem(item) {
	if (typeof item !== "object" || item === null) return {
		kind: "weights-only",
		pillLabel: "weights-only"
	};
	const rawKind = item.kind;
	if (rawKind === "weights-only") return {
		kind: "weights-only",
		pillLabel: "weights-only"
	};
	let safeKind;
	if (rawKind === "skill" || rawKind === "tool") safeKind = rawKind;
	else {
		if (!(typeof item.pluginId === "string" && item.pluginId.trim().length > 0 || typeof item.capabilityId === "string" && item.capabilityId.trim().length > 0)) return {
			kind: "weights-only",
			pillLabel: "weights-only"
		};
		safeKind = "tool";
	}
	const explicitPluginId = sanitizeProvenancePluginId(item.pluginId);
	const explicitCapabilityId = sanitizeProvenanceCapabilityId(item.capabilityId);
	const explicitShortDigest = normalizeProvenanceShortDigest(item.shortDigest);
	const parsedFromLabel = explicitPluginId === void 0 && explicitCapabilityId === void 0 ? parseStructuredFromPillLabel(item.pillLabel, safeKind) : explicitShortDigest === void 0 ? { shortDigest: parseStructuredFromPillLabel(item.pillLabel, safeKind).shortDigest } : {};
	const resolvedPluginId = explicitPluginId ?? parsedFromLabel.pluginId;
	const resolvedCapId = explicitCapabilityId ?? parsedFromLabel.capabilityId;
	const emptyTarget = resolvedPluginId === void 0 && resolvedCapId === void 0;
	const pluginId = emptyTarget ? "plugin" : resolvedPluginId;
	const capabilityId = emptyTarget ? "capability" : resolvedCapId;
	const shortDigest = explicitShortDigest ?? parsedFromLabel.shortDigest;
	const rawUsd = item.usdMicros;
	const truncatedUsd = typeof rawUsd === "number" && Number.isFinite(rawUsd) ? Math.trunc(rawUsd) : 0;
	const safeUsdMicros = truncatedUsd > 0 ? truncatedUsd : void 0;
	const pillLabel = deriveCanonicalProvenancePillLabel(safeKind, pluginId, capabilityId, shortDigest, safeUsdMicros);
	return {
		kind: safeKind,
		pillLabel,
		...pluginId !== void 0 ? { pluginId } : {},
		...capabilityId !== void 0 ? { capabilityId } : {},
		...shortDigest !== void 0 ? { shortDigest } : {},
		...safeUsdMicros !== void 0 ? { usdMicros: safeUsdMicros } : {}
	};
}
function sanitizeCapabilityProvenanceList(items) {
	if (!Array.isArray(items) || items.length === 0) return void 0;
	const out = [];
	for (const item of items) {
		if (typeof item !== "object" || item === null) continue;
		out.push(sanitizeCapabilityProvenanceItem(item));
	}
	return out.length > 0 ? out : void 0;
}
function formatUsdMicrosExact(usdMicros) {
	if (typeof usdMicros !== "number" || !Number.isFinite(usdMicros) || usdMicros <= 0) return "$0.00";
	const truncated = Math.trunc(usdMicros);
	if (truncated <= 0) return "$0.00";
	const safeMicros = BigInt(truncated);
	const wholeDollars = safeMicros / 1000000n;
	const remMicros = safeMicros % 1000000n;
	if (remMicros % 10000n === 0n) return `$${wholeDollars.toString()}.${(remMicros / 10000n).toString().padStart(2, "0")}`;
	const frac = remMicros.toString().padStart(6, "0").replace(/0+$/, "");
	return `$${wholeDollars.toString()}.${frac.length < 2 ? frac.padEnd(2, "0") : frac}`;
}
Struct({
	author_msat: Number$1,
	author_pubkey: String$2,
	dep_author_pubkey: String$2,
	dep_msat: Number$1,
	is_internal_test: Boolean$1,
	outcome: Literals([
		"served",
		"refunded",
		"failed_before_answer"
	]),
	payment_hash: String$2,
	platform_msat: Number$1,
	price_msat: Number$1,
	receipt_id: String$2,
	release_digest: String$2,
	schema: Literal(CAPABILITY_RECEIPT_V1_SCHEMA),
	settled_at: Number$1,
	utc_day: Number$1
});
var AuthorRoyaltyNetworkSchema = Literals([
	"bitcoin",
	"testnet",
	"signet",
	"regtest"
]);
Struct({
	amount_sat: Number$1,
	author_pubkey: String$2,
	leg: Literal("author"),
	network: AuthorRoyaltyNetworkSchema,
	period_id: String$2,
	real_bitcoin_moved: Boolean$1,
	receipt_digest: String$2,
	schema: Literal(AUTHOR_ROYALTY_V1_SCHEMA),
	settled_at: Number$1,
	settlement_commitment: String$2,
	verdict_digest: String$2
});
Struct({
	amount_sat: Number$1,
	author_pubkey: String$2,
	held_after_msat: Number$1,
	network: Literals([
		"bitcoin",
		"regtest",
		"signet"
	]),
	payout_id: String$2,
	real_bitcoin_moved: Boolean$1,
	receipts_digest: String$2,
	schema: Literal(CAPABILITY_PAYOUT_V1_SCHEMA),
	settled_at: Number$1,
	settlement_commitment: String$2
});
var UsdCreditV1WorkKindSchema = Literals([
	"inference",
	"sandbox",
	"audio",
	"voice_live",
	"slack"
]);
Struct({
	schema: Literal(USD_CREDIT_V1_SCHEMA),
	mode: Literals(["local", "pro"]),
	work_kind: UsdCreditV1WorkKindSchema,
	balance_usd_micros: Number$1,
	hold_usd_micros: Number$1,
	debit_usd_micros: Number$1,
	refund_usd_micros: Number$1,
	monthly_cap_usd_micros: Number$1,
	spent_month_usd_micros: Number$1
});
// src/standalone/desktop-host-bridge/provider-normalizers.ts
var createDesktopTerminalSettler = () => {
	const openTools = new Map();
	const pendingApprovals = new Map();
	let settled = false;
	const flush = (reason, nowMs) => {
		const out = [];
		for (const appr of pendingApprovals.values()) out.push({
			kind: "approval",
			approvalStatus: "denied",
			ticket: appr.ticket,
			text: `Settled on turn termination (${reason})`,
			toolArgs: appr.command,
			question: appr.question,
			createdAtMs: nowMs
		});
		pendingApprovals.clear();
		for (const tool of openTools.values()) out.push({
			kind: "tool_result",
			toolId: tool.toolId,
			toolName: tool.toolName,
			toolArgs: tool.toolArgs,
			text: "Interrupted before completion",
			failed: true,
			stopReason: reason,
			createdAtMs: nowMs
		});
		openTools.clear();
		return out;
	};
	return {
		observe(ev) {
			if (settled) return [];
			const nowMs = ev.createdAtMs || Date.now();
			if (ev.kind === "tool_call" || ev.kind === "tool_progress") {
				const key = ev.toolId || `${ev.toolName || "Bash"}\0${ev.toolArgs || ""}`;
				if (!openTools.has(key)) openTools.set(key, {
					toolId: ev.toolId || `local-tool-${openTools.size + 1}`,
					toolName: ev.toolName || "Bash",
					toolArgs: ev.toolArgs || ""
				});
				return [ev];
			}
			if (ev.kind === "tool_result") {
				const directKey = ev.toolId || `${ev.toolName || "Bash"}\0${ev.toolArgs || ""}`;
				if (!openTools.delete(directKey)) {
					const fallbackName = ev.toolName || "Bash";
					const fallbackArgs = ev.toolArgs || "";
					for (const [k, v] of openTools.entries()) if (ev.toolId && v.toolId === ev.toolId || v.toolName === fallbackName && v.toolArgs === fallbackArgs) {
						openTools.delete(k);
						break;
					}
				}
				return [ev];
			}
			if (ev.kind === "approval") {
				const ticket = ev.ticket || 0;
				if (ev.approvalStatus === "requested") pendingApprovals.set(ticket, {
					ticket,
					command: ev.toolArgs || "",
					question: ev.question === true
				});
				else pendingApprovals.delete(ticket);
				return [ev];
			}
			if (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled") {
				const pre = flush(ev.stopReason || ev.kind, nowMs);
				settled = true;
				return [...pre, ev];
			}
			return [ev];
		},
		settleOnAbort(reason, message = "", nowMs = Date.now()) {
			if (settled) return [];
			const pre = flush(reason, nowMs);
			settled = true;
			const safeMsg = redactDesktopSecrets(message || "");
			const terminal = reason === "stopped" || reason === "cancelled" ? {
				kind: "cancelled",
				text: safeMsg,
				stopReason: reason,
				createdAtMs: nowMs
			} : {
				kind: "failed",
				text: safeMsg || `Terminated (${reason})`,
				failed: true,
				stopReason: reason,
				createdAtMs: nowMs
			};
			return [...pre, terminal];
		},
		isSettled: () => settled
	};
};
var parseDesktopCapabilityProvenance = (raw) => Array.isArray(raw) ? sanitizeCapabilityProvenanceList(raw) : void 0;
var normalizeDesktopOaWorkerLine = (rawLine, { provider = "openagents", providerAccountId = "" } = {}) => {
	const trimmed = String(rawLine || "").trim();
	if (!trimmed.startsWith("{")) return [];
	let parsed;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return [];
	}
	const obj = asDesktopRec(parsed);
	if (!obj) return [];
	const nowMs = Date.now();
	switch (obj.kind) {
		case "thought": return [{
			kind: "thinking_delta",
			text: String(obj.text || ""),
			createdAtMs: nowMs
		}];
		case "reply": return [{
			kind: "text_delta",
			text: String(obj.text || ""),
			createdAtMs: nowMs
		}];
		case "ask": return [{
			kind: "tool_progress",
			toolName: "Bash",
			toolArgs: String(obj.command || ""),
			ticket: Number(obj.ticket) || 0,
			createdAtMs: nowMs
		}];
		case "command": return [{
			kind: "tool_result",
			toolName: "Bash",
			toolArgs: String(obj.command || ""),
			text: String(obj.output || ""),
			failed: (Number(obj.exit) || 0) !== 0 || obj.timed_out === true,
			stopReason: obj.timed_out === true ? "timeout" : String(Number(obj.exit) || 0),
			createdAtMs: nowMs
		}];
		case "view": return [{
			kind: "tool_result",
			toolName: "Read",
			toolArgs: String(obj.path || ""),
			text: "",
			failed: obj.found !== true,
			createdAtMs: nowMs
		}];
		case "permit": return [{
			kind: "approval",
			approvalStatus: "requested",
			ticket: Number(obj.ticket) || 0,
			question: obj.question === true,
			text: String(obj.title || ""),
			toolArgs: String(obj.command || ""),
			options: Array.isArray(obj.options) ? obj.options.map((o) => {
				if (typeof o === "string") return o;
				const rec = asDesktopRec(o);
				return String(rec?.label || rec?.id || "");
			}) : [],
			createdAtMs: nowMs
		}];
		case "stats": return [{
			kind: "usage",
			usage: {
				input: Number(obj.input_tokens) || 0,
				output: Number(obj.output_tokens || obj.outputTokens) || 0,
				cacheRead: Number(obj.cache_read_tokens) || 0,
				cacheWrite: Number(obj.cache_write_tokens) || 0,
				reasoning: Number(obj.reasoning_tokens) || 0,
				ttftMs: Number(obj.ttft_ms || obj.ttftMs) || 0,
				decodeMs: Number(obj.decode_ms || obj.decodeMs) || 0
			},
			createdAtMs: nowMs
		}];
		case "ended": {
			const ending = String(obj.ending || "finished");
			const text = String(obj.text || "");
			const capabilityProvenance = parseDesktopCapabilityProvenance(obj.capabilityProvenance ?? obj.capability_provenance);
			const provField = capabilityProvenance !== void 0 ? { capabilityProvenance } : {};
			if (ending === "stopped" || ending === "cancelled") return [{
				kind: "cancelled",
				text,
				stopReason: ending,
				...provField,
				createdAtMs: nowMs
			}];
			if (ending === "usage_limit" || ending === "no_capacity" || ending === "failed" || ending === "bad_replies" || obj.usageLimit !== void 0) {
				const limit = classifyDesktopUsageLimit({
					provider: provider === "openagents" ? "unknown" : provider,
					providerAccountId,
					ending,
					text,
					body: obj.usageLimit || obj,
					cachedResetAtMs: typeof obj.resetAtMs === "number" ? obj.resetAtMs : typeof obj.reset_at_ms === "number" ? obj.reset_at_ms : void 0,
					nowMs
				});
				if (limit) return [{
					kind: "failed",
					text: limit.message,
					failed: true,
					stopReason: "usage_limit",
					...limit.resetAtMs !== void 0 ? { resetAtMs: limit.resetAtMs } : {},
					usageLimit: limit,
					...provField,
					createdAtMs: nowMs
				}];
			}
			if (ending === "failed" || ending === "bad_replies" || ending === "no_capacity") return [{
				kind: "failed",
				text,
				failed: true,
				stopReason: ending,
				...provField,
				createdAtMs: nowMs
			}];
			return [{
				kind: "completed",
				text,
				stopReason: ending,
				...provField,
				createdAtMs: nowMs
			}];
		}
		default: return [];
	}
};
var createDesktopClaudeNormalizer = ({ provider = "anthropic", providerAccountId = "" } = {}) => {
	let nextTicket = 1;
	const requestIdByTicket = new Map();
	const toolNameById = new Map();
	const emittedTextIds = new Set();
	let sawTextDelta = false;
	let cachedResetAtMs;
	return {
		resolveControlRequestId: (ticket) => requestIdByTicket.get(ticket),
		push(frame) {
			const obj = asDesktopRec(frame);
			if (!obj) return [];
			const nowMs = Date.now();
			const type = typeof obj.type === "string" ? obj.type : "";
			if (type === "stream_event") {
				if (obj.parent_tool_use_id !== void 0 && obj.parent_tool_use_id !== null) return [];
				const ev = asDesktopRec(obj.event);
				if (!ev) return [];
				if (ev.type === "content_block_delta") {
					const d = asDesktopRec(ev.delta);
					if (!d) return [];
					if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) return [{
						kind: "thinking_delta",
						text: d.thinking,
						createdAtMs: nowMs
					}];
					if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
						sawTextDelta = true;
						return [{
							kind: "text_delta",
							text: d.text,
							createdAtMs: nowMs
						}];
					}
				}
				return [];
			}
			if (type === "control_request") {
				const ticket = nextTicket++;
				const requestId = typeof obj.request_id === "string" && obj.request_id ? obj.request_id : `req_${ticket}`;
				requestIdByTicket.set(ticket, requestId);
				const req = asDesktopRec(obj.request) || {};
				const toolName = typeof req.tool_name === "string" ? req.tool_name : "Tool";
				const input = asDesktopRec(req.input) || {};
				const cmd = typeof input.command === "string" ? input.command : typeof input.file_path === "string" ? input.file_path : JSON.stringify(input);
				return [{
					kind: "approval",
					approvalStatus: "requested",
					ticket,
					question: req.subtype === "ask_user_question" || toolName === "AskUserQuestion",
					text: typeof req.title === "string" ? req.title : `Approve ${toolName}`,
					toolName,
					toolArgs: cmd,
					options: [
						"allow_once",
						"allow_session",
						"deny"
					],
					createdAtMs: nowMs
				}];
			}
			if (type === "rate_limit_event") {
				const info = asDesktopRec(obj.rate_limit_info) || {};
				const resetsAt = info.resetsAt ?? info.resets_at;
				if (typeof resetsAt === "number" && resetsAt > 0) cachedResetAtMs = normalizeDesktopEpochMs(resetsAt);
				const limit = classifyDesktopUsageLimit({
					provider,
					providerAccountId,
					body: obj,
					cachedResetAtMs,
					nowMs
				});
				if (limit && info.status === "rejected") return [{
					kind: "failed",
					text: limit.message,
					failed: true,
					stopReason: "usage_limit",
					...limit.resetAtMs !== void 0 ? { resetAtMs: limit.resetAtMs } : {},
					usageLimit: limit,
					createdAtMs: nowMs
				}];
				return [];
			}
			const msgObj = asDesktopRec(obj.message);
			if (type === "assistant" && msgObj && Array.isArray(msgObj.content)) {
				const msgId = typeof msgObj.id === "string" ? msgObj.id : "";
				const out = [];
				for (const rawB of msgObj.content) {
					const b = asDesktopRec(rawB);
					if (!b) continue;
					if (b.type === "tool_use") {
						const toolId = typeof b.id === "string" && b.id ? b.id : `claude-tool-${nextTicket++}`;
						const toolName = typeof b.name === "string" && b.name ? b.name : "Bash";
						toolNameById.set(toolId, toolName);
						const inp = asDesktopRec(b.input) || {};
						out.push({
							kind: "tool_call",
							toolId,
							toolName,
							toolArgs: typeof inp.command === "string" ? inp.command : typeof inp.file_path === "string" ? inp.file_path : JSON.stringify(inp),
							createdAtMs: nowMs
						});
					} else if (b.type === "text" && typeof b.text === "string" && b.text && !sawTextDelta) {
						if (!msgId || !emittedTextIds.has(msgId)) {
							if (msgId) emittedTextIds.add(msgId);
							out.push({
								kind: "text_delta",
								text: b.text,
								createdAtMs: nowMs
							});
						}
					}
				}
				return out;
			}
			if (type === "user" && msgObj && Array.isArray(msgObj.content)) {
				const out = [];
				for (const rawB of msgObj.content) {
					const b = asDesktopRec(rawB);
					if (!b || b.type !== "tool_result") continue;
					const toolId = typeof b.tool_use_id === "string" ? b.tool_use_id : "tool";
					out.push({
						kind: "tool_result",
						toolId,
						toolName: toolNameById.get(toolId) || "Bash",
						text: typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? ""),
						failed: b.is_error === true,
						createdAtMs: nowMs
					});
				}
				return out;
			}
			if (type === "result") {
				const out = [];
				const usage = asDesktopRec(obj.usage);
				if (usage) out.push({
					kind: "usage",
					usage: {
						input: Number(usage.input_tokens) || 0,
						output: Number(usage.output_tokens) || 0,
						cacheRead: Number(usage.cache_read_input_tokens) || 0,
						cacheWrite: Number(usage.cache_creation_input_tokens) || 0,
						reasoning: 0,
						ttftMs: 0,
						decodeMs: Number(obj.duration_ms) || 0
					},
					createdAtMs: nowMs
				});
				if (obj.is_error === true || typeof obj.subtype === "string" && obj.subtype !== "success") {
					const limit = classifyDesktopUsageLimit({
						provider,
						providerAccountId,
						body: obj,
						text: typeof obj.result === "string" ? obj.result : String(obj.subtype || ""),
						cachedResetAtMs,
						nowMs
					});
					if (limit) {
						out.push({
							kind: "failed",
							text: limit.message,
							failed: true,
							stopReason: "usage_limit",
							...limit.resetAtMs !== void 0 ? { resetAtMs: limit.resetAtMs } : {},
							usageLimit: limit,
							createdAtMs: nowMs
						});
						return out;
					}
					out.push({
						kind: "failed",
						text: redactDesktopSecrets(String(obj.result || obj.subtype || "Claude Code failed")),
						failed: true,
						stopReason: String(obj.subtype || "failed"),
						createdAtMs: nowMs
					});
					return out;
				}
				out.push({
					kind: "completed",
					text: typeof obj.result === "string" ? obj.result : "",
					stopReason: "finished",
					createdAtMs: nowMs
				});
				return out;
			}
			return [];
		}
	};
};
var DESKTOP_CODEX_APPROVAL_METHODS = new Set([
	"item/commandExecution/requestApproval",
	"item/fileChange/requestApproval",
	"item/fileRead/requestApproval",
	"item/mcpToolCall/requestApproval",
	"item/tool/requestUserInput",
	"applyPatchApproval"
]);
var createDesktopCodexNormalizer = ({ provider = "openai", providerAccountId = "" } = {}) => {
	let nextTicket = 1;
	const approvalByTicket = new Map();
	const itemToolById = new Map();
	let cachedResetAtMs;
	return {
		resolveApprovalRequest: (ticket) => approvalByTicket.get(ticket),
		push(msg) {
			const obj = asDesktopRec(msg);
			if (!obj) return [];
			const nowMs = Date.now();
			const method = typeof obj.method === "string" ? obj.method : "";
			const params = asDesktopRec(obj.params) || {};
			if (DESKTOP_CODEX_APPROVAL_METHODS.has(method)) {
				const ticket = nextTicket++;
				const rpcId = typeof obj.id === "string" || typeof obj.id === "number" ? obj.id : ticket;
				approvalByTicket.set(ticket, {
					rpcId,
					method
				});
				const isQuestion = method === "item/tool/requestUserInput";
				const rawCmd = Array.isArray(params.command) ? params.command.join(" ") : typeof params.command === "string" ? params.command : typeof params.path === "string" ? params.path : typeof params.prompt === "string" ? params.prompt : JSON.stringify(params);
				return [{
					kind: "approval",
					approvalStatus: "requested",
					ticket,
					question: isQuestion,
					text: typeof params.reason === "string" ? params.reason : typeof params.question === "string" ? params.question : method,
					toolArgs: rawCmd,
					options: isQuestion ? [] : [
						"allow_once",
						"allow_session",
						"deny"
					],
					createdAtMs: nowMs
				}];
			}
			if (method === "account/rateLimits/updated") {
				const rl = asDesktopRec(params.rateLimits) || params;
				const primary = asDesktopRec(rl.primary) || rl;
				const resetsAt = primary.resetsAt ?? primary.resets_at;
				if (typeof resetsAt === "number" && resetsAt > 0) cachedResetAtMs = normalizeDesktopEpochMs(resetsAt);
				return [];
			}
			if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") return typeof params.delta === "string" && params.delta ? [{
				kind: "thinking_delta",
				text: params.delta,
				createdAtMs: nowMs
			}] : [];
			if (method === "item/agentMessage/delta") return typeof params.delta === "string" && params.delta ? [{
				kind: "text_delta",
				text: params.delta,
				createdAtMs: nowMs
			}] : [];
			const startedItem = method === "item/started" ? asDesktopRec(params.item) : null;
			if (startedItem) {
				const item = startedItem;
				const toolId = typeof item.id === "string" && item.id ? item.id : `codex-tool-${nextTicket++}`;
				const toolName = item.type === "fileChange" ? "Edit" : item.type === "mcpToolCall" ? String(item.tool || "MCP") : "Bash";
				const toolArgs = Array.isArray(item.command) ? item.command.join(" ") : typeof item.command === "string" ? item.command : typeof item.path === "string" ? item.path : "";
				itemToolById.set(toolId, {
					toolName,
					toolArgs
				});
				return [{
					kind: "tool_call",
					toolId,
					toolName,
					toolArgs,
					createdAtMs: nowMs
				}];
			}
			const completedItem = method === "item/completed" ? asDesktopRec(params.item) : null;
			if (completedItem) {
				const item = completedItem;
				const toolId = typeof item.id === "string" && item.id ? item.id : "codex-tool";
				const meta = itemToolById.get(toolId) || {
					toolName: item.type === "fileChange" ? "Edit" : "Bash",
					toolArgs: ""
				};
				return [{
					kind: "tool_result",
					toolId,
					toolName: meta.toolName,
					toolArgs: meta.toolArgs,
					text: String(item.aggregatedOutput || item.output || ""),
					...typeof item.diff === "string" && item.diff ? { diff: item.diff } : {},
					failed: (Number(item.exitCode) || 0) !== 0 || item.status === "failed",
					createdAtMs: nowMs
				}];
			}
			if (method === "thread/tokenUsage/updated") {
				const u = asDesktopRec(params.tokenUsage) || asDesktopRec(params.usage) || params;
				return [{
					kind: "usage",
					usage: {
						input: Number(u.inputTokens || u.input_tokens) || 0,
						output: Number(u.outputTokens || u.output_tokens) || 0,
						cacheRead: Number(u.cachedInputTokens || u.cache_read_input_tokens) || 0,
						cacheWrite: 0,
						reasoning: Number(u.reasoningOutputTokens || u.reasoning_tokens) || 0,
						ttftMs: 0,
						decodeMs: 0
					},
					createdAtMs: nowMs
				}];
			}
			if (method === "error") {
				const limit = classifyDesktopUsageLimit({
					provider,
					providerAccountId,
					body: params,
					text: typeof params.message === "string" ? params.message : "",
					cachedResetAtMs,
					nowMs
				});
				if (limit) return [{
					kind: "failed",
					text: limit.message,
					failed: true,
					stopReason: "usage_limit",
					...limit.resetAtMs !== void 0 ? { resetAtMs: limit.resetAtMs } : {},
					usageLimit: limit,
					createdAtMs: nowMs
				}];
				return [{
					kind: "failed",
					text: redactDesktopSecrets(String(params.message || "Codex error")),
					failed: true,
					stopReason: "failed",
					createdAtMs: nowMs
				}];
			}
			if (method === "turn/completed") {
				const turn = asDesktopRec(params.turn) || params;
				const st = String(turn.status || "completed");
				if (st === "interrupted" || st === "cancelled") return [{
					kind: "cancelled",
					text: "",
					stopReason: st,
					createdAtMs: nowMs
				}];
				if (st === "failed") {
					const errObj = asDesktopRec(turn.error) || {};
					const limit = classifyDesktopUsageLimit({
						provider,
						providerAccountId,
						body: errObj,
						text: typeof errObj.message === "string" ? errObj.message : "",
						cachedResetAtMs,
						nowMs
					});
					if (limit) return [{
						kind: "failed",
						text: limit.message,
						failed: true,
						stopReason: "usage_limit",
						...limit.resetAtMs !== void 0 ? { resetAtMs: limit.resetAtMs } : {},
						usageLimit: limit,
						createdAtMs: nowMs
					}];
					return [{
						kind: "failed",
						text: redactDesktopSecrets(String(errObj.message || "Codex turn failed")),
						failed: true,
						stopReason: "failed",
						createdAtMs: nowMs
					}];
				}
				return [{
					kind: "completed",
					text: typeof turn.finalMessage === "string" ? turn.finalMessage : "",
					stopReason: "finished",
					createdAtMs: nowMs
				}];
			}
			return [];
		}
	};
};
var createDesktopAcpNormalizer = (harness, { provider = "google", providerAccountId = "" } = {}) => {
	let nextTicket = 1;
	const permissionByTicket = new Map();
	const toolMetaById = new Map();
	return {
		resolvePermissionRequest: (ticket) => permissionByTicket.get(ticket),
		push(msg) {
			const obj = asDesktopRec(msg);
			if (!obj) return [];
			const nowMs = Date.now();
			const method = typeof obj.method === "string" ? obj.method : "";
			const params = asDesktopRec(obj.params) || {};
			if (method === "session/request_permission") {
				const ticket = nextTicket++;
				const rpcId = typeof obj.id === "string" || typeof obj.id === "number" ? obj.id : ticket;
				const tc = asDesktopRec(params.toolCall) || {};
				const tcRawInput = asDesktopRec(tc.rawInput);
				const toolCallId = typeof tc.toolCallId === "string" ? tc.toolCallId : "";
				const options = (Array.isArray(params.options) ? params.options : []).map((o) => asDesktopRec(o)).filter((o) => o !== null).map((o) => ({
					optionId: typeof o.optionId === "string" ? o.optionId : "",
					kind: typeof o.kind === "string" ? o.kind : "",
					name: typeof o.name === "string" ? o.name : typeof o.optionId === "string" ? o.optionId : ""
				})).filter((o) => o.optionId.length > 0);
				permissionByTicket.set(ticket, {
					rpcId,
					options
				});
				return [{
					kind: "approval",
					approvalStatus: "requested",
					ticket,
					question: harness === "antigravity-acp" && toolCallId.startsWith("interaction_"),
					text: typeof tc.title === "string" ? tc.title : "Permission requested",
					toolArgs: String(tcRawInput?.command || tcRawInput?.path || tc.title || ""),
					options: options.map((o) => o.optionId),
					createdAtMs: nowMs
				}];
			}
			if (method === "session/update") {
				const u = asDesktopRec(params.update) || params;
				const uContent = asDesktopRec(u.content);
				const uRawInput = asDesktopRec(u.rawInput);
				const kind = typeof u.sessionUpdate === "string" ? u.sessionUpdate : "";
				if (kind === "agent_thought_chunk") {
					const text = typeof uContent?.text === "string" ? uContent.text : "";
					return text ? [{
						kind: "thinking_delta",
						text,
						createdAtMs: nowMs
					}] : [];
				}
				if (kind === "agent_message_chunk") {
					const text = typeof uContent?.text === "string" ? uContent.text : "";
					return text ? [{
						kind: "text_delta",
						text,
						createdAtMs: nowMs
					}] : [];
				}
				if (kind === "tool_call") {
					const toolId = typeof u.toolCallId === "string" && u.toolCallId ? u.toolCallId : `acp-tool-${nextTicket++}`;
					const toolName = u.kind === "read" ? "Read" : u.kind === "edit" ? "Edit" : "Bash";
					const toolArgs = String(uRawInput?.command || uRawInput?.path || u.title || "");
					toolMetaById.set(toolId, {
						toolName,
						toolArgs
					});
					return [{
						kind: "tool_call",
						toolId,
						toolName,
						toolArgs,
						createdAtMs: nowMs
					}];
				}
				if (kind === "tool_call_update" && (u.status === "completed" || u.status === "failed" || u.status === "cancelled")) {
					const toolId = typeof u.toolCallId === "string" ? u.toolCallId : "acp-tool";
					const meta = toolMetaById.get(toolId) || {
						toolName: "Bash",
						toolArgs: ""
					};
					return [{
						kind: "tool_result",
						toolId,
						toolName: meta.toolName,
						toolArgs: meta.toolArgs,
						text: typeof u.rawOutput === "string" ? u.rawOutput : JSON.stringify(u.rawOutput ?? ""),
						failed: u.status !== "completed",
						createdAtMs: nowMs
					}];
				}
				return [];
			}
			const rpcErr = asDesktopRec(obj.error);
			if (rpcErr) {
				const limit = classifyDesktopUsageLimit({
					provider: harness === "acp" ? "unknown" : provider,
					providerAccountId,
					body: rpcErr,
					text: typeof rpcErr.message === "string" ? rpcErr.message : "",
					nowMs
				});
				if (limit) return [{
					kind: "failed",
					text: limit.message,
					failed: true,
					stopReason: "usage_limit",
					...limit.resetAtMs !== void 0 ? { resetAtMs: limit.resetAtMs } : {},
					usageLimit: limit,
					createdAtMs: nowMs
				}];
				return [{
					kind: "failed",
					text: redactDesktopSecrets(String(rpcErr.message || "ACP error")),
					failed: true,
					stopReason: "failed",
					createdAtMs: nowMs
				}];
			}
			const resObj = asDesktopRec(obj.result);
			if (resObj && typeof resObj.stopReason === "string") {
				const sr = resObj.stopReason;
				if (sr === "cancelled") return [{
					kind: "cancelled",
					text: "",
					stopReason: sr,
					createdAtMs: nowMs
				}];
				if (sr === "refusal") return [{
					kind: "failed",
					text: "Refused",
					failed: true,
					stopReason: sr,
					createdAtMs: nowMs
				}];
				return [{
					kind: "completed",
					text: "",
					stopReason: sr,
					createdAtMs: nowMs
				}];
			}
			return [];
		}
	};
};
var DESKTOP_STRIPPED_UPSTREAM_HEADERS = new Set([
	"authorization",
	"x-api-key",
	"x-goog-api-key",
	"x-oa-session-secret",
	"x-oa-provider-token-secret",
	"x-oa-gateway-secret",
	"x-oa-mcp-secret",
	"cookie",
	"host",
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailers",
	"transfer-encoding",
	"upgrade",
	"content-length"
]);
var DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS = 3e4;
var fetchWithDesktopTimeout = async (fetchImpl, targetUrl, init, timeoutMs = DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS) => {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	if (typeof timer.unref === "function") timer.unref();
	try {
		return await fetchImpl(targetUrl, {
			...init,
			redirect: "error",
			signal: controller.signal
		});
	} finally {
		clearTimeout(timer);
	}
};
var pipeDesktopWebStreamToNodeResponse = async (stream, res) => {
	if (!stream) {
		if (!res.writableEnded && !res.destroyed) res.end();
		return;
	}
	const reader = stream.getReader();
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (res.writableEnded || res.destroyed) {
				await reader.cancel().catch(() => void 0);
				break;
			}
			res.write(value);
		}
	} finally {
		reader.releaseLock();
		if (!res.writableEnded && !res.destroyed) res.end();
	}
};
var buildDesktopUpstreamHeaders = (req, provider, cred, forceJsonContentType) => {
	const headers = {};
	for (const [k, v] of Object.entries(req.headers || {})) {
		const lower = k.toLowerCase();
		if (DESKTOP_STRIPPED_UPSTREAM_HEADERS.has(lower)) continue;
		if (typeof v === "string") headers[lower] = v;
		else if (Array.isArray(v) && typeof v[0] === "string") headers[lower] = v[0];
	}
	if (forceJsonContentType) headers["content-type"] = "application/json";
	const apiKey = typeof cred?.apiKey === "string" ? cred.apiKey : "";
	const accessToken = typeof cred?.accessToken === "string" ? cred.accessToken : "";
	const bedrockApiKey = typeof cred?.bedrockApiKey === "string" ? cred.bedrockApiKey : "";
	const organizationId = typeof cred?.organizationId === "string" ? cred.organizationId : "";
	if (provider === "anthropic") {
		if (cred?.kind === "vertex_adc" || cred?.kind === "bedrock" && !cred?.baseUrl) delete headers["anthropic-version"];
		else if (!headers["anthropic-version"]) headers["anthropic-version"] = "2023-06-01";
		if (cred?.kind === "api_key" || !cred?.kind && apiKey) {
			if (typeof cred?.apiKey === "string") headers["x-api-key"] = cred.apiKey;
		} else if (cred?.kind === "setup_token" && accessToken) headers.authorization = `Bearer ${accessToken}`;
		else if (cred?.kind === "bedrock" && bedrockApiKey) headers.authorization = `Bearer ${bedrockApiKey}`;
		else if (cred?.kind === "vertex_adc" && accessToken) headers.authorization = `Bearer ${accessToken}`;
		else if (accessToken) headers.authorization = `Bearer ${accessToken}`;
	} else if (provider === "openai") {
		if (cred?.kind === "api_key" || !cred?.kind && apiKey) {
			if (typeof cred?.apiKey === "string") headers.authorization = `Bearer ${cred.apiKey}`;
			if (organizationId) headers["openai-organization"] = organizationId;
		} else if (accessToken) headers.authorization = `Bearer ${accessToken}`;
	} else if (provider === "google") {
		if (cred?.kind === "api_key" || !cred?.kind && apiKey) {
			if (typeof cred?.apiKey === "string") headers["x-goog-api-key"] = cred.apiKey;
		} else if (accessToken) headers.authorization = `Bearer ${accessToken}`;
	}
	return headers;
};
// src/standalone/desktop-host-bridge/provider-translators.ts
var DESKTOP_SSE_ENCODER = new TextEncoder();
var desktopSseChunk = (payload) => DESKTOP_SSE_ENCODER.encode(`data: ${JSON.stringify(payload)}\n\n`);
var DESKTOP_SSE_DONE_BYTES = DESKTOP_SSE_ENCODER.encode("data: [DONE]\n\n");
var desktopOpenAiContentToText = (content) => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const item of content) {
		const rec = asDesktopRec(item);
		if (rec && rec.type === "text" && typeof rec.text === "string") parts.push(rec.text);
		else if (typeof item === "string") parts.push(item);
	}
	return parts.join("\n");
};
var desktopParseToolArgs = (raw) => {
	if (isObj(raw)) return raw;
	if (typeof raw === "string") {
		const t = raw.trim();
		if (!t) return {};
		try {
			const parsed = JSON.parse(t);
			if (isObj(parsed)) return parsed;
			return { value: parsed };
		} catch {
			return { raw: t };
		}
	}
	return {};
};
var desktopExtractDataUrlImage = (url) => {
	const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(url || "").trim());
	if (!m || !m[1] || !m[2]) return null;
	return {
		mediaType: m[1].toLowerCase(),
		data: m[2].replace(/\s+/g, "")
	};
};
var normalizeDesktopOpenAiChatRequest = (body) => {
	const out = { ...body };
	const cleanModel = stripDesktopModelPrefix(typeof out.model === "string" ? out.model : "");
	if (cleanModel) out.model = cleanModel;
	if (/^(?:o[134]|gpt-5|gpt-6)/i.test(cleanModel)) {
		if (typeof out.max_tokens === "number" && out.max_completion_tokens === void 0) out.max_completion_tokens = out.max_tokens;
		delete out.max_tokens;
		delete out.temperature;
	} else if (/^gpt-4/i.test(cleanModel)) delete out.reasoning_effort;
	return out;
};
var desktopOpenAiToAnthropicRequest = (body) => {
	const cleanModel = stripDesktopModelPrefix(body.model) || "claude-sonnet-4-6";
	const rawMessages = Array.isArray(body.messages) ? body.messages : [];
	const systemParts = [];
	const converted = [];
	const pushRole = (role, blocks) => {
		if (blocks.length === 0) return;
		const prev = converted[converted.length - 1];
		if (prev && prev.role === role) prev.content.push(...blocks);
		else converted.push({
			role,
			content: [...blocks]
		});
	};
	for (const item of rawMessages) {
		const msg = asDesktopRec(item);
		if (!msg) continue;
		const role = typeof msg.role === "string" ? msg.role : "";
		if (role === "system" || role === "developer") {
			const txt = desktopOpenAiContentToText(msg.content).trim();
			if (txt) systemParts.push(txt);
			continue;
		}
		if (role === "tool") {
			pushRole("user", [{
				type: "tool_result",
				tool_use_id: typeof msg.tool_call_id === "string" && msg.tool_call_id ? msg.tool_call_id : "tool_call",
				content: desktopOpenAiContentToText(msg.content)
			}]);
			continue;
		}
		if (role === "assistant") {
			const blocks = [];
			const text = desktopOpenAiContentToText(msg.content);
			if (text) blocks.push({
				type: "text",
				text
			});
			const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
			for (const rawTc of tcs) {
				const tc = asDesktopRec(rawTc);
				const fn = asDesktopRec(tc?.function);
				if (!tc || !fn) continue;
				blocks.push({
					type: "tool_use",
					id: typeof tc.id === "string" && tc.id ? tc.id : `call_${blocks.length}`,
					name: typeof fn.name === "string" && fn.name ? fn.name : "tool",
					input: desktopParseToolArgs(fn.arguments)
				});
			}
			pushRole("assistant", blocks);
			continue;
		}
		if (role === "user") {
			const blocks = [];
			if (typeof msg.content === "string") {
				if (msg.content) blocks.push({
					type: "text",
					text: msg.content
				});
			} else if (Array.isArray(msg.content)) for (const p of msg.content) {
				const pr = asDesktopRec(p);
				if (!pr) continue;
				if (pr.type === "text" && typeof pr.text === "string" && pr.text) blocks.push({
					type: "text",
					text: pr.text
				});
				else if (pr.type === "image_url") {
					const img = desktopExtractDataUrlImage(asDesktopRec(pr.image_url)?.url);
					if (img) blocks.push({
						type: "image",
						source: {
							type: "base64",
							media_type: img.mediaType,
							data: img.data
						}
					});
				}
			}
			pushRole("user", blocks);
		}
	}
	const tools = [];
	if (Array.isArray(body.tools)) for (const rawTool of body.tools) {
		const fn = asDesktopRec(asDesktopRec(rawTool)?.function);
		if (!fn || typeof fn.name !== "string" || !fn.name) continue;
		tools.push({
			name: fn.name,
			description: typeof fn.description === "string" ? fn.description : "",
			input_schema: asDesktopRec(fn.parameters) || {
				type: "object",
				properties: {}
			}
		});
	}
	let budgetTokens;
	if (typeof body.reasoning_effort === "string") {
		const e = body.reasoning_effort.trim().toLowerCase();
		if (e === "low") budgetTokens = 4096;
		else if (e === "medium") budgetTokens = 10240;
		else if (e === "high" || e === "xhigh" || e === "max") budgetTokens = 24576;
	}
	const reqMax = typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens) ? Math.floor(body.max_tokens) : typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens) ? Math.floor(body.max_completion_tokens) : 8192;
	const cappedMax = Math.min(64e3, Math.max(1024, reqMax));
	const out = {
		model: cleanModel,
		max_tokens: budgetTokens !== void 0 ? Math.min(64e3, Math.max(cappedMax, budgetTokens + 4096)) : cappedMax,
		stream: body.stream !== false,
		messages: converted
	};
	if (systemParts.length > 0) out.system = systemParts.join("\n\n");
	if (tools.length > 0) out.tools = tools;
	if (budgetTokens !== void 0) out.thinking = {
		type: "enabled",
		budget_tokens: budgetTokens
	};
	else if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) out.temperature = body.temperature;
	return out;
};
var mapDesktopAnthropicStopReason = (sr) => sr === "tool_use" ? "tool_calls" : sr === "max_tokens" ? "length" : sr === "refusal" ? "refusal" : "stop";
var desktopAnthropicJsonToOpenAiJson = (raw, fallbackModel) => {
	const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim() : "chatcmpl-oa-anthropic";
	const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : fallbackModel;
	const blocks = Array.isArray(raw?.content) ? raw.content : [];
	const texts = [];
	const reasonings = [];
	const toolCalls = [];
	for (const b of blocks) {
		const rec = asDesktopRec(b);
		if (!rec) continue;
		if (rec.type === "thinking" && typeof rec.thinking === "string" && rec.thinking) reasonings.push(rec.thinking);
		else if (rec.type === "text" && typeof rec.text === "string" && rec.text) texts.push(rec.text);
		else if (rec.type === "tool_use") toolCalls.push({
			id: typeof rec.id === "string" && rec.id ? rec.id : `call_${toolCalls.length}`,
			type: "function",
			function: {
				name: typeof rec.name === "string" && rec.name ? rec.name : "tool",
				arguments: JSON.stringify(rec.input ?? {})
			}
		});
	}
	const stopReason = typeof raw?.stop_reason === "string" ? raw.stop_reason : "";
	const finishReason = stopReason ? mapDesktopAnthropicStopReason(stopReason) : toolCalls.length > 0 ? "tool_calls" : "stop";
	const usage = asDesktopRec(raw?.usage);
	const inputTokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : 0;
	const outputTokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : 0;
	const cacheRead = typeof usage?.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
	const message = {
		role: "assistant",
		content: texts.length > 0 ? texts.join("") : null,
		...reasonings.length > 0 ? { reasoning_content: reasonings.join("") } : {},
		...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
	};
	return {
		id,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1e3),
		model,
		choices: [{
			index: 0,
			message,
			finish_reason: finishReason
		}],
		usage: {
			prompt_tokens: inputTokens,
			completion_tokens: outputTokens,
			total_tokens: inputTokens + outputTokens,
			prompt_tokens_details: { cached_tokens: cacheRead }
		}
	};
};
var desktopAnthropicJsonToOpenAiSse = (raw, fallbackModel) => {
	const completion = desktopAnthropicJsonToOpenAiJson(raw, fallbackModel);
	const msg = completion.choices[0]?.message;
	const finishReason = completion.choices[0]?.finish_reason || "stop";
	return new ReadableStream({ start(controller) {
		if (typeof msg?.reasoning_content === "string" && msg.reasoning_content) controller.enqueue(desktopSseChunk({ choices: [{
			index: 0,
			delta: { reasoning_content: msg.reasoning_content }
		}] }));
		if (typeof msg?.content === "string" && msg.content) controller.enqueue(desktopSseChunk({ choices: [{
			index: 0,
			delta: { content: msg.content }
		}] }));
		if (Array.isArray(msg?.tool_calls)) for (let i = 0; i < msg.tool_calls.length; i += 1) {
			const tc = msg.tool_calls[i];
			if (!tc) continue;
			controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: { tool_calls: [{
					index: i,
					id: tc.id,
					type: "function",
					function: tc.function
				}] }
			}] }));
		}
		controller.enqueue(desktopSseChunk({ choices: [{
			index: 0,
			delta: {},
			finish_reason: finishReason
		}] }));
		controller.enqueue(desktopSseChunk({
			id: completion.id,
			object: "chat.completion.chunk",
			model: completion.model,
			choices: [],
			usage: completion.usage
		}));
		controller.enqueue(DESKTOP_SSE_DONE_BYTES);
		controller.close();
	} });
};
var desktopAnthropicSseToOpenAiSse = (upstream, model) => {
	const decoder = new TextDecoder();
	let buffer = "";
	let inputTokens = 0;
	let cacheReadTokens = 0;
	let outputTokens = 0;
	let nextToolIndex = 0;
	const blockIndexToToolIndex = new Map();
	let doneSent = false;
	const emitDone = (controller) => {
		if (doneSent) return;
		doneSent = true;
		controller.enqueue(desktopSseChunk({
			id: "chatcmpl-oa-anthropic",
			object: "chat.completion.chunk",
			model,
			choices: [],
			usage: {
				prompt_tokens: inputTokens,
				completion_tokens: outputTokens,
				prompt_tokens_details: { cached_tokens: cacheReadTokens }
			}
		}));
		controller.enqueue(DESKTOP_SSE_DONE_BYTES);
	};
	const handleData = (dataStr, controller) => {
		let parsed;
		try {
			parsed = asDesktopRec(JSON.parse(dataStr));
		} catch {
			return;
		}
		if (!parsed) return;
		const evType = typeof parsed.type === "string" ? parsed.type : "";
		if (evType === "message_start") {
			const usage = asDesktopRec(asDesktopRec(parsed.message)?.usage);
			if (usage) {
				if (typeof usage.input_tokens === "number") inputTokens = usage.input_tokens;
				if (typeof usage.cache_read_input_tokens === "number") cacheReadTokens = usage.cache_read_input_tokens;
			}
			return;
		}
		if (evType === "content_block_start") {
			const idx = typeof parsed.index === "number" ? parsed.index : -1;
			const block = asDesktopRec(parsed.content_block);
			if (block && block.type === "tool_use") {
				const toolIdx = nextToolIndex++;
				if (idx >= 0) blockIndexToToolIndex.set(idx, toolIdx);
				controller.enqueue(desktopSseChunk({ choices: [{
					index: 0,
					delta: { tool_calls: [{
						index: toolIdx,
						id: typeof block.id === "string" ? block.id : `call_${toolIdx}`,
						type: "function",
						function: {
							name: typeof block.name === "string" ? block.name : "tool",
							arguments: ""
						}
					}] }
				}] }));
			}
			return;
		}
		if (evType === "content_block_delta") {
			const idx = typeof parsed.index === "number" ? parsed.index : -1;
			const delta = asDesktopRec(parsed.delta);
			if (!delta) return;
			if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: { reasoning_content: delta.thinking }
			}] }));
			else if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: { content: delta.text }
			}] }));
			else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string" && delta.partial_json) {
				const toolIdx = blockIndexToToolIndex.get(idx) ?? Math.max(0, nextToolIndex - 1);
				controller.enqueue(desktopSseChunk({ choices: [{
					index: 0,
					delta: { tool_calls: [{
						index: toolIdx,
						function: { arguments: delta.partial_json }
					}] }
				}] }));
			}
			return;
		}
		if (evType === "message_delta") {
			const usage = asDesktopRec(parsed.usage);
			if (usage && typeof usage.output_tokens === "number") outputTokens = usage.output_tokens;
			const deltaRec = asDesktopRec(parsed.delta);
			const sr = typeof deltaRec?.stop_reason === "string" ? deltaRec.stop_reason : "";
			if (sr) controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: {},
				finish_reason: mapDesktopAnthropicStopReason(sr)
			}] }));
			return;
		}
		if (evType === "message_stop") {
			emitDone(controller);
			return;
		}
		if (evType === "error") {
			const errRec = asDesktopRec(parsed.error);
			const msg = redactDesktopSecrets(typeof errRec?.message === "string" ? errRec.message : "Anthropic stream error");
			controller.enqueue(desktopSseChunk({ error: { message: msg } }));
			emitDone(controller);
		}
	};
	const flushLine = (rawLine, controller) => {
		const line = rawLine.replace(/\r$/, "");
		if (line.startsWith("data:")) {
			const payload = line.slice(5).trim();
			if (payload && payload !== "[DONE]") handleData(payload, controller);
		}
	};
	return new ReadableStream({ async start(controller) {
		const reader = upstream.getReader();
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let nl = buffer.indexOf("\n");
				while (nl !== -1) {
					flushLine(buffer.slice(0, nl), controller);
					buffer = buffer.slice(nl + 1);
					nl = buffer.indexOf("\n");
				}
			}
			buffer += decoder.decode();
			let nl = buffer.indexOf("\n");
			while (nl !== -1) {
				flushLine(buffer.slice(0, nl), controller);
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
			}
			if (buffer.trim().length > 0) {
				flushLine(buffer, controller);
				buffer = "";
			}
			emitDone(controller);
			controller.close();
		} catch (err) {
			controller.enqueue(desktopSseChunk({ error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } }));
			emitDone(controller);
			controller.close();
		} finally {
			reader.releaseLock();
		}
	} });
};
var desktopOpenAiToGeminiRequest = (body) => {
	const cleanModel = stripDesktopModelPrefix(body.model) || "gemini-2.5-pro";
	const rawMessages = Array.isArray(body.messages) ? body.messages : [];
	const toolNameByCallId = new Map();
	for (const item of rawMessages) {
		const msg = asDesktopRec(item);
		if (!msg || msg.role !== "assistant" || !Array.isArray(msg.tool_calls)) continue;
		for (const rawTc of msg.tool_calls) {
			const tc = asDesktopRec(rawTc);
			const fn = asDesktopRec(tc?.function);
			if (tc && typeof tc.id === "string" && tc.id && fn && typeof fn.name === "string" && fn.name) toolNameByCallId.set(tc.id, fn.name);
		}
	}
	const systemParts = [];
	const contents = [];
	const pushContent = (role, parts) => {
		if (parts.length === 0) return;
		const prev = contents[contents.length - 1];
		if (prev && prev.role === role) prev.parts.push(...parts);
		else contents.push({
			role,
			parts: [...parts]
		});
	};
	for (const item of rawMessages) {
		const msg = asDesktopRec(item);
		if (!msg) continue;
		const role = typeof msg.role === "string" ? msg.role : "";
		if (role === "system" || role === "developer") {
			const txt = desktopOpenAiContentToText(msg.content).trim();
			if (txt) systemParts.push({ text: txt });
			continue;
		}
		if (role === "tool") {
			const callId = typeof msg.tool_call_id === "string" ? msg.tool_call_id : "";
			const fnName = (typeof msg.name === "string" ? msg.name.trim() : "") || toolNameByCallId.get(callId) || "tool";
			const outputText = desktopOpenAiContentToText(msg.content);
			pushContent("user", [{ functionResponse: {
				name: fnName,
				...callId ? { id: callId } : {},
				response: { output: outputText }
			} }]);
			continue;
		}
		if (role === "assistant") {
			const parts = [];
			const text = desktopOpenAiContentToText(msg.content);
			if (text) parts.push({ text });
			const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
			for (const rawTc of tcs) {
				const tc = asDesktopRec(rawTc);
				const fn = asDesktopRec(tc?.function);
				if (!tc || !fn || typeof fn.name !== "string" || !fn.name) continue;
				parts.push({ functionCall: {
					...typeof tc.id === "string" && tc.id ? { id: tc.id } : {},
					name: fn.name,
					args: desktopParseToolArgs(fn.arguments)
				} });
			}
			pushContent("model", parts);
			continue;
		}
		if (role === "user") {
			const parts = [];
			if (typeof msg.content === "string") {
				if (msg.content) parts.push({ text: msg.content });
			} else if (Array.isArray(msg.content)) for (const p of msg.content) {
				const pr = asDesktopRec(p);
				if (!pr) continue;
				if (pr.type === "text" && typeof pr.text === "string" && pr.text) parts.push({ text: pr.text });
				else if (pr.type === "image_url") {
					const img = desktopExtractDataUrlImage(asDesktopRec(pr.image_url)?.url);
					if (img) parts.push({ inlineData: {
						mimeType: img.mediaType,
						data: img.data
					} });
				}
			}
			pushContent("user", parts);
		}
	}
	const functionDeclarations = [];
	if (Array.isArray(body.tools)) for (const rawTool of body.tools) {
		const fn = asDesktopRec(asDesktopRec(rawTool)?.function);
		if (!fn || typeof fn.name !== "string" || !fn.name) continue;
		functionDeclarations.push({
			name: fn.name,
			description: typeof fn.description === "string" ? fn.description : "",
			parameters: asDesktopRec(fn.parameters) || {
				type: "object",
				properties: {}
			}
		});
	}
	const generationConfig = {};
	const maxOut = typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens) ? Math.floor(body.max_tokens) : typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens) ? Math.floor(body.max_completion_tokens) : void 0;
	if (maxOut !== void 0 && maxOut > 0) generationConfig.maxOutputTokens = maxOut;
	if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) generationConfig.temperature = body.temperature;
	if (typeof body.reasoning_effort === "string" && body.reasoning_effort.trim().length > 0) {
		const level = body.reasoning_effort.trim().toLowerCase();
		if (/^gemini-2\.5(?:-|$)/i.test(cleanModel)) {
			const thinkingBudget = level === "none" || level === "off" ? 0 : level === "low" ? 2048 : level === "medium" ? 8192 : 24576;
			generationConfig.thinkingConfig = {
				includeThoughts: thinkingBudget > 0,
				thinkingBudget
			};
		} else generationConfig.thinkingConfig = {
			includeThoughts: true,
			thinkingLevel: level === "low" ? "LOW" : level === "medium" ? "MEDIUM" : "HIGH"
		};
	}
	const payload = { contents };
	if (systemParts.length > 0) payload.systemInstruction = { parts: systemParts };
	if (functionDeclarations.length > 0) payload.tools = [{ functionDeclarations }];
	if (Object.keys(generationConfig).length > 0) payload.generationConfig = generationConfig;
	return {
		model: cleanModel,
		payload
	};
};
var desktopGeminiSseToOpenAiSse = (upstream, model) => {
	const decoder = new TextDecoder();
	let buffer = "";
	let toolIndex = 0;
	let emittedToolCall = false;
	let promptTokens = 0;
	let completionTokens = 0;
	let cachedTokens = 0;
	let doneSent = false;
	const emitDone = (controller) => {
		if (doneSent) return;
		doneSent = true;
		controller.enqueue(desktopSseChunk({
			id: "chatcmpl-oa-google",
			object: "chat.completion.chunk",
			model,
			choices: [],
			usage: {
				prompt_tokens: promptTokens,
				completion_tokens: completionTokens,
				prompt_tokens_details: { cached_tokens: cachedTokens }
			}
		}));
		controller.enqueue(DESKTOP_SSE_DONE_BYTES);
	};
	const handleData = (dataStr, controller) => {
		let parsed;
		try {
			parsed = asDesktopRec(JSON.parse(dataStr));
		} catch {
			return;
		}
		if (!parsed) return;
		const errRec = asDesktopRec(parsed.error);
		if (errRec) {
			controller.enqueue(desktopSseChunk({ error: { message: redactDesktopSecrets(typeof errRec.message === "string" ? errRec.message : "Google stream error") } }));
			return;
		}
		const usageMeta = asDesktopRec(parsed.usageMetadata);
		if (usageMeta) {
			if (typeof usageMeta.promptTokenCount === "number") promptTokens = usageMeta.promptTokenCount;
			const cand = typeof usageMeta.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0;
			const thoughts = typeof usageMeta.thoughtsTokenCount === "number" ? usageMeta.thoughtsTokenCount : 0;
			if (cand + thoughts > 0) completionTokens = cand + thoughts;
			if (typeof usageMeta.cachedContentTokenCount === "number") cachedTokens = usageMeta.cachedContentTokenCount;
		}
		const first = Array.isArray(parsed.candidates) ? asDesktopRec(parsed.candidates[0]) : null;
		if (!first) return;
		const firstContent = asDesktopRec(first.content);
		const parts = Array.isArray(firstContent?.parts) ? firstContent.parts : [];
		for (const rawPart of parts) {
			const part = asDesktopRec(rawPart);
			if (!part) continue;
			if (part.thought === true && typeof part.text === "string" && part.text) controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: { reasoning_content: part.text }
			}] }));
			else if (typeof part.text === "string" && part.text) controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: { content: part.text }
			}] }));
			else {
				const fc = asDesktopRec(part.functionCall);
				if (fc && typeof fc.name === "string" && fc.name) {
					const idx = toolIndex++;
					emittedToolCall = true;
					controller.enqueue(desktopSseChunk({ choices: [{
						index: 0,
						delta: { tool_calls: [{
							index: idx,
							id: typeof fc.id === "string" && fc.id ? fc.id : `call_gemini_${idx}`,
							type: "function",
							function: {
								name: fc.name,
								arguments: JSON.stringify(fc.args ?? {})
							}
						}] }
					}] }));
				}
			}
		}
		const fr = typeof first.finishReason === "string" ? first.finishReason : "";
		if (fr) {
			const mapped = emittedToolCall && fr === "STOP" ? "tool_calls" : fr === "MAX_TOKENS" ? "length" : fr === "SAFETY" || fr === "RECITATION" ? "refusal" : "stop";
			controller.enqueue(desktopSseChunk({ choices: [{
				index: 0,
				delta: {},
				finish_reason: mapped
			}] }));
		}
	};
	const flushLine = (rawLine, controller) => {
		const line = rawLine.replace(/\r$/, "");
		if (line.startsWith("data:")) {
			const payload = line.slice(5).trim();
			if (payload && payload !== "[DONE]") handleData(payload, controller);
		}
	};
	return new ReadableStream({ async start(controller) {
		const reader = upstream.getReader();
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let nl = buffer.indexOf("\n");
				while (nl !== -1) {
					flushLine(buffer.slice(0, nl), controller);
					buffer = buffer.slice(nl + 1);
					nl = buffer.indexOf("\n");
				}
			}
			buffer += decoder.decode();
			let nl = buffer.indexOf("\n");
			while (nl !== -1) {
				flushLine(buffer.slice(0, nl), controller);
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
			}
			if (buffer.trim().length > 0) {
				flushLine(buffer, controller);
				buffer = "";
			}
			emitDone(controller);
			controller.close();
		} catch (err) {
			controller.enqueue(desktopSseChunk({ error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } }));
			emitDone(controller);
			controller.close();
		} finally {
			reader.releaseLock();
		}
	} });
};
var desktopGeminiJsonToOpenAiJson = (raw, fallbackModel) => {
	const first = Array.isArray(raw?.candidates) ? asDesktopRec(raw.candidates[0]) : null;
	const firstContent = asDesktopRec(first?.content);
	const parts = Array.isArray(firstContent?.parts) ? firstContent.parts : [];
	const texts = [];
	const reasonings = [];
	const toolCalls = [];
	for (const rawPart of parts) {
		const part = asDesktopRec(rawPart);
		if (!part) continue;
		if (part.thought === true && typeof part.text === "string" && part.text) reasonings.push(part.text);
		else if (typeof part.text === "string" && part.text) texts.push(part.text);
		else {
			const fc = asDesktopRec(part.functionCall);
			if (fc && typeof fc.name === "string" && fc.name) {
				const idx = toolCalls.length;
				toolCalls.push({
					id: typeof fc.id === "string" && fc.id ? fc.id : `call_gemini_${idx}`,
					type: "function",
					function: {
						name: fc.name,
						arguments: JSON.stringify(fc.args ?? {})
					}
				});
			}
		}
	}
	const fr = typeof first?.finishReason === "string" ? first.finishReason : "";
	const finishReason = toolCalls.length > 0 && (fr === "STOP" || !fr) ? "tool_calls" : fr === "MAX_TOKENS" ? "length" : fr === "SAFETY" || fr === "RECITATION" ? "refusal" : "stop";
	const usageMeta = asDesktopRec(raw?.usageMetadata);
	const promptTokens = typeof usageMeta?.promptTokenCount === "number" ? usageMeta.promptTokenCount : 0;
	const completionTokens = (typeof usageMeta?.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0) + (typeof usageMeta?.thoughtsTokenCount === "number" ? usageMeta.thoughtsTokenCount : 0);
	const cachedTokens = typeof usageMeta?.cachedContentTokenCount === "number" ? usageMeta.cachedContentTokenCount : 0;
	const message = {
		role: "assistant",
		content: texts.length > 0 ? texts.join("") : null,
		...reasonings.length > 0 ? { reasoning_content: reasonings.join("") } : {},
		...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
	};
	return {
		id: "chatcmpl-oa-google",
		object: "chat.completion",
		created: Math.floor(Date.now() / 1e3),
		model: fallbackModel,
		choices: [{
			index: 0,
			message,
			finish_reason: finishReason
		}],
		usage: {
			prompt_tokens: promptTokens,
			completion_tokens: completionTokens,
			total_tokens: promptTokens + completionTokens,
			prompt_tokens_details: { cached_tokens: cachedTokens }
		}
	};
};
// src/standalone/desktop-host-bridge/provider-loopback.ts
var DesktopLoopbackError = class extends TaggedError$1("DesktopLoopbackError") {};
var readJsonBodyEffect = (req, limitBytes) => callback((resume) => {
	const chunks = [];
	let total = 0;
	let settled = false;
	const cleanup = () => {
		req.off("data", onData);
		req.off("end", onEnd);
		req.off("error", onError);
		req.off("aborted", onAborted);
	};
	const onData = (c) => {
		if (settled) return;
		const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
		total += buf.length;
		if (total > limitBytes) {
			settled = true;
			cleanup();
			req.pause();
			resume(fail$4(new DesktopLoopbackError({
				message: "Body too large",
				status: 413
			})));
			return;
		}
		chunks.push(buf);
	};
	const onEnd = () => {
		if (settled) return;
		settled = true;
		cleanup();
		resume(succeed$1(Buffer.concat(chunks)));
	};
	const onError = (err) => {
		if (settled) return;
		settled = true;
		cleanup();
		resume(fail$4(new DesktopLoopbackError({
			message: err.message,
			cause: err
		})));
	};
	const onAborted = () => {
		if (settled) return;
		settled = true;
		cleanup();
		resume(fail$4(new DesktopLoopbackError({
			message: "Request aborted",
			status: 499
		})));
	};
	req.on("data", onData);
	req.once("end", onEnd);
	req.once("error", onError);
	req.once("aborted", onAborted);
	return sync(() => {
		settled = true;
		cleanup();
	});
});
var listenLoopbackServerEffect = (server) => callback((resume) => {
	let settled = false;
	const cleanup = () => {
		server.off("error", onError);
		server.off("listening", onListening);
	};
	const onError = (err) => {
		if (settled) return;
		settled = true;
		cleanup();
		resume(fail$4(new DesktopLoopbackError({
			message: err.message,
			cause: err
		})));
	};
	const onListening = () => {
		if (settled) return;
		settled = true;
		cleanup();
		resume(void_);
	};
	server.once("error", onError);
	server.once("listening", onListening);
	server.listen(0, "127.0.0.1");
	return sync(() => {
		settled = true;
		cleanup();
	}).pipe(andThen(try_({
		try: () => {
			server.close();
		},
		catch: (err) => err instanceof Error ? err.message : String(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] loopback server close on listen interrupt ignored: ${reason}`)))));
});
var closeLoopbackServerEffect = (server) => callback((resume) => {
	let settled = false;
	const onClose = () => {
		if (settled) return;
		settled = true;
		resume(void_);
	};
	server.close(onClose);
	return sync(() => {
		settled = true;
	});
});
var createDesktopLoopbackProviderServer = async ({ origin = "", token = "", cookie = "", fetchImpl = fetch, resolveCredential = void 0, defaultUpstreamOrigins = void 0, upstreamTimeoutMs = DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS, onUsageLimit = void 0 } = {}) => {
	const providerProxySecret = `oa_lbp_${randomBytes(24).toString("hex")}`;
	const providerTokenSecret = `oa_ptk_${randomBytes(24).toString("hex")}`;
	const gatewaySecret = `oa_gtw_${randomBytes(24).toString("hex")}`;
	const credCache = new Map();
	let inflightTokenBrokerJobs = 0;
	let bindEpoch = 0;
	const readJsonBody = (req, limitBytes) => desktopBridgeRuntime.runPromise(readJsonBodyEffect(req, limitBytes));
	const sendJsonRes = (res, status, body) => {
		if (res.headersSent || res.writableEnded) {
			if (!res.writableEnded && !res.destroyed) res.end();
			return;
		}
		const payload = JSON.stringify(body);
		res.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"content-length": String(Buffer.byteLength(payload))
		});
		res.end(payload);
	};
	const parseDesktopJsonObjectOr400 = (raw) => {
		let parsed;
		try {
			parsed = JSON.parse(raw.toString("utf8") || "{}");
		} catch {
			throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
		}
		const rec = asDesktopRec(parsed);
		if (!rec) throw Object.assign(new Error("Request body must be a JSON object."), { status: 400 });
		return rec;
	};
	const parseDesktopUpstreamJsonObjectOr502 = (rawText) => {
		let parsed;
		try {
			parsed = JSON.parse(rawText);
		} catch {
			throw Object.assign(new Error("Upstream provider returned malformed JSON."), { status: 502 });
		}
		const rec = asDesktopRec(parsed);
		if (!rec) throw Object.assign(new Error("Upstream provider returned non-object JSON."), { status: 502 });
		return rec;
	};
	let activeProviderAccountId = "";
	let activeProvider = "openagents";
	const fetchExecutionLease = async (forceRefresh = false) => {
		const boundId = activeProviderAccountId;
		const epoch = bindEpoch;
		const cached = credCache.get(boundId);
		if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) return cached;
		if (typeof resolveCredential === "function") {
			const fresh = await resolveCredential({
				providerAccountId: boundId,
				provider: activeProvider,
				forceRefresh
			});
			const entry = {
				...fresh,
				expiresAtMs: fresh.expiresAtMs || Date.now() + 3e5
			};
			if (activeProviderAccountId === boundId && bindEpoch === epoch) credCache.set(boundId, entry);
			return entry;
		}
		if (!origin || !boundId) throw new Error("No control-plane origin configured for provider execution lease.");
		const authHeaders = token ? { authorization: `Bearer ${token}` } : cookie ? { cookie } : {};
		const res = await fetchWithDesktopTimeout(fetchImpl, `${origin.replace(/\/+$/, "")}/api/provider-accounts/${encodeURIComponent(boundId)}/execution-lease`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...authHeaders
			},
			body: JSON.stringify({
				target: "local",
				forceRefresh
			})
		}, upstreamTimeoutMs);
		const text = await res.text();
		if (!res.ok) throw new Error(redactDesktopSecrets(`Execution lease failed (HTTP ${res.status}): ${text.slice(0, 200)}`));
		const parsed = asObj(JSON.parse(text));
		const parsedCred = isObj(parsed.credential) ? parsed.credential : void 0;
		const entry = {
			provider: typeof parsed.provider === "string" && parsed.provider ? parsed.provider : activeProvider,
			...parsedCred ? { credential: parsedCred } : {},
			...typeof parsed.token === "string" ? { token: parsed.token } : {},
			expiresAtMs: typeof parsed.expiresAtMs === "number" && parsed.expiresAtMs > 0 ? parsed.expiresAtMs : Date.now() + 3e5
		};
		if (activeProviderAccountId === boundId && bindEpoch === epoch) credCache.set(boundId, entry);
		return entry;
	};
	const handleDesktopLoopbackRequest = async (req, res) => {
		if (!isDesktopLoopbackAddr(req.socket.remoteAddress)) {
			sendJsonRes(res, 403, { error: "Loopback access only" });
			return;
		}
		if ((String(req.url || "/").split(/[?#]/, 1)[0] || "").startsWith("/local/") && !isSafeDesktopRawProxyPath(req.url)) {
			sendJsonRes(res, 400, { error: "Invalid upstream provider path" });
			return;
		}
		let url;
		try {
			url = new URL(req.url || "/", "http://127.0.0.1");
		} catch {
			sendJsonRes(res, 400, { error: "Invalid request URL" });
			return;
		}
		if (url.pathname.startsWith("/local/") && !isSafeDesktopRawProxyPath(req.url)) {
			sendJsonRes(res, 400, { error: "Invalid upstream provider path" });
			return;
		}
		if (url.pathname === "/local/provider-token") {
			if (req.method !== "POST") {
				sendJsonRes(res, 405, { error: "Method not allowed; use POST" });
				return;
			}
			const supplied = String(req.headers["x-oa-provider-token-secret"] || req.headers["x-oa-session-secret"] || (String(req.headers.authorization || "").toLowerCase().startsWith("bearer ") ? String(req.headers.authorization).slice(7) : "")).trim();
			if (safeEqualDesktopSecret(supplied, providerProxySecret) || safeEqualDesktopSecret(supplied, gatewaySecret) || !safeEqualDesktopSecret(supplied, providerTokenSecret)) {
				sendJsonRes(res, 401, { error: "Invalid provider token secret" });
				return;
			}
			if (inflightTokenBrokerJobs >= 16) {
				sendJsonRes(res, 429, { error: "Token broker concurrency limit exceeded" });
				return;
			}
			inflightTokenBrokerJobs += 1;
			try {
				const raw = await readJsonBody(req, 4096);
				const body = raw.length > 0 ? parseDesktopJsonObjectOr400(raw) : {};
				const leased = await fetchExecutionLease(body.forceRefresh === true);
				const cred = leased.credential || {};
				const credKind = typeof cred.kind === "string" ? cred.kind : "";
				const credAccessToken = typeof cred.accessToken === "string" ? cred.accessToken : "";
				let accessToken = "";
				if (credKind === "oauth_subscription" && credAccessToken) accessToken = credAccessToken;
				else if (credKind === "setup_token" && credAccessToken) accessToken = credAccessToken;
				else if (credKind === "vertex_adc" && credAccessToken) accessToken = credAccessToken;
				else if (!credKind && typeof leased.token === "string" && leased.token) accessToken = leased.token;
				else {
					sendJsonRes(res, 400, { error: `Credential kind "${String(cred.kind || "unknown")}" does not support short-lived access-token brokering.` });
					return;
				}
				sendJsonRes(res, 200, {
					token: accessToken,
					tokenType: "Bearer",
					...leased.expiresAtMs ? { expiresAtMs: leased.expiresAtMs } : {},
					provider: leased.provider
				});
			} catch (err) {
				if (res.headersSent || res.writableEnded) {
					if (!res.writableEnded && !res.destroyed) res.end();
					return;
				}
				sendJsonRes(res, errStatus(err) ?? 502, { error: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) });
			} finally {
				inflightTokenBrokerJobs = Math.max(0, inflightTokenBrokerJobs - 1);
			}
			return;
		}
		const gwRestMatch = /^\/local\/gateway\/(skills|search|describe|call|execute|resume|resource)$/.exec(url.pathname);
		if (url.pathname === "/local/gateway" || gwRestMatch) {
			if (req.method !== "POST") {
				sendJsonRes(res, 405, { error: "Method not allowed; use POST" });
				return;
			}
			const rawAuth = String(req.headers.authorization || "").trim();
			const bearerSec = rawAuth.toLowerCase().startsWith("bearer ") ? rawAuth.slice(7).trim() : "";
			const supplied = String(req.headers["x-oa-session-secret"] || req.headers["x-oa-gateway-secret"] || req.headers["x-oa-mcp-secret"] || bearerSec).trim();
			if (safeEqualDesktopSecret(supplied, providerProxySecret) || safeEqualDesktopSecret(supplied, providerTokenSecret) || !safeEqualDesktopSecret(supplied, gatewaySecret)) {
				sendJsonRes(res, 401, { error: "Invalid gateway secret" });
				return;
			}
			if (!origin) {
				sendJsonRes(res, 503, {
					jsonrpc: "2.0",
					id: null,
					error: {
						code: -32e3,
						message: "No control-plane origin configured for /local/gateway"
					}
				});
				return;
			}
			try {
				const raw = await readJsonBody(req, 4194304);
				const targetUrl = gwRestMatch ? `${origin.replace(/\/+$/, "")}/api/mcp/gateway/${gwRestMatch[1]}` : `${origin.replace(/\/+$/, "")}/mcp/gateway`;
				const upHeaders = {
					"content-type": String(req.headers["content-type"] || "application/json"),
					accept: String(req.headers.accept || "application/json, text/event-stream"),
					...token ? { authorization: `Bearer ${token}` } : cookie ? { cookie } : {}
				};
				for (const h of [
					"mcp-protocol-version",
					"mcp-session-id",
					"mcp-method",
					"mcp-name"
				]) {
					const hv = req.headers[h];
					if (typeof hv === "string" && hv.trim()) upHeaders[h] = hv.trim();
				}
				const upRes = await fetchWithDesktopTimeout(fetchImpl, targetUrl, {
					method: "POST",
					headers: upHeaders,
					...raw.length > 0 ? { body: raw } : {}
				}, upstreamTimeoutMs);
				if (!upRes.ok) {
					const errText = await upRes.text().catch(() => "");
					sendJsonRes(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, { error: redactDesktopSecrets(errText.trim() || `Gateway failed with HTTP ${upRes.status}`).slice(0, 2048) });
					return;
				}
				const resHeaders = {
					"content-type": upRes.headers.get("content-type") || "application/json; charset=utf-8",
					"cache-control": "no-store"
				};
				const mcpSid = upRes.headers.get("mcp-session-id");
				if (mcpSid) resHeaders["mcp-session-id"] = mcpSid;
				const mcpVer = upRes.headers.get("mcp-protocol-version");
				if (mcpVer) resHeaders["mcp-protocol-version"] = mcpVer;
				res.writeHead(upRes.status, resHeaders);
				if (upRes.body) await pipeDesktopWebStreamToNodeResponse(upRes.body, res);
				else res.end(await upRes.text().catch(() => ""));
			} catch (err) {
				if (res.headersSent || res.writableEnded) {
					if (!res.writableEnded && !res.destroyed) res.end();
					return;
				}
				sendJsonRes(res, errStatus(err) ?? 502, { error: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) });
			}
			return;
		}
		const pMatch = /^\/local\/providers\/(anthropic|openai|google)(\/.*)?$/.exec(url.pathname);
		if (pMatch) {
			const provider = pMatch[1] ?? "";
			const subpath = pMatch[2] || "/";
			if (!isSafeDesktopRawProxyPath(req.url) || !isSafeDesktopSubpath(subpath)) {
				sendJsonRes(res, 400, { error: "Invalid upstream provider path" });
				return;
			}
			if (!safeEqualDesktopSecret(String(req.headers["x-oa-session-secret"] || req.headers["x-api-key"] || req.headers["x-goog-api-key"] || (String(req.headers.authorization || "").toLowerCase().startsWith("bearer ") ? String(req.headers.authorization).slice(7) : "")).trim(), providerProxySecret)) {
				sendJsonRes(res, 401, { error: "Invalid provider proxy secret" });
				return;
			}
			if (activeProvider !== "openagents" && activeProvider !== provider) {
				sendJsonRes(res, 403, { error: `Session is bound to provider "${activeProvider}" and cannot proxy "${provider}".` });
				return;
			}
			let rawBody = Buffer.alloc(0);
			if (req.method !== "GET" && req.method !== "HEAD") try {
				rawBody = await readJsonBody(req, 16777216);
			} catch (err) {
				sendJsonRes(res, errStatus(err) || 400, { error: redactDesktopSecrets(err instanceof Error ? err.message : "Failed to read body") });
				return;
			}
			const executeUpstream = async (forceRefresh) => {
				const leased = await fetchExecutionLease(forceRefresh);
				if (leased.provider && leased.provider !== "openagents" && leased.provider !== provider) throw Object.assign(new Error(`Account is bound to provider "${leased.provider}" and cannot proxy "${provider}".`), { status: 403 });
				const cred = leased.credential || {};
				if (cred.kind === "bedrock" && !cred.bedrockApiKey) throw Object.assign(new Error("Amazon Bedrock IAM SigV4 signing is not supported by the loopback proxy; provide a Bedrock API key."), { status: 501 });
				const originRes = resolveDesktopUpstreamOrigin(provider, cred, defaultUpstreamOrigins);
				if (!originRes.ok) throw Object.assign(new Error(originRes.message), { status: 400 });
				const targetOrigin = originRes.origin;
				const requireDesktopSafeModelId = (rawModel) => {
					const check = validateDesktopUpstreamModelId(rawModel);
					if (!check.ok) throw Object.assign(new Error(check.message), { status: 400 });
					return check.value;
				};
				const isChatCompletions = req.method === "POST" && (subpath === "/chat/completions" || subpath === "/v1/chat/completions");
				if (isChatCompletions && provider === "anthropic") {
					const parsed = parseDesktopJsonObjectOr400(rawBody);
					const wantsStream = parsed.stream !== false;
					const anthReq = desktopOpenAiToAnthropicRequest(parsed);
					const model = typeof anthReq.model === "string" ? anthReq.model : "claude";
					const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true);
					let targetUrl;
					let bodyPayload;
					if (cred.kind === "vertex_adc") {
						const safeModel = requireDesktopSafeModelId(model);
						const vBody = {
							...anthReq,
							anthropic_version: "vertex-2023-10-16"
						};
						delete vBody.model;
						const loc = String(cred.gcpLocation || "us-central1").trim() || "us-central1";
						targetUrl = joinDesktopBaseAndPath(targetOrigin, `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`);
						headers.accept = wantsStream ? "text/event-stream" : "application/json";
						bodyPayload = vBody;
					} else if (cred.kind === "bedrock" && !cred.baseUrl) {
						const safeModel = requireDesktopSafeModelId(model);
						const bBody = {
							...anthReq,
							anthropic_version: "bedrock-2023-05-31"
						};
						delete bBody.model;
						delete bBody.stream;
						targetUrl = joinDesktopBaseAndPath(targetOrigin, `/model/${encodeURIComponent(safeModel)}/invoke`);
						headers.accept = "application/json";
						bodyPayload = bBody;
					} else {
						targetUrl = joinDesktopBaseAndPath(targetOrigin, "/v1/messages");
						headers.accept = wantsStream ? "text/event-stream" : "application/json";
						bodyPayload = anthReq;
					}
					return {
						upRes: await fetchWithDesktopTimeout(fetchImpl, targetUrl, {
							method: "POST",
							headers,
							body: JSON.stringify(bodyPayload)
						}, upstreamTimeoutMs),
						cred,
						mode: wantsStream ? "anthropic_chat_translate" : "anthropic_chat_json",
						model
					};
				}
				if (isChatCompletions && provider === "openai") {
					const normalized = normalizeDesktopOpenAiChatRequest(parseDesktopJsonObjectOr400(rawBody));
					const model = typeof normalized.model === "string" ? normalized.model : "gpt-5";
					return {
						upRes: await fetchWithDesktopTimeout(fetchImpl, joinDesktopBaseAndPath(targetOrigin, "/v1/chat/completions"), {
							method: "POST",
							headers: buildDesktopUpstreamHeaders(req, "openai", cred, true),
							body: JSON.stringify(normalized)
						}, upstreamTimeoutMs),
						cred,
						mode: "passthrough",
						model
					};
				}
				if (isChatCompletions && provider === "google") {
					const parsed = parseDesktopJsonObjectOr400(rawBody);
					const wantsStream = parsed.stream !== false;
					const { model, payload } = desktopOpenAiToGeminiRequest(parsed);
					const safeModel = requireDesktopSafeModelId(model);
					const loc = cred.kind === "vertex_adc" ? String(cred.gcpLocation || "us-central1").trim() || "us-central1" : "";
					const targetUrl = joinDesktopBaseAndPath(targetOrigin, cred.kind === "vertex_adc" ? `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}` : `/v1beta/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`);
					const headers = buildDesktopUpstreamHeaders(req, "google", cred, true);
					headers.accept = wantsStream ? "text/event-stream" : "application/json";
					return {
						upRes: await fetchWithDesktopTimeout(fetchImpl, targetUrl, {
							method: "POST",
							headers,
							body: JSON.stringify(payload)
						}, upstreamTimeoutMs),
						cred,
						mode: wantsStream ? "google_chat_translate" : "google_chat_json",
						model: safeModel
					};
				}
				const normalizedPath = normalizeDesktopPassthroughPath(provider, subpath);
				if (!normalizedPath) throw Object.assign(new Error(`Unsupported proxy path "${subpath}" for provider "${provider}".`), { status: 404 });
				if (provider === "anthropic" && req.method === "POST" && normalizedPath === "/v1/messages" && cred.kind === "vertex_adc") {
					const parsed = parseDesktopJsonObjectOr400(rawBody);
					const model = requireDesktopSafeModelId(stripDesktopModelPrefix(typeof parsed.model === "string" ? parsed.model : "") || "claude-sonnet-4-6");
					const wantsStream = parsed.stream === true;
					const vBody = {
						...parsed,
						anthropic_version: "vertex-2023-10-16"
					};
					delete vBody.model;
					const loc = String(cred.gcpLocation || "us-central1").trim() || "us-central1";
					const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true);
					return {
						upRes: await fetchWithDesktopTimeout(fetchImpl, joinDesktopBaseAndPath(targetOrigin, `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(model)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`), {
							method: "POST",
							headers,
							body: JSON.stringify(vBody)
						}, upstreamTimeoutMs),
						cred,
						mode: "passthrough",
						model
					};
				}
				if (provider === "anthropic" && req.method === "POST" && normalizedPath === "/v1/messages" && cred.kind === "bedrock" && !cred.baseUrl) {
					const parsed = parseDesktopJsonObjectOr400(rawBody);
					const model = requireDesktopSafeModelId(stripDesktopModelPrefix(typeof parsed.model === "string" ? parsed.model : "") || "claude-sonnet-4-6");
					const bBody = {
						...parsed,
						anthropic_version: "bedrock-2023-05-31"
					};
					delete bBody.model;
					delete bBody.stream;
					const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true);
					headers.accept = "application/json";
					return {
						upRes: await fetchWithDesktopTimeout(fetchImpl, joinDesktopBaseAndPath(targetOrigin, `/model/${encodeURIComponent(model)}/invoke`), {
							method: "POST",
							headers,
							body: JSON.stringify(bBody)
						}, upstreamTimeoutMs),
						cred,
						mode: "passthrough",
						model
					};
				}
				const safeSearch = sanitizeDesktopUpstreamSearch(url.search);
				const targetUrl = `${joinDesktopBaseAndPath(targetOrigin, normalizedPath)}${safeSearch}`;
				const headers = buildDesktopUpstreamHeaders(req, provider, cred, false);
				return {
					upRes: await fetchWithDesktopTimeout(fetchImpl, targetUrl, {
						method: req.method || "POST",
						headers,
						...req.method !== "GET" && req.method !== "HEAD" && rawBody.length > 0 ? { body: rawBody } : {}
					}, upstreamTimeoutMs),
					cred,
					mode: "passthrough",
					model: ""
				};
			};
			try {
				let attempt = await executeUpstream(false);
				if (attempt.upRes.status === 401 && (attempt.cred.kind === "oauth_subscription" || attempt.cred.kind === "vertex_adc")) {
					await attempt.upRes.body?.cancel().catch((err) => {
						recordNonFatalError("desktop-provider-loopback", err, "retry.cancelBody");
					});
					attempt = await executeUpstream(true);
				}
				const { upRes, mode, model } = attempt;
				if (!upRes.ok) {
					const rawErr = await upRes.text().catch(() => "");
					const limit = classifyDesktopUsageLimit({
						provider,
						providerAccountId: activeProviderAccountId,
						status: upRes.status,
						headers: upRes.headers,
						body: rawErr,
						text: rawErr
					});
					if (limit) {
						try {
							await onUsageLimit?.(limit);
						} catch (err) {
							recordNonFatalError("desktop-provider-loopback", err, "onUsageLimit");
						}
						const msgWithReset = limit.resetAtMs !== void 0 && !limit.message.includes("reset_at_ms=") ? `${limit.message} (reset_at_ms=${limit.resetAtMs})` : limit.message;
						sendJsonRes(res, 429, {
							error: {
								type: "rate_limit_error",
								code: "usage_limit",
								message: redactDesktopSecrets(msgWithReset),
								...limit.resetAtMs !== void 0 ? { reset_at_ms: limit.resetAtMs } : {},
								usage_limit: limit
							},
							...limit.resetAtMs !== void 0 ? { reset_at_ms: limit.resetAtMs } : {},
							usage_limit: limit
						});
						return;
					}
					sendJsonRes(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, { error: {
						message: redactDesktopSecrets(rawErr.trim() || `Upstream ${provider} request failed with HTTP ${upRes.status}`).slice(0, 2048),
						status: upRes.status
					} });
					return;
				}
				if (mode === "anthropic_chat_json") {
					const rawText = await upRes.text();
					const json = parseDesktopUpstreamJsonObjectOr502(rawText);
					sendJsonRes(res, 200, desktopAnthropicJsonToOpenAiJson(json, model));
					return;
				}
				if (mode === "anthropic_chat_translate") {
					if ((upRes.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
						const rawText = await upRes.text();
						const sseStream = desktopAnthropicJsonToOpenAiSse(parseDesktopUpstreamJsonObjectOr502(rawText), model);
						res.writeHead(200, {
							"content-type": "text/event-stream; charset=utf-8",
							"cache-control": "no-store",
							connection: "keep-alive"
						});
						await pipeDesktopWebStreamToNodeResponse(sseStream, res);
						return;
					}
					res.writeHead(200, {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-store",
						connection: "keep-alive"
					});
					await pipeDesktopWebStreamToNodeResponse(upRes.body ? desktopAnthropicSseToOpenAiSse(upRes.body, model) : null, res);
					return;
				}
				if (mode === "google_chat_json") {
					const rawText = await upRes.text();
					const json = parseDesktopUpstreamJsonObjectOr502(rawText);
					sendJsonRes(res, 200, desktopGeminiJsonToOpenAiJson(json, model));
					return;
				}
				if (mode === "google_chat_translate") {
					res.writeHead(200, {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-store",
						connection: "keep-alive"
					});
					await pipeDesktopWebStreamToNodeResponse(upRes.body ? desktopGeminiSseToOpenAiSse(upRes.body, model) : null, res);
					return;
				}
				res.writeHead(upRes.status, {
					"content-type": upRes.headers.get("content-type") || "application/json",
					"cache-control": "no-store"
				});
				if (upRes.body) await pipeDesktopWebStreamToNodeResponse(upRes.body, res);
				else res.end(await upRes.text().catch(() => ""));
			} catch (err) {
				if (res.headersSent || res.writableEnded) {
					if (!res.writableEnded && !res.destroyed) res.end();
					return;
				}
				sendJsonRes(res, errStatus(err) ?? 502, { error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } });
			}
			return;
		}
		sendJsonRes(res, 404, { error: "Not found" });
	};
	const server = http.createServer((req, res) => {
		handleDesktopLoopbackRequest(req, res).catch((err) => {
			if (res.headersSent || res.writableEnded) {
				if (!res.writableEnded && !res.destroyed) try {
					res.end();
				} catch {
					res.destroy();
				}
				return;
			}
			sendJsonRes(res, errStatus(err) ?? 500, { error: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) });
		});
	});
	await desktopBridgeRuntime.runPromise(listenLoopbackServerEffect(server));
	const addr = server.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;
	if (port > 0) activeDesktopBridgePorts.add(port);
	return {
		baseUrl: `http://127.0.0.1:${port}`,
		port,
		providerProxySecret,
		providerTokenSecret,
		gatewaySecret,
		bindAccount(providerAccountId, provider) {
			bindEpoch += 1;
			activeProviderAccountId = String(providerAccountId || "");
			activeProvider = String(provider || "openagents");
			credCache.clear();
		},
		async close() {
			bindEpoch += 1;
			credCache.clear();
			if (port > 0) activeDesktopBridgePorts.delete(port);
			await desktopBridgeRuntime.runPromise(closeLoopbackServerEffect(server));
		}
	};
};
var buildDesktopProjectInstructions = (payload) => {
	const sections = [];
	const pinned = typeof payload?.pinnedContext === "string" ? payload.pinnedContext.trim() : typeof payload?.pinned === "string" ? payload.pinned.trim() : "";
	if (pinned) sections.push(pinned);
	const mem = typeof payload?.memoryDoc === "string" ? payload.memoryDoc.trim() : "";
	if (mem) sections.push(`## Project Memory (MEMORY.md)\n${mem}`);
	const recall = Array.isArray(payload?.recall) ? payload.recall.slice(-4) : [];
	if (recall.length > 0) {
		const lines = ["## Recent Context"];
		for (const rawPair of recall) {
			const pair = asDesktopRec(rawPair);
			if (pair?.task) lines.push(`User: ${String(pair.task).trim()}`);
			if (pair?.reply) lines.push(`Assistant: ${String(pair.reply).trim()}`);
		}
		sections.push(lines.join("\n"));
	}
	return sections.join("\n\n").trim();
};
var splitDesktopCodexAdditionalContext = (text, maxEntryBytes = 4e3) => {
	const trimmed = String(text || "").trim();
	if (!trimmed) return {};
	const cap = Math.max(256, Math.min(4e3, Math.floor(maxEntryBytes)));
	const out = {};
	let chunkIndex = 1;
	let current = "";
	let currentBytes = 0;
	for (const ch of trimmed) {
		const chBytes = Buffer.byteLength(ch, "utf8");
		if (currentBytes + chBytes > cap && current.length > 0) {
			out[`oa_context_${String(chunkIndex).padStart(2, "0")}`] = {
				kind: "application",
				value: current
			};
			chunkIndex += 1;
			current = ch;
			currentBytes = chBytes;
		} else {
			current += ch;
			currentBytes += chBytes;
		}
	}
	if (current.length > 0) out[`oa_context_${String(chunkIndex).padStart(2, "0")}`] = {
		kind: "application",
		value: current
	};
	return out;
};
var buildDesktopHarnessMcpGatewayConfig = ({ gatewayUrl, sessionSecret }) => ({
	claudeMcpConfig: { mcpServers: { "openagents-gateway": {
		type: "http",
		url: gatewayUrl,
		headers: { "x-oa-session-secret": sessionSecret }
	} } },
	codexMcpServers: { "openagents-gateway": {
		url: gatewayUrl,
		http_headers: { "x-oa-session-secret": sessionSecret }
	} },
	acpMcpServers: [{
		name: "openagents-gateway",
		type: "http",
		url: gatewayUrl,
		headers: [{
			name: "x-oa-session-secret",
			value: sessionSecret
		}]
	}]
});
var resolveDesktopClaudePermissionArgs = (mode, gated) => {
	const m = String(mode || "").trim().toLowerCase();
	if (!gated && m === "bypass") return ["--permission-mode", "bypassPermissions"];
	if (m === "plan") return ["--permission-mode", "plan"];
	if (m === "auto-accept-edits") return ["--permission-mode", "acceptEdits"];
	return ["--permission-mode", "default"];
};
var fetchDesktopShortLivedToken = async ({ loopbackBaseUrl, providerTokenSecret, forceRefresh = false, fetchImpl = fetch }) => {
	const res = await fetchWithDesktopTimeout(fetchImpl, `${loopbackBaseUrl.replace(/\/+$/, "")}/local/provider-token`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-oa-provider-token-secret": providerTokenSecret
		},
		body: JSON.stringify({ forceRefresh })
	}, 15e3);
	const text = await res.text();
	if (!res.ok) throw new Error(redactDesktopSecrets(`Token broker failed (HTTP ${res.status}): ${text.slice(0, 200)}`));
	const parsed = asObj(JSON.parse(text));
	const tok = typeof parsed.token === "string" ? parsed.token.trim() : "";
	if (!tok) throw new Error("Token broker returned empty short-lived token.");
	return {
		token: tok,
		expiresAtMs: typeof parsed.expiresAtMs === "number" ? parsed.expiresAtMs : void 0
	};
};
var safeDesktopUnlink = (targetPath) => {
	if (!targetPath) return;
	try {
		fs.rmSync(targetPath, {
			recursive: true,
			force: true
		});
	} catch (err) {
		recordNonFatalError("desktop-provider-loopback", err, `safeDesktopUnlink:${targetPath}`);
	}
};
var sendChildSignalEffect = (child, sig) => try_({
	try: () => {
		if (child.exitCode === null && child.signalCode === null) child.kill(sig);
	},
	catch: (err) => err instanceof Error ? err.message : String(err)
}).pipe(catch_((reason) => logDebug(`[desktop-bridge] child.kill(${sig}) ignored: ${reason}`)));
var killDesktopChildGracefullyEffect = (child) => gen(function* () {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	yield* sendChildSignalEffect(child, "SIGINT");
	const escalationFiber = yield* forkChild(sleep(millis(250)).pipe(andThen(sendChildSignalEffect(child, "SIGTERM")), andThen(sleep(millis(1250))), andThen(sendChildSignalEffect(child, "SIGKILL"))));
	yield* callback((resume) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			resume(void_);
			return void_;
		}
		let settled = false;
		const onExit = () => {
			if (settled) return;
			settled = true;
			child.off("exit", onExit);
			resume(void_);
		};
		child.once("exit", onExit);
		return sync(() => {
			settled = true;
			child.off("exit", onExit);
		});
	}).pipe(timeoutOption(millis(2e3)), asVoid, ensuring$2(interrupt(escalationFiber)));
});
var killDesktopChildGracefully = (child) => {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	desktopBridgeRuntime.runFork(killDesktopChildGracefullyEffect(child));
};
var createDesktopJsonRpcLineTransport = (child, onIncoming, timeoutMs = 3e4) => {
	let nextId = 1;
	const pending = new Map();
	const writeJson = (payload) => {
		if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) return;
		child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
	};
	const processLine = (rawLine) => {
		const line = String(rawLine || "").trim();
		if (!line.startsWith("{")) return;
		try {
			const parsed = JSON.parse(line);
			if (isObj(parsed)) {
				const hasMethod = typeof parsed.method === "string" && parsed.method.length > 0;
				const id = parsed.id;
				if (!hasMethod && typeof id === "number") {
					const entry = pending.get(id);
					if (entry) {
						pending.delete(id);
						desktopBridgeRuntime.runFork(done(entry, succeed$3(parsed)));
						return;
					}
				}
				onIncoming(parsed);
			}
		} catch (err) {
			recordNonFatalError("desktop-provider-loopback", err, "jsonRpc.parseStdoutLine");
		}
	};
	let buf = "";
	const flushBuffer = () => {
		if (!buf) return;
		const rem = buf;
		buf = "";
		for (const part of rem.split("\n")) processLine(part);
	};
	if (child.stdout) {
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
			let nl = buf.indexOf("\n");
			while (nl !== -1) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				processLine(line);
				nl = buf.indexOf("\n");
			}
		});
		child.stdout.on("end", flushBuffer);
	}
	const failAllPending = (reason) => {
		for (const [id, entry] of pending.entries()) {
			pending.delete(id);
			desktopBridgeRuntime.runFork(done(entry, fail$5(new DesktopLoopbackError({ message: reason }))));
		}
	};
	const sendRequestEffect = (method, params) => gen(function* () {
		if (child.killed || child.exitCode !== null || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return yield* fail$4(new DesktopLoopbackError({ message: `Cannot send JSON-RPC "${method}": process stdin is closed` }));
		const id = nextId++;
		const deferred = yield* make$23();
		pending.set(id, deferred);
		writeJson({
			jsonrpc: "2.0",
			id,
			method,
			...params !== void 0 ? { params } : {}
		});
		const timed = yield* _await(deferred).pipe(timeoutOption(millis(Math.max(1, timeoutMs))), ensuring$2(sync(() => {
			pending.delete(id);
		})));
		if (isNone(timed)) return yield* fail$4(new DesktopLoopbackError({ message: `JSON-RPC "${method}" timed out after ${timeoutMs}ms` }));
		return timed.value;
	});
	return {
		sendRequest: (method, params) => desktopBridgeRuntime.runPromise(sendRequestEffect(method, params)),
		sendNotification: (method, params) => {
			writeJson({
				jsonrpc: "2.0",
				method,
				...params !== void 0 ? { params } : {}
			});
		},
		sendResponse: (id, result) => {
			writeJson({
				jsonrpc: "2.0",
				id,
				result
			});
		},
		sendErrorResponse: (id, code, message) => {
			writeJson({
				jsonrpc: "2.0",
				id,
				error: {
					code,
					message
				}
			});
		},
		flushBuffer,
		failAllPending
	};
};
// src/standalone/desktop-host-bridge/provider-turn.ts
var providerTurnsMap = activeDesktopProviderTurns;
var extractExtraAdmittedRoots = (admittedWorktreeRoots) => {
	if (!admittedWorktreeRoots) return [];
	if (admittedWorktreeRoots instanceof Set) return Array.from(admittedWorktreeRoots);
	if (Array.isArray(admittedWorktreeRoots)) return Array.from(admittedWorktreeRoots);
	return [];
};
var executeDesktopProviderTurnCommand = async (command, { realRoots = [], admittedWorktreeRoots = void 0, worktreeOpts = void 0, onAdmitWorktree = void 0, onRevokeWorktree = void 0, bridgeOpts = void 0, fetchImpl = fetch, resolveCredential = void 0, defaultUpstreamOrigins = void 0, onEvent = void 0, onUsageLimit = void 0, tempRoot = void 0, rpcTimeoutMs = 3e4 } = {}) => {
	if (typeof command !== "string" || !command.startsWith("__oa_provider_turn__ ")) return null;
	const startedAt = Date.now();
	const rawJson = command.slice(DESKTOP_PROVIDER_TURN_COMMAND_PREFIX.length).trim();
	let rawPayload;
	try {
		rawPayload = JSON.parse(rawJson);
	} catch {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "invalid_request",
				error: "Malformed JSON payload for __oa_provider_turn__."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	const payload = isObj(rawPayload) ? rawPayload : {};
	const action = String(payload["action"] || "start").trim();
	const threadId = String(payload["threadId"] || payload["sessionId"] || "").trim();
	const turnId = String(payload["turnId"] || `trn_${randomBytes(8).toString("hex")}`).trim();
	if (action === "stop" || action === "approve" || action === "steer") {
		const active = providerTurnsMap.get(threadId);
		if (!active) return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "not_found",
				error: "No active local provider turn for this thread."
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
		if (action === "stop") await active.stop(payload);
		else if (action === "approve") await active.approve(payload);
		else if (action === "steer") await active.steer(payload);
		return {
			refused: false,
			status: "completed",
			exitCode: 0,
			signal: null,
			stdout: `${JSON.stringify({
				ok: true,
				action,
				threadId
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	if (!threadId || !payload["task"]) return {
		refused: false,
		status: "completed",
		exitCode: 1,
		signal: null,
		stdout: `${JSON.stringify({
			ok: false,
			code: "invalid_request",
			error: "threadId and task are required."
		})}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
	let worktreePath = "";
	const rawRepo = payload["repo"];
	const rawRepoRoot = payload["repoRoot"];
	const requestedRepoSlug = typeof rawRepo === "string" && rawRepo.trim() || (typeof rawRepoRoot === "string" && rawRepoRoot.trim() ? nodePath.basename(rawRepoRoot.trim()) : "");
	if (requestedRepoSlug) {
		const rawBranch = payload["branch"];
		const rawBranchName = payload["branchName"];
		const requestedBranch = typeof rawBranch === "string" && rawBranch.trim() || typeof rawBranchName === "string" && rawBranchName.trim() || `oa/${threadId}`;
		const rawBaseRef = payload["baseRef"];
		const wtRes = asObj(await handleDesktopWorktreeRequest({
			action: "ensure",
			threadId,
			repo: requestedRepoSlug,
			branch: requestedBranch,
			...typeof rawBaseRef === "string" && rawBaseRef ? { baseRef: rawBaseRef } : rawBaseRef ? { baseRef: String(rawBaseRef) } : {}
		}, {
			realRoots: [...realRoots],
			...worktreeOpts !== void 0 ? { worktreeOpts } : {},
			...onAdmitWorktree !== void 0 ? { onAdmitWorktree } : {},
			...onRevokeWorktree !== void 0 ? { onRevokeWorktree } : {}
		}));
		if (wtRes["ok"] !== true || typeof wtRes["worktreePath"] !== "string" || !wtRes["worktreePath"]) {
			const wtCode = typeof wtRes["code"] === "string" && wtRes["code"] ? wtRes["code"] : "worktree_error";
			const wtError = typeof wtRes["error"] === "string" && wtRes["error"] ? wtRes["error"] : "Failed to create isolated worktree.";
			return {
				refused: false,
				status: "completed",
				exitCode: 1,
				signal: null,
				stdout: `${JSON.stringify({
					ok: false,
					code: wtCode,
					error: wtError
				})}\n`,
				stderr: "",
				truncated: false,
				durationMs: Date.now() - startedAt
			};
		}
		worktreePath = wtRes["worktreePath"];
	} else if (typeof payload["cwd"] === "string" && payload["cwd"].length > 0) {
		const extraAdmitted = extractExtraAdmittedRoots(admittedWorktreeRoots);
		const effectiveCwdRoots = extraAdmitted.length > 0 ? [...realRoots, ...extraAdmitted] : realRoots;
		const check = isRealPathAllowed(payload["cwd"], effectiveCwdRoots);
		if (!check.ok) return {
			refused: true,
			refusalCode: "outside_workspace",
			error: "Requested cwd is outside admitted workspace roots."
		};
		worktreePath = check.realTarget;
	} else return {
		refused: false,
		status: "completed",
		exitCode: 1,
		signal: null,
		stdout: `${JSON.stringify({
			ok: false,
			code: "invalid_request",
			error: "Either repoRoot or admitted cwd is required."
		})}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
	let materialized;
	try {
		const rawMemoryDoc = payload["memoryDoc"];
		const rawLibFiles = payload["libraryFiles"];
		materialized = materializeWorktreeProjectContext(worktreePath, {
			memoryDoc: typeof rawMemoryDoc === "string" ? rawMemoryDoc : rawMemoryDoc ? String(rawMemoryDoc) : "",
			libraryFiles: Array.isArray(rawLibFiles) ? rawLibFiles.filter(isObj) : []
		});
	} catch (err) {
		return {
			refused: false,
			status: "completed",
			exitCode: 1,
			signal: null,
			stdout: `${JSON.stringify({
				ok: false,
				code: "unsafe_context_path",
				error: err instanceof Error ? err.message : String(err)
			})}\n`,
			stderr: "",
			truncated: false,
			durationMs: Date.now() - startedAt
		};
	}
	const harness = String(payload["harness"] || "oa-worker");
	const provider = String(payload["provider"] || "openagents");
	const providerAccountId = String(payload["providerAccountId"] || "managed_openagents_default");
	const authKind = String(payload["authKind"] || "managed_credits");
	const rawModel = String(payload["model"] || "");
	const cleanModel = stripDesktopModelPrefix(rawModel);
	const permissionMode = String(payload["permissionMode"] || payload["mode"] || (payload["gated"] ? "default" : "bypass"));
	const gated = payload["gated"] === true;
	const timeoutMs = Math.max(1e3, Math.min(3e5, Number(payload["timeoutMs"]) || 12e4));
	const effectiveRpcTimeoutMs = Math.min(timeoutMs, Math.max(500, Number(payload["rpcTimeoutMs"]) || rpcTimeoutMs));
	const instructions = buildDesktopProjectInstructions(payload);
	const tmpBase = tempRoot || os.tmpdir();
	const loopback = await createDesktopLoopbackProviderServer({
		origin: bridgeOpts?.origin || "",
		token: bridgeOpts?.token || "",
		cookie: bridgeOpts?.cookie || "",
		fetchImpl,
		...resolveCredential !== void 0 ? { resolveCredential } : {},
		...defaultUpstreamOrigins !== void 0 ? { defaultUpstreamOrigins } : {},
		...onUsageLimit !== void 0 ? { onUsageLimit } : {}
	});
	loopback.bindAccount(providerAccountId, provider);
	const mcpCfg = buildDesktopHarnessMcpGatewayConfig({
		gatewayUrl: `${loopback.baseUrl}/local/gateway`,
		sessionSecret: loopback.gatewaySecret
	});
	const settler = createDesktopTerminalSettler();
	const collectedEvents = [];
	const emitRaw = (events) => {
		for (const ev of events) {
			collectedEvents.push(ev);
			try {
				onEvent?.(ev);
			} catch (err) {
				recordNonFatalError("desktop-provider-turn", err, "emitRaw.onEvent");
			}
		}
	};
	const terminalState = { onSettled: null };
	const emit = (ev) => {
		const wasSettled = settler.isSettled();
		emitRaw(settler.observe(ev));
		if (!wasSettled && settler.isSettled()) terminalState.onSettled?.();
	};
	const envOverrides = {
		SSH_CONNECTION: "1",
		GIT_TERMINAL_PROMPT: "0",
		OA_SANDBOX_GATEWAY_URL: `${loopback.baseUrl}/local/gateway`,
		OA_SANDBOX_GATEWAY_SECRET: loopback.gatewaySecret
	};
	let binary = String(payload["binary"] || "").trim();
	const rawArgs = payload["args"];
	const prefixArgs = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
	const runtimeLaunch = isObj(payload["runtimeLaunch"]) ? payload["runtimeLaunch"] : null;
	const rawLaunchRuntimeId = runtimeLaunch?.["runtimeId"];
	const rawPayloadRuntimeId = payload["runtimeId"];
	const runtimeId = typeof rawLaunchRuntimeId === "string" && rawLaunchRuntimeId.trim().length > 0 ? rawLaunchRuntimeId.trim() : typeof rawPayloadRuntimeId === "string" && rawPayloadRuntimeId.trim().length > 0 ? rawPayloadRuntimeId.trim() : void 0;
	const rawRegistryAgentId = runtimeLaunch?.["registryAgentId"];
	const registryAgentId = typeof rawRegistryAgentId === "string" && rawRegistryAgentId.trim().length > 0 ? rawRegistryAgentId.trim() : void 0;
	let effectiveSpawnCwd = worktreePath;
	const rawLaunchCwd = runtimeLaunch?.["cwd"];
	if (typeof rawLaunchCwd === "string" && rawLaunchCwd.trim().length > 0) {
		const extraAdmitted = extractExtraAdmittedRoots(admittedWorktreeRoots);
		const effectiveCwdRoots = extraAdmitted.length > 0 ? [
			...realRoots,
			...extraAdmitted,
			worktreePath
		] : [...realRoots, worktreePath];
		const launchCwdCheck = isRealPathAllowed(rawLaunchCwd.trim(), effectiveCwdRoots);
		if (!launchCwdCheck.ok) {
			await loopback.close();
			return {
				refused: true,
				refusalCode: "outside_workspace",
				error: "Requested runtimeLaunch.cwd is outside admitted workspace roots."
			};
		}
		effectiveSpawnCwd = launchCwdCheck.realTarget;
	}
	let spawnArgs = [];
	let tempMcpConfigPath = null;
	let tempCodexHomeDir = null;
	let tempAuthFilePath = null;
	const unlinkTempAuthJsonImmediately = () => {
		if (tempAuthFilePath) safeDesktopUnlink(tempAuthFilePath);
		tempAuthFilePath = null;
	};
	const cleanupTempFiles = () => {
		if (tempMcpConfigPath) safeDesktopUnlink(tempMcpConfigPath);
		tempMcpConfigPath = null;
		unlinkTempAuthJsonImmediately();
		if (tempCodexHomeDir) safeDesktopUnlink(tempCodexHomeDir);
		tempCodexHomeDir = null;
	};
	const providerTurnEnv = loadDesktopHostProviderTurnEnvConfig();
	try {
		if (harness === "oa-worker") {
			binary = binary || providerTurnEnv.workerBin;
			spawnArgs = [...prefixArgs];
			if (provider === "anthropic" || provider === "openai" || provider === "google") {
				envOverrides["OA_AGENT_BACKEND"] = "openrouter";
				envOverrides["OA_AGENT_BASE_URL"] = `${loopback.baseUrl}/local/providers/${provider}`;
				envOverrides["OPENROUTER_API_KEY"] = loopback.providerProxySecret;
			}
			envOverrides["OA_AGENT_PERMISSION_MODE"] = gated ? "default" : "bypass";
		} else if (harness === "claude-code") {
			binary = binary || providerTurnEnv.claudeBin;
			const mcpPath = nodePath.join(tmpBase, `oa-claude-mcp-${randomBytes(8).toString("hex")}.json`);
			fs.writeFileSync(mcpPath, JSON.stringify(mcpCfg.claudeMcpConfig, null, 2), { mode: 384 });
			tempMcpConfigPath = mcpPath;
			spawnArgs = [
				...prefixArgs,
				"--print",
				"--output-format",
				"stream-json",
				"--input-format",
				"stream-json",
				"--verbose",
				"--include-partial-messages",
				"--mcp-config",
				mcpPath,
				...resolveDesktopClaudePermissionArgs(permissionMode, gated)
			];
			if (cleanModel && cleanModel.toLowerCase() !== "default") spawnArgs.push("--model", cleanModel);
			if (instructions) spawnArgs.push("--append-system-prompt", instructions);
			const rawResumeId = payload["resumeSessionId"];
			const resumeId = typeof rawResumeId === "string" ? rawResumeId.trim() : "";
			if (resumeId) {
				spawnArgs.push("--resume", resumeId);
				if (payload["forkSession"] === true) spawnArgs.push("--fork-session");
			}
			if (authKind === "local_cli_discovered" && payload["localConfigDir"]) {
				envOverrides["CLAUDE_CONFIG_DIR"] = String(payload["localConfigDir"]);
				envOverrides["ANTHROPIC_API_KEY"] = void 0;
				envOverrides["ANTHROPIC_BASE_URL"] = void 0;
			} else {
				envOverrides["ANTHROPIC_BASE_URL"] = `${loopback.baseUrl}/local/providers/anthropic`;
				envOverrides["ANTHROPIC_API_KEY"] = loopback.providerProxySecret;
			}
		} else if (harness === "codex-app-server") {
			binary = binary || providerTurnEnv.codexBin;
			spawnArgs = prefixArgs.length > 0 ? [...prefixArgs] : ["app-server"];
			if (authKind === "local_cli_discovered" && payload["localConfigDir"]) {
				envOverrides["CODEX_HOME"] = String(payload["localConfigDir"]);
				envOverrides["OPENAI_API_KEY"] = void 0;
				envOverrides["OPENAI_BASE_URL"] = void 0;
			} else if (authKind === "oauth_subscription") {
				const brokered = await fetchDesktopShortLivedToken({
					loopbackBaseUrl: loopback.baseUrl,
					providerTokenSecret: loopback.providerTokenSecret,
					forceRefresh: false,
					fetchImpl
				});
				const homeDir = fs.mkdtempSync(nodePath.join(tmpBase, "oa-codex-home-"));
				fs.chmodSync(homeDir, 448);
				tempCodexHomeDir = homeDir;
				const authJsonPath = nodePath.join(homeDir, "auth.json");
				fs.writeFileSync(authJsonPath, JSON.stringify({
					auth_mode: "chatgpt",
					tokens: { access_token: brokered.token }
				}), { mode: 384 });
				tempAuthFilePath = authJsonPath;
				envOverrides["CODEX_HOME"] = homeDir;
				envOverrides["OPENAI_API_KEY"] = void 0;
			} else {
				envOverrides["OPENAI_BASE_URL"] = `${loopback.baseUrl}/local/providers/openai`;
				envOverrides["OPENAI_API_KEY"] = loopback.providerProxySecret;
			}
		} else {
			const rawLaunchCmd = runtimeLaunch?.["command"];
			const launchCommand = typeof rawLaunchCmd === "string" && rawLaunchCmd.trim().length > 0 ? rawLaunchCmd.trim() : "";
			const rawLaunchArgs = runtimeLaunch?.["args"];
			const launchArgs = Array.isArray(rawLaunchArgs) ? rawLaunchArgs.map(String) : null;
			binary = launchCommand || binary || (harness === "gemini-acp" ? providerTurnEnv.geminiBin : harness === "antigravity-acp" ? providerTurnEnv.antigravityBin : providerTurnEnv.acpBin);
			spawnArgs = launchArgs !== null ? [...launchArgs] : prefixArgs.length > 0 ? [...prefixArgs] : harness === "gemini-acp" ? ["--experimental-acp"] : harness === "antigravity-acp" ? ["acp"] : [];
			if (harness !== "acp") {
				if (authKind === "local_cli_discovered" && payload["localConfigDir"]) envOverrides["GEMINI_HOME"] = String(payload["localConfigDir"]);
				else {
					envOverrides["GOOGLE_GEMINI_BASE_URL"] = `${loopback.baseUrl}/local/providers/google`;
					envOverrides["GEMINI_API_KEY"] = loopback.providerProxySecret;
				}
			}
			const rawLaunchEnv = runtimeLaunch?.["env"];
			if (isObj(rawLaunchEnv)) {
				for (const [k, v] of Object.entries(rawLaunchEnv)) if (typeof k === "string" && k.trim().length > 0 && v !== void 0 && v !== null) envOverrides[k] = String(v);
			}
		}
		const childEnv = buildSanitizedDesktopChildEnv(getDesktopHostBaseProcessEnv(), envOverrides, { stripGoogleAppCredentials: true });
		await new Promise((resolve) => {
			let finished = false;
			let timer = null;
			let postSettleTimer = null;
			let turnHandle = null;
			const finish = () => {
				if (finished) return;
				finished = true;
				if (timer) clearTimeout(timer);
				if (postSettleTimer) clearTimeout(postSettleTimer);
				if (turnHandle && providerTurnsMap.get(threadId) === turnHandle) providerTurnsMap.delete(threadId);
				cleanupTempFiles();
				resolve();
			};
			if (!binary) {
				emitRaw(settler.settleOnAbort("failed", `No executable configured for harness "${harness}".`));
				finish();
				return;
			}
			let child;
			try {
				child = spawn(binary, spawnArgs, {
					cwd: effectiveSpawnCwd,
					stdio: [
						"pipe",
						"pipe",
						"pipe"
					],
					env: childEnv
				});
			} catch (err) {
				emitRaw(settler.settleOnAbort("failed", `Failed to spawn ${harness} (${binary}): ${err instanceof Error ? err.message : String(err)}`));
				finish();
				return;
			}
			let stderrTail = "";
			let userStopped = false;
			const rpcHolder = { current: null };
			child.stderr.setEncoding("utf8");
			child.stderr.on("data", (c) => {
				stderrTail = (stderrTail + String(c)).slice(-4096);
			});
			timer = setTimeout(() => {
				userStopped = true;
				emitRaw(settler.settleOnAbort("failed", `Local ${harness} turn timed out after ${timeoutMs}ms.`));
				rpcHolder.current?.failAllPending(`Local ${harness} turn timed out after ${timeoutMs}ms.`);
				killDesktopChildGracefully(child);
				finish();
			}, timeoutMs);
			if (typeof timer.unref === "function") timer.unref();
			terminalState.onSettled = () => {
				if (harness === "oa-worker") {
					try {
						if (!child.stdin.destroyed && child.stdin.writable) {
							child.stdin.write(`${JSON.stringify({ stop: true })}\n`, "utf8");
							child.stdin.end();
						}
					} catch (err) {
						recordNonFatalError("desktop-provider-turn", err, "onSettled.oaWorkerStop");
					}
					postSettleTimer = setTimeout(() => killDesktopChildGracefully(child), 500);
					if (typeof postSettleTimer.unref === "function") postSettleTimer.unref();
				} else if (harness === "claude-code") try {
					if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
				} catch (err) {
					recordNonFatalError("desktop-provider-turn", err, "onSettled.claudeStdinEnd");
				}
				else {
					try {
						if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
					} catch (err) {
						recordNonFatalError("desktop-provider-turn", err, "onSettled.rpcStdinEnd");
					}
					killDesktopChildGracefully(child);
				}
			};
			if (harness === "oa-worker" || harness === "claude-code") {
				const claudeNormalizer = harness === "claude-code" ? createDesktopClaudeNormalizer({
					provider: provider === "openagents" ? "anthropic" : provider,
					providerAccountId
				}) : null;
				let stdoutBuf = "";
				const processStdoutLine = (rawLine) => {
					const line = String(rawLine || "").trim();
					if (!line.startsWith("{")) return;
					if (harness === "oa-worker") for (const ev of normalizeDesktopOaWorkerLine(line, {
						provider,
						providerAccountId
					})) emit(ev);
					else if (claudeNormalizer) try {
						const parsed = JSON.parse(line);
						for (const ev of claudeNormalizer.push(parsed)) emit(ev);
					} catch (err) {
						recordNonFatalError("desktop-provider-turn", err, "claudeStdout.parseJson");
					}
				};
				const flushStdoutBuf = () => {
					if (!stdoutBuf) return;
					const rem = stdoutBuf;
					stdoutBuf = "";
					for (const part of rem.split("\n")) processStdoutLine(part);
				};
				child.stdout.setEncoding("utf8");
				child.stdout.on("data", (c) => {
					stdoutBuf += String(c);
					let nl = stdoutBuf.indexOf("\n");
					while (nl !== -1) {
						const line = stdoutBuf.slice(0, nl);
						stdoutBuf = stdoutBuf.slice(nl + 1);
						processStdoutLine(line);
						nl = stdoutBuf.indexOf("\n");
					}
				});
				child.stdout.on("end", flushStdoutBuf);
				turnHandle = {
					async approve(req) {
						const ticket = Number(req["ticket"]) || 0;
						const answer = req["answer"] === true;
						emit({
							kind: "approval",
							approvalStatus: answer ? "approved" : "denied",
							ticket,
							text: String(req["why"] || ""),
							createdAtMs: Date.now()
						});
						if (child.stdin.destroyed || !child.stdin.writable) return;
						if (harness === "oa-worker") child.stdin.write(`${JSON.stringify({
							answer,
							ticket,
							...req["why"] ? { why: String(req["why"]) } : {},
							...req["option"] ? { option: String(req["option"]) } : {}
						})}\n`, "utf8");
						else {
							const requestId = claudeNormalizer?.resolveControlRequestId(ticket) || `ticket-${ticket}`;
							child.stdin.write(`${JSON.stringify({
								type: "control_response",
								response: {
									subtype: "success",
									request_id: requestId,
									response: answer ? {
										behavior: "allow",
										...req["option"] ? { option: String(req["option"]) } : {}
									} : {
										behavior: "deny",
										message: String(req["why"] || "Denied by user")
									}
								}
							})}\n`, "utf8");
						}
					},
					async steer(req) {
						if (child.stdin.destroyed || !child.stdin.writable) return;
						if (harness === "oa-worker") {
							const turnNum = Number(req["turn"]) || 0;
							child.stdin.write(`${JSON.stringify({
								steer: String(req["steer"] || ""),
								id: String(req["id"] || "steer"),
								...turnNum > 0 ? { turn: turnNum } : {}
							})}\n`, "utf8");
						} else child.stdin.write(`${JSON.stringify({
							type: "user",
							message: {
								role: "user",
								content: String(req["steer"] || "")
							}
						})}\n`, "utf8");
					},
					async stop(req) {
						userStopped = true;
						if (harness === "oa-worker" && !child.stdin.destroyed && child.stdin.writable) try {
							child.stdin.write(`${JSON.stringify(req?.["interrupt"] === true ? {
								interrupt: true,
								resubmit: req?.["resubmit"] === true
							} : { stop: true })}\n`, "utf8");
						} catch (err) {
							recordNonFatalError("desktop-provider-turn", err, "stop.oaWorkerStdinWrite");
						}
						emitRaw(settler.settleOnAbort("stopped", ""));
						try {
							if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
						} catch (err) {
							recordNonFatalError("desktop-provider-turn", err, "stop.stdinEnd");
						}
						killDesktopChildGracefully(child);
					}
				};
				providerTurnsMap.set(threadId, turnHandle);
				child.on("error", (err) => {
					emitRaw(settler.settleOnAbort("failed", `Failed to spawn ${harness} (${binary}): ${err.message}`));
					finish();
				});
				child.on("close", (code, signal) => {
					flushStdoutBuf();
					if (!settler.isSettled()) {
						const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed";
						emitRaw(settler.settleOnAbort(reason, userStopped ? "" : stderrTail.trim() || `${harness} exited unexpectedly (code=${String(code)}, signal=${String(signal)})`));
					}
					finish();
				});
				if (!child.stdin.destroyed && child.stdin.writable) {
					if (harness === "oa-worker") {
						if (instructions) child.stdin.write(`${JSON.stringify({ pinned: instructions })}\n`, "utf8");
						const prefixedModel = rawModel && !rawModel.includes("/") && (provider === "anthropic" || provider === "openai" || provider === "google") ? `${provider}/${rawModel}` : rawModel;
						child.stdin.write(`${JSON.stringify({
							task: String(payload["task"]),
							session: threadId,
							cwd: worktreePath,
							...gated ? { gated: true } : {},
							...prefixedModel ? { model: prefixedModel } : {},
							...payload["effort"] ? { effort: String(payload["effort"]) } : {}
						})}\n`, "utf8");
					} else child.stdin.write(`${JSON.stringify({
						type: "user",
						message: {
							role: "user",
							content: String(payload["task"])
						}
					})}\n`, "utf8");
				}
				return;
			}
			if (harness === "codex-app-server") {
				const codexNormalizer = createDesktopCodexNormalizer({
					provider: provider === "openagents" ? "openai" : provider,
					providerAccountId
				});
				let activeThreadId = "";
				let activeTurnId = "";
				let turnStarted = false;
				let pendingStopBeforeTurnStart = false;
				const codexRpc = createDesktopJsonRpcLineTransport(child, (msg) => {
					const method = typeof msg["method"] === "string" ? msg["method"] : "";
					const rawRpcId = msg["id"];
					const rpcId = typeof rawRpcId === "string" || typeof rawRpcId === "number" ? rawRpcId : void 0;
					if (method === "account/chatgptAuthTokens/refresh" && rpcId !== void 0) {
						fetchDesktopShortLivedToken({
							loopbackBaseUrl: loopback.baseUrl,
							providerTokenSecret: loopback.providerTokenSecret,
							forceRefresh: true,
							fetchImpl
						}).then((refreshed) => {
							codexRpc.sendResponse(rpcId, {
								access_token: refreshed.token,
								token_type: "Bearer",
								...refreshed.expiresAtMs !== void 0 ? { expires_at_ms: refreshed.expiresAtMs } : {}
							});
						}).catch((err) => {
							codexRpc.sendErrorResponse(rpcId, -32e3, redactDesktopSecrets(err instanceof Error ? err.message : String(err)));
						});
						return;
					}
					if (method === "turn/started") {
						turnStarted = true;
						const msgParams = asObj(msg["params"]);
						const tId = typeof msgParams["turnId"] === "string" ? msgParams["turnId"] : "";
						if (tId) activeTurnId = tId;
						if (pendingStopBeforeTurnStart && activeThreadId) {
							pendingStopBeforeTurnStart = false;
							codexRpc.sendNotification("turn/interrupt", {
								threadId: activeThreadId,
								turnId: activeTurnId
							});
						}
					}
					for (const ev of codexNormalizer.push(msg)) emit(ev);
				}, effectiveRpcTimeoutMs);
				rpcHolder.current = codexRpc;
				turnHandle = {
					async approve(req) {
						const ticket = Number(req["ticket"]) || 0;
						const answer = req["answer"] === true;
						const pending = codexNormalizer.resolveApprovalRequest(ticket);
						emit({
							kind: "approval",
							approvalStatus: answer ? "approved" : "denied",
							ticket,
							text: String(req["why"] || ""),
							createdAtMs: Date.now()
						});
						if (!pending) return;
						if (pending.method === "item/tool/requestUserInput") {
							codexRpc.sendResponse(pending.rpcId, {
								answer: req["option"] ?? req["why"] ?? (answer ? "yes" : "no"),
								approved: answer
							});
							return;
						}
						const decision = answer ? req["option"] === "allow_session" || req["option"] === "acceptForSession" ? "acceptForSession" : "accept" : req["option"] === "cancel" ? "cancel" : "decline";
						codexRpc.sendResponse(pending.rpcId, { decision });
					},
					async steer(req) {
						if (!activeThreadId) return;
						await codexRpc.sendRequest("turn/steer", {
							threadId: activeThreadId,
							turnId: activeTurnId,
							input: [{
								type: "text",
								text: String(req["steer"] || "")
							}]
						});
					},
					async stop() {
						userStopped = true;
						if (activeThreadId && turnStarted) codexRpc.sendNotification("turn/interrupt", {
							threadId: activeThreadId,
							turnId: activeTurnId
						});
						else pendingStopBeforeTurnStart = true;
						emitRaw(settler.settleOnAbort("stopped", ""));
						killDesktopChildGracefully(child);
					}
				};
				providerTurnsMap.set(threadId, turnHandle);
				child.on("error", (err) => {
					codexRpc.failAllPending(`Failed to spawn codex-app-server: ${err.message}`);
					emitRaw(settler.settleOnAbort("failed", `Failed to spawn codex-app-server (${binary}): ${err.message}`));
					finish();
				});
				child.on("close", (code, signal) => {
					codexRpc.flushBuffer();
					codexRpc.failAllPending(`Codex exited (code=${String(code)}, signal=${String(signal)})`);
					if (!settler.isSettled()) {
						const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed";
						emitRaw(settler.settleOnAbort(reason, userStopped ? "" : stderrTail.trim() || `Codex app-server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`));
					}
					finish();
				});
				(async () => {
					try {
						try {
							await codexRpc.sendRequest("initialize", { clientInfo: {
								name: "openagents",
								version: "1.0.0"
							} });
							codexRpc.sendNotification("initialized", {});
						} catch (err) {
							killDesktopChildGracefully(child);
							throw err;
						} finally {
							unlinkTempAuthJsonImmediately();
						}
						if (userStopped || settler.isSettled()) return;
						const approvalPolicy = !gated && permissionMode === "bypass" ? "never" : permissionMode === "auto" ? "on-failure" : "on-request";
						const threadResObj = asObj(asObj(await codexRpc.sendRequest("thread/start", {
							cwd: worktreePath,
							...cleanModel && cleanModel.toLowerCase() !== "default" ? { model: cleanModel } : {},
							approvalPolicy,
							mcp_servers: mcpCfg.codexMcpServers
						}))["result"]);
						const nestedThreadObj = asObj(threadResObj["thread"]);
						activeThreadId = typeof threadResObj["threadId"] === "string" && threadResObj["threadId"] || typeof nestedThreadObj["id"] === "string" && nestedThreadObj["id"] || threadId;
						if (userStopped || settler.isSettled()) return;
						const additionalContext = splitDesktopCodexAdditionalContext(instructions, 4e3);
						const turnResObj = asObj(asObj(await codexRpc.sendRequest("turn/start", {
							threadId: activeThreadId,
							input: [{
								type: "text",
								text: String(payload["task"])
							}],
							...cleanModel && cleanModel.toLowerCase() !== "default" ? { model: cleanModel } : {},
							...payload["effort"] ? { reasoningEffort: String(payload["effort"]) } : {},
							...Object.keys(additionalContext).length > 0 ? { additionalContext } : {}
						}))["result"]);
						const nestedTurnObj = asObj(turnResObj["turn"]);
						activeTurnId = typeof turnResObj["turnId"] === "string" && turnResObj["turnId"] || typeof nestedTurnObj["id"] === "string" && nestedTurnObj["id"] || turnId;
						if ((userStopped || pendingStopBeforeTurnStart) && turnStarted && activeThreadId) {
							pendingStopBeforeTurnStart = false;
							codexRpc.sendNotification("turn/interrupt", {
								threadId: activeThreadId,
								turnId: activeTurnId
							});
						}
					} catch (err) {
						if (!settler.isSettled()) emitRaw(settler.settleOnAbort(userStopped ? "stopped" : "failed", userStopped ? "" : err instanceof Error ? err.message : String(err)));
						killDesktopChildGracefully(child);
					}
				})();
				return;
			}
			const acpNormalizer = createDesktopAcpNormalizer(harness, {
				provider: harness === "acp" ? "unknown" : provider === "openagents" ? "google" : provider,
				providerAccountId
			});
			let acpSessionId = "";
			let supportsAntigravitySystemAppend = false;
			let sentInitialContext = false;
			const acpRpc = createDesktopJsonRpcLineTransport(child, (msg) => {
				for (const ev of acpNormalizer.push(msg)) emit(ev);
			}, effectiveRpcTimeoutMs);
			rpcHolder.current = acpRpc;
			turnHandle = {
				async approve(req) {
					const ticket = Number(req["ticket"]) || 0;
					const answer = req["answer"] === true;
					const pending = acpNormalizer.resolvePermissionRequest(ticket);
					emit({
						kind: "approval",
						approvalStatus: answer ? "approved" : "denied",
						ticket,
						text: String(req["why"] || ""),
						createdAtMs: Date.now()
					});
					if (!pending) return;
					const optsList = pending.options;
					if (!answer) {
						const rejectOpt = optsList.find((o) => Boolean(req["option"]) && o.optionId === String(req["option"]) || o.kind === "reject_once" || o.kind === "reject_always");
						if (rejectOpt) acpRpc.sendResponse(pending.rpcId, { outcome: {
							outcome: "selected",
							optionId: rejectOpt.optionId
						} });
						else acpRpc.sendResponse(pending.rpcId, { outcome: { outcome: "cancelled" } });
						return;
					}
					const chosen = (req["option"] ? optsList.find((o) => o.optionId === String(req["option"])) : void 0) || optsList.find((o) => o.kind === "allow_once" || o.kind === "allow_always") || optsList[0];
					if (chosen) acpRpc.sendResponse(pending.rpcId, { outcome: {
						outcome: "selected",
						optionId: chosen.optionId
					} });
					else acpRpc.sendResponse(pending.rpcId, { outcome: { outcome: "cancelled" } });
				},
				async steer(req) {
					if (harness !== "antigravity-acp" || !acpSessionId) return;
					await acpRpc.sendRequest("session/prompt", {
						sessionId: acpSessionId,
						prompt: [{
							type: "text",
							text: String(req["steer"] || "")
						}]
					});
				},
				async stop() {
					userStopped = true;
					if (acpSessionId) acpRpc.sendNotification("session/cancel", { sessionId: acpSessionId });
					emitRaw(settler.settleOnAbort("stopped", ""));
					killDesktopChildGracefully(child);
				}
			};
			providerTurnsMap.set(threadId, turnHandle);
			child.on("error", (err) => {
				acpRpc.failAllPending(`Failed to spawn ${harness}: ${err.message}`);
				emitRaw(settler.settleOnAbort("failed", `Failed to spawn ${harness} (${binary}): ${err.message}`));
				finish();
			});
			child.on("close", (code, signal) => {
				acpRpc.flushBuffer();
				acpRpc.failAllPending(`ACP process exited (code=${String(code)}, signal=${String(signal)})`);
				if (!settler.isSettled()) {
					const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed";
					emitRaw(settler.settleOnAbort(reason, userStopped ? "" : stderrTail.trim() || `ACP process (${harness}) exited unexpectedly (code=${String(code)}, signal=${String(signal)})`));
				}
				finish();
			});
			(async () => {
				try {
					const initRes = await acpRpc.sendRequest("initialize", {
						protocolVersion: 1,
						clientCapabilities: {}
					});
					if (harness === "antigravity-acp") supportsAntigravitySystemAppend = asObj(asObj(asObj(asObj(asObj(asObj(initRes)["result"])["agentCapabilities"])["_meta"])["antigravity"])["systemPrompt"])["append"] === true;
					else supportsAntigravitySystemAppend = false;
					if (userStopped || settler.isSettled()) return;
					const sessionNewParams = {
						cwd: worktreePath,
						mcpServers: mcpCfg.acpMcpServers
					};
					if (harness === "antigravity-acp" && supportsAntigravitySystemAppend && instructions) {
						sessionNewParams["_meta"] = { antigravity: { systemPrompt: { append: instructions } } };
						sentInitialContext = true;
					}
					const sessionResObj = asObj(asObj(await acpRpc.sendRequest("session/new", sessionNewParams))["result"]);
					acpSessionId = typeof sessionResObj["sessionId"] === "string" && sessionResObj["sessionId"] || threadId;
					if (userStopped || settler.isSettled()) return;
					const promptText = !sentInitialContext && instructions ? `${instructions}\n\n---\n\n${String(payload["task"])}` : String(payload["task"]);
					sentInitialContext = true;
					const promptRes = await acpRpc.sendRequest("session/prompt", {
						sessionId: acpSessionId,
						prompt: [{
							type: "text",
							text: promptText
						}]
					});
					for (const ev of acpNormalizer.push(promptRes)) emit(ev);
				} catch (err) {
					if (!settler.isSettled()) emitRaw(settler.settleOnAbort(userStopped ? "stopped" : "failed", userStopped ? "" : err instanceof Error ? err.message : String(err)));
					killDesktopChildGracefully(child);
				}
			})();
		});
	} catch (err) {
		cleanupTempFiles();
		if (!settler.isSettled()) emitRaw(settler.settleOnAbort("failed", err instanceof Error ? err.message : String(err)));
	} finally {
		cleanupTempFiles();
		await loopback.close();
	}
	let checkpointRef;
	let gitCheckpoint;
	if (worktreePath && threadId && turnId) try {
		const capObj = asObj(await wsCaptureGitCheckpointAtRoot(worktreePath, {
			threadId,
			turnId,
			isBaseline: false
		}));
		const capData = asObj(capObj["data"]);
		if (capObj["ok"] === true && capData["status"] === "ready" && typeof capData["ref"] === "string") {
			checkpointRef = capData["ref"];
			gitCheckpoint = {
				ref: capData["ref"],
				...typeof capData["baselineRef"] === "string" && capData["baselineRef"] ? { baselineRef: capData["baselineRef"] } : {},
				capturedAtMs: typeof capData["capturedAtMs"] === "number" ? capData["capturedAtMs"] : Date.now(),
				status: "ready",
				source: "desktop_host",
				repos: Array.isArray(capData["repos"]) ? capData["repos"] : []
			};
		}
	} catch (err) {
		recordNonFatalError("desktop-provider-turn", err, "captureCheckpoint");
	}
	const response = {
		ok: true,
		threadId,
		turnId,
		harness,
		provider,
		...runtimeId ? { runtimeId } : {},
		...registryAgentId ? { registryAgentId } : {},
		worktreePath: effectiveSpawnCwd,
		...checkpointRef ? { checkpointRef } : {},
		...gitCheckpoint ? { gitCheckpoint } : {},
		materializedFiles: materialized.written,
		events: collectedEvents
	};
	return {
		refused: false,
		status: "completed",
		exitCode: 0,
		signal: null,
		stdout: `${JSON.stringify(response)}\n`,
		stderr: "",
		truncated: false,
		durationMs: Date.now() - startedAt
	};
};
// ../../packages/effuse/src/liveClient.ts
var DEFAULT_RECONNECT_INITIAL_DELAY_MS = 250;
var DEFAULT_RECONNECT_MAX_DELAY_MS = 1e4;
function unrefTimerIfSupported(handle) {
	if (typeof handle === "object" && handle !== null && "unref" in handle) {
		const fn = handle.unref;
		if (typeof fn === "function") fn.call(handle);
	}
}
function createEffuseLiveClient(options) {
	let ws = null;
	let nextSubId = 1;
	let state = "closed";
	let explicitlyClosed = false;
	let reconnectAttempt = 0;
	let reconnectTimer = null;
	let pingTimer = null;
	const reconnectEnabled = options.reconnect !== false;
	const reconnectConfig = {
		initialDelayMs: Math.max(1, typeof options.reconnect === "object" && options.reconnect !== null ? options.reconnect.initialDelayMs ?? DEFAULT_RECONNECT_INITIAL_DELAY_MS : DEFAULT_RECONNECT_INITIAL_DELAY_MS),
		maxDelayMs: Math.max(1, typeof options.reconnect === "object" && options.reconnect !== null ? options.reconnect.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS : DEFAULT_RECONNECT_MAX_DELAY_MS),
		maxAttempts: typeof options.reconnect === "object" && options.reconnect !== null && options.reconnect.maxAttempts !== void 0 ? Math.max(0, Math.trunc(options.reconnect.maxAttempts)) : Number.POSITIVE_INFINITY,
		random: typeof options.reconnect === "object" && options.reconnect !== null && options.reconnect.random ? options.reconnect.random : Math.random
	};
	const setState = (next) => {
		if (state === next) return;
		state = next;
		options.onConnectionStateChange?.(next);
	};
	const clearPingTimer = () => {
		if (pingTimer !== null) {
			clearInterval(pingTimer);
			pingTimer = null;
		}
	};
	const clearReconnectTimer = () => {
		if (reconnectTimer !== null) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
	};
	const channelHandlers = new Map();
	const queryHandlers = new Map();
	const sendIfOpen = (frame) => {
		if (ws !== null && ws.readyState === 1) ws.send(JSON.stringify(frame));
	};
	const replayActiveSubscriptions = (sock) => {
		for (const [channel, subOpts] of channelHandlers.entries()) {
			if (sock.readyState !== 1) return;
			sock.send(JSON.stringify({
				type: "subscribe",
				channel,
				...subOpts.channelData !== void 0 ? { channelData: subOpts.channelData } : {}
			}));
		}
		for (const [subscriptionId, qh] of queryHandlers.entries()) {
			if (sock.readyState !== 1) return;
			sock.send(JSON.stringify({
				type: "live_query.subscribe",
				subscriptionId,
				query: qh.query,
				args: qh.args,
				...qh.lastKnownDigest !== void 0 ? { lastKnownDigest: qh.lastKnownDigest } : {}
			}));
		}
	};
	const resolveTargetUrl = async () => {
		const resolver = options.resolveUrl ?? options.resolveWebSocketUrl;
		const trimmed = (resolver ? await resolver() : options.url ?? "").trim();
		if (trimmed.length === 0) throw new Error("EffuseLiveClient requires a non-empty url or resolveUrl() result.");
		return trimmed;
	};
	const computeReconnectDelayMs = (attemptIdx) => {
		const expCap = Math.min(reconnectConfig.maxDelayMs, reconnectConfig.initialDelayMs * Math.pow(2, attemptIdx));
		const minFloor = Math.min(25, reconnectConfig.initialDelayMs);
		const span = Math.max(0, expCap - minFloor);
		const u = Math.max(0, Math.min(1, reconnectConfig.random()));
		return Math.trunc(minFloor + u * span);
	};
	const scheduleReconnect = () => {
		if (explicitlyClosed || !reconnectEnabled) {
			setState("closed");
			return;
		}
		if (reconnectAttempt >= reconnectConfig.maxAttempts) {
			setState("closed");
			return;
		}
		if (reconnectTimer !== null) return;
		setState("reconnecting");
		const delayMs = computeReconnectDelayMs(reconnectAttempt);
		reconnectAttempt += 1;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			if (explicitlyClosed) return;
			openSocket(true).catch(() => {
				if (!explicitlyClosed) scheduleReconnect();
			});
		}, delayMs);
		unrefTimerIfSupported(reconnectTimer);
	};
	const startPingLoop = (sock) => {
		clearPingTimer();
		const intervalMs = options.pingIntervalMs;
		if (intervalMs === void 0 || !Number.isFinite(intervalMs) || intervalMs <= 0) return;
		pingTimer = setInterval(() => {
			if (ws === sock && sock.readyState === 1) try {
				sock.send(JSON.stringify({ type: "ping" }));
			} catch {}
		}, Math.max(10, Math.trunc(intervalMs)));
		unrefTimerIfSupported(pingTimer);
	};
	const openSocket = async (isReconnect) => {
		if (!isReconnect) setState("connecting");
		const targetUrl = await resolveTargetUrl();
		if (explicitlyClosed) {
			setState("closed");
			return;
		}
		const factory = options.webSocketFactory ?? ((u) => new globalThis.WebSocket(u));
		await new Promise((resolve, reject) => {
			let sock;
			try {
				sock = factory(targetUrl);
			} catch (err) {
				reject(err instanceof Error ? err : new Error(String(err)));
				return;
			}
			ws = sock;
			let settled = false;
			sock.addEventListener("open", () => {
				if (explicitlyClosed || ws !== sock) {
					try {
						sock.close(1e3, "Client closed");
					} catch {}
					if (!settled) {
						settled = true;
						resolve();
					}
					return;
				}
				reconnectAttempt = 0;
				setState("connected");
				startPingLoop(sock);
				replayActiveSubscriptions(sock);
				if (!settled) {
					settled = true;
					resolve();
				}
			});
			sock.addEventListener("error", (err) => {
				if (!settled) {
					settled = true;
					reject(err instanceof Error ? err : new Error("Effuse WebSocket connection failed."));
				}
			});
			sock.addEventListener("close", () => {
				if (ws === sock) {
					clearPingTimer();
					ws = null;
				}
				if (explicitlyClosed) {
					setState("closed");
					if (!settled) {
						settled = true;
						resolve();
					}
					return;
				}
				if (!settled) {
					settled = true;
					reject(new Error("Effuse WebSocket closed before open."));
					return;
				}
				scheduleReconnect();
			});
			sock.addEventListener("message", (ev) => {
				const raw = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
				let parsed;
				try {
					parsed = JSON.parse(raw);
				} catch {
					return;
				}
				const kind = parsed["type"];
				if (kind === "event") {
					const ch = String(parsed["channel"] ?? "");
					const handler = channelHandlers.get(ch);
					if (handler) handler.onEvent(String(parsed["event"] ?? ""), parsed["payload"], parsed);
				} else if (kind === "subscribed") {
					const ch = String(parsed["channel"] ?? "");
					channelHandlers.get(ch)?.onSubscribed?.({
						socketId: String(parsed["socketId"] ?? ""),
						...Array.isArray(parsed["members"]) ? { members: parsed["members"] } : {}
					});
				} else if (kind === "error") {
					const ch = String(parsed["channel"] ?? "");
					channelHandlers.get(ch)?.onError?.({
						code: String(parsed["code"] ?? "error"),
						message: String(parsed["message"] ?? "")
					});
				} else if (kind === "live_query.snapshot") {
					const subId = String(parsed["subscriptionId"] ?? "");
					const qh = queryHandlers.get(subId);
					if (qh) {
						if (typeof parsed["digest"] === "string" && parsed["digest"].length > 0) qh.lastKnownDigest = parsed["digest"];
						qh.onSnapshot(parsed);
					}
				} else if (kind === "live_query.unchanged") {
					const subId = String(parsed["subscriptionId"] ?? "");
					const qh = queryHandlers.get(subId);
					if (qh) {
						if (typeof parsed["digest"] === "string" && parsed["digest"].length > 0) qh.lastKnownDigest = parsed["digest"];
						qh.onUnchanged?.(parsed);
					}
				} else if (kind === "live_query.error") {
					const subId = String(parsed["subscriptionId"] ?? "");
					queryHandlers.get(subId)?.onError?.(parsed);
				}
			});
		});
	};
	const connect = async () => {
		explicitlyClosed = false;
		reconnectAttempt = 0;
		clearReconnectTimer();
		await openSocket(false);
	};
	return {
		connect,
		connectionState: () => state,
		close: () => {
			explicitlyClosed = true;
			clearReconnectTimer();
			clearPingTimer();
			if (ws !== null) {
				const active = ws;
				ws = null;
				try {
					active.close(1e3, "Client closed");
				} catch {}
			}
			setState("closed");
		},
		subscribeChannel: (channel, subOpts) => {
			channelHandlers.set(channel, subOpts);
			sendIfOpen({
				type: "subscribe",
				channel,
				...subOpts.channelData !== void 0 ? { channelData: subOpts.channelData } : {}
			});
			return () => {
				channelHandlers.delete(channel);
				sendIfOpen({
					type: "unsubscribe",
					channel
				});
			};
		},
		watchQuery: (query, args, watchOpts) => {
			const subscriptionId = `lq_${nextSubId++}`;
			queryHandlers.set(subscriptionId, {
				query,
				args,
				onSnapshot: watchOpts.onSnapshot,
				onUnchanged: watchOpts.onUnchanged,
				onError: watchOpts.onError,
				lastKnownDigest: void 0
			});
			sendIfOpen({
				type: "live_query.subscribe",
				subscriptionId,
				query,
				args
			});
			return () => {
				queryHandlers.delete(subscriptionId);
				sendIfOpen({
					type: "live_query.unsubscribe",
					subscriptionId
				});
			};
		}
	};
}
// src/standalone/desktop-host-bridge/relay-effuse-client.ts
var DesktopBridgeError = class extends TaggedError$1("DesktopBridgeError") {};
var formatBridgeError = (err) => err instanceof Error ? err.message : String(err);
var toBridgeError = (err) => err instanceof DesktopBridgeError ? err : new DesktopBridgeError({
	message: formatBridgeError(err),
	cause: err
});
var stripUndefinedArgs = (obj) => {
	const out = {};
	for (const [k, v] of Object.entries(obj)) if (v !== void 0) out[k] = v;
	return out;
};
var toEffuseWsUrl = (baseUrl) => {
	const clean = baseUrl.trim().replace(/\/+$/, "");
	if (clean.startsWith("wss://") || clean.startsWith("ws://")) return clean.endsWith("/_effuse/ws") ? clean : `${clean}/_effuse/ws`;
	if (clean.startsWith("https://")) return `wss://${clean.slice(8)}/_effuse/ws`;
	if (clean.startsWith("http://")) return `ws://${clean.slice(7)}/_effuse/ws`;
	return `wss://${clean}/_effuse/ws`;
};
var createDefaultEffuseRelayClient = (syncUrl, options = {}) => {
	const fetchFn = options.fetchImpl ?? globalThis.fetch;
	const cleanBase = syncUrl.trim().replace(/\/+$/, "");
	const wsUrl = toEffuseWsUrl(cleanBase);
	let tokenFetcher = null;
	let latestBearer = "";
	const wsFactory = (targetUrl) => {
		const headers = {};
		if (latestBearer) headers["authorization"] = `Bearer ${latestBearer}`;
		if (options.cookie) headers["cookie"] = options.cookie;
		if (options.webSocketFactory) return options.webSocketFactory(targetUrl, headers);
		const WsCtor = globalThis.WebSocket;
		return Object.keys(headers).length > 0 ? new WsCtor(targetUrl, { headers }) : new WsCtor(targetUrl);
	};
	const liveClient = createEffuseLiveClient({
		resolveUrl: async () => {
			if (tokenFetcher) {
				const refreshed = await tokenFetcher({ forceRefreshToken: false });
				if (typeof refreshed === "string" && refreshed.trim().length > 0) latestBearer = refreshed.trim();
			}
			return wsUrl;
		},
		webSocketFactory: wsFactory,
		reconnect: {
			initialDelayMs: 250,
			maxDelayMs: 1e4
		},
		pingIntervalMs: 25e3
	});
	return {
		setAuth: (fetchToken, onChange) => {
			tokenFetcher = fetchToken;
			(async () => {
				try {
					const initial = await fetchToken({ forceRefreshToken: false });
					if (!initial || !initial.trim()) {
						onChange?.(false);
						return;
					}
					latestBearer = initial.trim();
					await liveClient.connect();
					onChange?.(true);
				} catch {
					onChange?.(false);
				}
			})();
		},
		mutation: async (fnRef, args) => {
			if (tokenFetcher) {
				const fresh = await tokenFetcher({ forceRefreshToken: false });
				if (typeof fresh === "string" && fresh.trim().length > 0) latestBearer = fresh.trim();
			}
			const headers = {
				accept: "application/json",
				"content-type": "application/json",
				"Idempotency-Key": randomUUID(),
				...latestBearer ? { authorization: `Bearer ${latestBearer}` } : {},
				...options.cookie ? { cookie: options.cookie } : {}
			};
			const res = await fetchFn(`${cleanBase}/api/sync/mutate`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					path: String(fnRef),
					args: stripUndefinedArgs(args)
				})
			});
			const rawText = await res.text();
			let parsed = null;
			try {
				const decoded = JSON.parse(rawText);
				if (isObj(decoded)) parsed = decoded;
			} catch {
				parsed = null;
			}
			if (res.ok && parsed) {
				if (parsed["status"] === "success") return parsed["value"];
				if (parsed["status"] !== "error") {
					if ("data" in parsed) return parsed["data"];
					if ("value" in parsed) return parsed["value"];
					return parsed;
				}
			}
			throw new DesktopBridgeError({
				message: parsed && typeof parsed["errorMessage"] === "string" && parsed["errorMessage"] || parsed && typeof parsed["message"] === "string" && parsed["message"] || parsed && typeof parsed["error"] === "string" && parsed["error"] || rawText.slice(0, 240) || `Effuse mutation ${String(fnRef)} failed (HTTP ${res.status})`,
				status: res.status
			});
		},
		onUpdate: (fnRef, args, callback, onError) => liveClient.watchQuery(String(fnRef), stripUndefinedArgs(args), {
			onSnapshot: (snap) => {
				callback(Array.isArray(snap.data) ? snap.data : []);
			},
			onError: (err) => {
				onError?.(new Error(`${err.code}: ${err.message}`));
			}
		}),
		close: async () => {
			liveClient.close();
		}
	};
};
var uploadDesktopBlobEffect = ({ syncUrl, convexUrl, generateUploadUrl, payload, contentType = "text/plain; charset=utf-8", fetchImpl = fetch }) => gen(function* () {
	const baseUrl = (syncUrl || convexUrl || "https://openagents.com").trim().replace(/\/+$/, "");
	const rawSpec = yield* tryPromise({
		try: () => generateUploadUrl(),
		catch: toBridgeError
	});
	let rawUploadUrl = "";
	let method = "POST";
	const headers = { "content-type": contentType };
	let preallocatedStorageId;
	if (typeof rawSpec === "string" && rawSpec.trim().length > 0) {
		rawUploadUrl = rawSpec.trim();
		if (rawUploadUrl.includes("X-Amz-Signature=") || rawUploadUrl.includes("/_effuse/storage/upload/")) method = "PUT";
	} else if (isObj(rawSpec) && typeof rawSpec["url"] === "string" && rawSpec["url"].trim()) {
		rawUploadUrl = rawSpec["url"].trim();
		method = rawSpec["method"] === "POST" ? "POST" : "PUT";
		if (isObj(rawSpec["headers"])) {
			for (const [hk, hv] of Object.entries(rawSpec["headers"])) if (typeof hv === "string") headers[hk] = hv;
		}
		const idCandidate = rawSpec["storageId"] ?? rawSpec["blobId"];
		if (typeof idCandidate === "string" && idCandidate.trim().length > 0) preallocatedStorageId = idCandidate.trim();
	}
	if (!rawUploadUrl) return yield* fail$4(new DesktopBridgeError({ message: "events:generateUploadUrl returned empty URL" }));
	const uploadUrl = rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://") ? rawUploadUrl : `${baseUrl}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`;
	const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
	const res = yield* tryPromise({
		try: () => fetchImpl(uploadUrl, {
			method,
			headers,
			body: new Uint8Array(bytes)
		}),
		catch: toBridgeError
	});
	if (!res.ok) return yield* fail$4(new DesktopBridgeError({ message: `Cloud storage upload failed (HTTP ${res.status})` }));
	const rawBody = yield* tryPromise({
		try: () => res.text(),
		catch: toBridgeError
	});
	let responseStorageId;
	if (rawBody.trim().length > 0) try {
		const parsed = JSON.parse(rawBody);
		const bodyObj = asObj(parsed);
		const idField = bodyObj["storageId"] ?? bodyObj["blobId"];
		if (isObj(parsed) && typeof idField === "string" && idField.length > 0) responseStorageId = idField;
	} catch {
		responseStorageId = void 0;
	}
	const finalStorageId = responseStorageId ?? preallocatedStorageId;
	if (typeof finalStorageId !== "string" || finalStorageId.length === 0) return yield* fail$4(new DesktopBridgeError({ message: "Cloud storage upload response missing storageId" }));
	return {
		storageId: finalStorageId,
		byteLength: bytes.byteLength
	};
});
var uploadDesktopBlob = (options) => desktopBridgeRuntime.runPromise(uploadDesktopBlobEffect(options));
var uploadDesktopBlobToConvex = uploadDesktopBlob;
var prepareCompleteExecPayloadEffect = ({ execId, result, syncUrl, convexUrl, generateUploadUrl, fetchImpl = fetch }) => gen(function* () {
	const rawStdout = String(result.stdout || "");
	const rawStderr = String(result.stderr || "");
	const stdoutBytes = utf8ByteLength(rawStdout);
	const stderrBytes = utf8ByteLength(rawStderr);
	let inlineStdout = rawStdout;
	let inlineStderr = rawStderr;
	let stdoutStorageId = void 0;
	let truncated = Boolean(result.truncated);
	if (stdoutBytes > 262144 || stderrBytes > 262144) {
		const uploadAsJson = stderrBytes > MAX_OUTPUT_BYTES;
		const blobContent = uploadAsJson ? JSON.stringify({
			stdout: rawStdout,
			stderr: rawStderr
		}) : rawStdout;
		const uploaded = yield* uploadDesktopBlobEffect({
			syncUrl: syncUrl ?? convexUrl,
			generateUploadUrl,
			payload: blobContent,
			contentType: uploadAsJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
			fetchImpl
		}).pipe(matchEffect({
			onFailure: (err) => logDebug(`[desktop-bridge] Cloud storage offload failed; truncating inline output: ${err.message}`).pipe(as(null)),
			onSuccess: (res) => succeed$1(res)
		}));
		if (uploaded) {
			stdoutStorageId = uploaded.storageId;
			if (stdoutBytes > 262144) {
				const notice = `\n[desktop-host-bridge: ${stdoutBytes} bytes offloaded to cloud storage ${uploaded.storageId}]`;
				inlineStdout = `${sliceUtf8Bytes(rawStdout, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`;
			}
			if (stderrBytes > 262144) {
				const notice = `\n[desktop-host-bridge: ${stderrBytes} bytes offloaded to cloud storage ${uploaded.storageId}]`;
				inlineStderr = `${sliceUtf8Bytes(rawStderr, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`;
			}
		} else {
			if (stdoutBytes > 262144) {
				inlineStdout = sliceUtf8Bytes(rawStdout, MAX_OUTPUT_BYTES);
				truncated = true;
			}
			if (stderrBytes > 262144) {
				inlineStderr = sliceUtf8Bytes(rawStderr, MAX_OUTPUT_BYTES);
				truncated = true;
			}
		}
	}
	return {
		execId,
		status: result.status === "timeout" ? "timeout" : result.status === "failed" ? "failed" : "completed",
		exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
		signal: typeof result.signal === "string" ? result.signal : null,
		stdout: inlineStdout,
		...stdoutStorageId ? { stdoutStorageId } : {},
		stderr: inlineStderr,
		truncated,
		durationMs: typeof result.durationMs === "number" ? result.durationMs : 0,
		...result.error ? { error: String(result.error) } : {}
	};
});
var prepareCompleteExecPayload = (options) => desktopBridgeRuntime.runPromise(prepareCompleteExecPayloadEffect(options));
// src/standalone/desktop-host-bridge/relay-effuse.ts
var runBoundedCommandEffect = (command, cwd, timeoutMs, maxCaptureBytes = MAX_OUTPUT_BYTES) => gen(function* () {
	const startedAt = yield* currentTimeMillis;
	const isWin = process.platform === "win32";
	const shell = isWin ? process.env["COMSPEC"] || "cmd.exe" : "/bin/sh";
	const args = isWin ? [
		"/d",
		"/s",
		"/c",
		command
	] : ["-lc", command];
	let stdoutBytes = 0;
	let stderrBytes = 0;
	const stdoutChunks = [];
	const stderrChunks = [];
	let truncated = false;
	let timedOut = false;
	const child = spawn(shell, args, {
		cwd,
		detached: !isWin,
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		env: buildSanitizedDesktopChildEnv(process.env, { SSH_CONNECTION: "1" })
	});
	const killTreeEffect = (sig) => try_({
		try: () => {
			if (!isWin && child.pid) process.kill(-child.pid, sig);
			else child.kill(sig);
		},
		catch: (err) => formatBridgeError(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] killTree(${sig}) ignored (process exited): ${reason}`)));
	const timeoutFiber = yield* forkChild(sleep(millis(Math.max(0, timeoutMs))).pipe(andThen(sync(() => {
		timedOut = true;
	})), andThen(killTreeEffect("SIGTERM")), andThen(sleep(millis(2e3))), andThen(killTreeEffect("SIGKILL"))));
	const outcome = yield* callback((resume) => {
		let settled = false;
		const cleanup = () => {
			child.stdout.off("data", onStdout);
			child.stderr.off("data", onStderr);
			child.off("error", onError);
			child.off("close", onClose);
		};
		const onStdout = (chunk) => {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (stdoutBytes + buf.length <= maxCaptureBytes) {
				stdoutChunks.push(buf);
				stdoutBytes += buf.length;
			} else {
				const remain = maxCaptureBytes - stdoutBytes;
				if (remain > 0) {
					stdoutChunks.push(buf.subarray(0, remain));
					stdoutBytes += remain;
				}
				truncated = true;
			}
		};
		const onStderr = (chunk) => {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (stderrBytes + buf.length <= maxCaptureBytes) {
				stderrChunks.push(buf);
				stderrBytes += buf.length;
			} else {
				const remain = maxCaptureBytes - stderrBytes;
				if (remain > 0) {
					stderrChunks.push(buf.subarray(0, remain));
					stderrBytes += remain;
				}
				truncated = true;
			}
		};
		const onError = (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			resume(succeed$1({
				kind: "error",
				code: null,
				signal: null,
				errorMessage: err.message
			}));
		};
		const onClose = (code, signal) => {
			if (settled) return;
			settled = true;
			cleanup();
			resume(succeed$1({
				kind: "close",
				code,
				signal
			}));
		};
		child.stdout.on("data", onStdout);
		child.stderr.on("data", onStderr);
		child.on("error", onError);
		child.on("close", onClose);
		return sync(() => {
			settled = true;
			cleanup();
		}).pipe(andThen(killTreeEffect("SIGTERM")));
	}).pipe(ensuring$2(interrupt(timeoutFiber)));
	const durationMs = Math.max(0, (yield* currentTimeMillis) - startedAt);
	const stdout = Buffer.concat(stdoutChunks).toString("utf8");
	const stderr = Buffer.concat(stderrChunks).toString("utf8");
	if (outcome.kind === "error") {
		const errorMessage = outcome.errorMessage ?? "spawn error";
		return {
			status: "failed",
			exitCode: null,
			signal: null,
			stdout,
			stderr: `${stderr}\n${errorMessage}`.trim(),
			truncated,
			durationMs,
			error: errorMessage
		};
	}
	if (timedOut) return {
		status: "timeout",
		exitCode: outcome.code,
		signal: outcome.signal || "SIGTERM",
		stdout,
		stderr: `${stderr}\n[desktop-host-bridge: command timed out after ${timeoutMs}ms]`.trim(),
		truncated,
		durationMs,
		error: `Command timed out after ${timeoutMs}ms`
	};
	return {
		status: "completed",
		exitCode: outcome.code,
		signal: outcome.signal || null,
		stdout,
		stderr,
		truncated,
		durationMs
	};
});
var runBoundedCommand = (command, cwd, timeoutMs, maxCaptureBytes = MAX_OUTPUT_BYTES) => desktopBridgeRuntime.runPromise(runBoundedCommandEffect(command, cwd, timeoutMs, maxCaptureBytes));
var writeStateFileIfConfigured = (opts, payload) => {
	if (!opts.stateFile) return;
	fs.writeFileSync(opts.stateFile, JSON.stringify(payload, null, 2), { mode: 384 });
};
var runEffuseRelayEffect = ({ opts, syncAuth, hostId, realRoots, generation, fetchImpl = fetch, webSocketFactory = void 0, createClientImpl = null, makeFunctionRefImpl = null, runCommandImpl = runBoundedCommand, chatHistoryOpts = void 0, worktreeOpts = void 0, authTimeoutMs = 12e3 }) => scoped(gen(function* () {
	const ctx = yield* context();
	const runFork = runForkWith(ctx);
	const runPromise = runPromiseWith(ctx);
	const effectiveSyncUrl = (syncAuth.syncUrl || syncAuth.convexUrl || opts.syncUrl || opts.convexUrl || opts.origin || "https://openagents.com").trim().replace(/\/+$/, "");
	if (!createClientImpl && !webSocketFactory && typeof globalThis.WebSocket !== "function") return {
		started: false,
		reason: "websocket_unavailable"
	};
	const makeFnRef = makeFunctionRefImpl ?? ((name) => name);
	let cachedToken = syncAuth.token;
	let cachedExpiresAtMs = syncAuth.expiresAtMs;
	let stopping = false;
	const clientOpts = {
		fetchImpl,
		...webSocketFactory ? { webSocketFactory } : {},
		...opts.cookie ? { cookie: opts.cookie } : {}
	};
	const client = createClientImpl ? createClientImpl(effectiveSyncUrl, clientOpts) : createDefaultEffuseRelayClient(effectiveSyncUrl, clientOpts);
	const closeClientSafeEffect = () => tryPromise({
		try: () => client.close(),
		catch: (err) => formatBridgeError(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] Effuse client close ignored: ${reason}`)));
	const mutateEffect = (fnRef, args) => tryPromise({
		try: () => client.mutation(fnRef, args),
		catch: toBridgeError
	});
	const fetchFreshTokenEffect = ({ forceRefreshToken } = {}) => gen(function* () {
		const now = yield* currentTimeMillis;
		if (!forceRefreshToken && cachedToken && now < cachedExpiresAtMs - 6e4) return cachedToken;
		const refreshed = yield* tryPromise({
			try: () => acquireSyncToken(opts, fetchImpl),
			catch: (err) => formatBridgeError(err)
		}).pipe(catch_((reason) => succeed$1({
			ok: false,
			reason
		})));
		if (!refreshed.ok || typeof refreshed.token !== "string") {
			yield* logWarning(`[desktop-bridge] sync-token refresh failed (${"reason" in refreshed && typeof refreshed.reason === "string" ? refreshed.reason : "unknown"})`);
			return null;
		}
		cachedToken = refreshed.token;
		const refreshedNow = yield* currentTimeMillis;
		cachedExpiresAtMs = typeof refreshed.expiresAtMs === "number" ? refreshed.expiresAtMs : refreshedNow + 54e4;
		return cachedToken;
	});
	const fetchFreshToken = (args = {}) => runPromise(fetchFreshTokenEffect(args));
	const authDeferred = yield* make$23();
	let authSettled = false;
	client.setAuth(fetchFreshToken, (isAuthenticated) => {
		if (!authSettled) {
			authSettled = true;
			doneUnsafe(authDeferred, succeed$3(Boolean(isAuthenticated)));
		} else if (!isAuthenticated && !stopping) runFork(logWarning("[desktop-bridge] Effuse WS auth dropped; refreshing…"));
	});
	if (!getOrElse(yield* _await(authDeferred).pipe(timeoutOption(millis(Math.max(1, authTimeoutMs)))), () => false)) {
		yield* closeClientSafeEffect();
		return {
			started: false,
			reason: "effuse_auth_failed"
		};
	}
	const refRegisterHost = makeFnRef("desktop:registerHost");
	const refHeartbeatHost = makeFnRef("desktop:heartbeatHost");
	const refIssueGrant = makeFnRef("desktop:issueGrant");
	const refRevokeHost = makeFnRef("desktop:revokeHost");
	const refPendingExecs = makeFnRef("desktop:pendingExecs");
	const refClaimExec = makeFnRef("desktop:claimExec");
	const refCompleteExec = makeFnRef("desktop:completeExec");
	const refGenerateUploadUrl = makeFnRef("events:generateUploadUrl");
	const refSyncLocalDiscovered = makeFnRef("providerAccounts:syncLocalDiscovered");
	const maxRuns = Math.max(1, Math.min(16, Number(opts.maxRuns) || computeDefaultMaxRuns()));
	const collectCapabilities = createHostTelemetryCollector(realRoots, maxRuns, {
		allowChatHistory: Boolean(opts.allowChatHistory),
		hostId,
		hostLabel: opts.label
	});
	const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts);
	const grantWorkspaceRoots = realRoots.includes(managedWorktreeRoot) ? [...realRoots] : [...realRoots, managedWorktreeRoot];
	const admittedWorktreeRoots = new Set();
	let activeExecCount = 0;
	let lastDiscoveredFingerprint = "";
	const refreshLocalModelsSafeEffect = () => {
		const refresh = collectCapabilities.refreshLocalModels;
		if (!refresh) return void_;
		return tryPromise({
			try: () => refresh(),
			catch: (err) => formatBridgeError(err)
		}).pipe(asVoid, catch_((reason) => logDebug(`[desktop-bridge] refreshLocalModels ignored: ${reason}`)));
	};
	const syncDiscoveredLocalAccountsEffect = () => gen(function* () {
		const payloadAccounts = probeLocalProviderClis({
			hostId,
			hostLabel: opts.label
		}).accounts.map((a) => ({
			providerAccountId: a.providerAccountId,
			provider: a.provider,
			label: a.label,
			identitySummary: a.identitySummary,
			availableModels: a.availableModels,
			status: a.status,
			...a.statusDetail ? { statusDetail: a.statusDetail } : {}
		}));
		const fingerprint = JSON.stringify(payloadAccounts);
		if (fingerprint === lastDiscoveredFingerprint) return;
		yield* mutateEffect(refSyncLocalDiscovered, {
			desktopHostId: hostId,
			hostLabel: opts.label,
			accounts: payloadAccounts
		});
		lastDiscoveredFingerprint = fingerprint;
	}).pipe(catch_((err) => logDebug(`[desktop-bridge] syncLocalDiscovered skipped (non-fatal): ${formatBridgeError(err)}`)));
	const readLocalSwarmSummaryForRelay = () => {
		try {
			const modelsRoot = process.env["OPENAGENTS_MODELS_DIR"]?.trim() || nodePath.join(os.homedir(), ".openagents", "models");
			const summaryPath = nodePath.join(modelsRoot, "swarm-summary.json");
			if (!fs.existsSync(summaryPath)) return void 0;
			const st = fs.statSync(summaryPath);
			if (!st.isFile() || st.size <= 0 || st.size > 65536) return void 0;
			const raw = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
			if (!isObj(raw) || typeof raw["enabled"] !== "boolean" || !Array.isArray(raw["torrents"])) return;
			return raw;
		} catch {
			return;
		}
	};
	yield* refreshLocalModelsSafeEffect();
	const initialSwarmSummary = readLocalSwarmSummaryForRelay();
	const hostDoc = asObj(yield* mutateEffect(refRegisterHost, {
		hostId,
		label: opts.label,
		hostname: os.hostname(),
		platform: process.platform,
		arch: process.arch,
		generation,
		workspaceRoots: grantWorkspaceRoots,
		capabilities: collectCapabilities(0),
		...initialSwarmSummary !== void 0 ? { swarmSummary: initialSwarmSummary } : {}
	}));
	const grantDoc = asObj(yield* mutateEffect(refIssueGrant, {
		hostId,
		rights: opts.allowChatHistory ? ["consult_read", "terminal"] : ["terminal"],
		workspaceRoots: grantWorkspaceRoots,
		ttlSeconds: opts.ttlSeconds
	}));
	yield* syncDiscoveredLocalAccountsEffect();
	const fallbackEpoch = typeof hostDoc["epoch"] === "number" ? hostDoc["epoch"] : 1;
	let currentEpoch = typeof grantDoc["epoch"] === "number" ? grantDoc["epoch"] : fallbackEpoch;
	const activeGrantId = typeof grantDoc["grantId"] === "string" ? grantDoc["grantId"] : String(grantDoc["grantId"] ?? "");
	const activeGrantEpoch = grantDoc["epoch"];
	writeStateFileIfConfigured(opts, {
		transport: "effuse",
		syncUrl: effectiveSyncUrl,
		hostId,
		grantId: activeGrantId,
		epoch: currentEpoch,
		origin: opts.origin,
		workspaceRoots: realRoots,
		startedAtMs: yield* currentTimeMillis
	});
	yield* logInfo(`[desktop-bridge] connected (effuse) url=${effectiveSyncUrl} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`);
	yield* logInfo(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`);
	if (opts.allowChatHistory) yield* logInfo(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`);
	let unsubPending = null;
	const doneDeferred = yield* make$23();
	const execFibers = yield* make$4();
	const execSemaphore = yield* make$19(maxRuns);
	const publishHeartbeatEffect = () => gen(function* () {
		if (stopping) return;
		yield* refreshLocalModelsSafeEffect();
		const hbSwarmSummary = readLocalSwarmSummaryForRelay();
		const rawHb = yield* mutateEffect(refHeartbeatHost, {
			hostId,
			capabilities: collectCapabilities(activeExecCount),
			...hbSwarmSummary !== void 0 ? { swarmSummary: hbSwarmSummary } : {}
		});
		const hbEpoch = asObj(rawHb)["epoch"];
		if (isObj(rawHb) && typeof hbEpoch === "number" && hbEpoch > currentEpoch) {
			yield* logInfo(`[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${hbEpoch}); local grant ${activeGrantId} revoked.`);
			currentEpoch = hbEpoch;
		}
		yield* syncDiscoveredLocalAccountsEffect();
	}).pipe(catch_((err) => stopping ? void_ : logWarning(`[desktop-bridge] heartbeatHost failed: ${formatBridgeError(err)}`)));
	const heartbeatInterval = millis(Math.max(1, opts.heartbeatMs));
	const heartbeatFiber = yield* forkScoped(sleep(heartbeatInterval).pipe(andThen(repeat(publishHeartbeatEffect(), spaced(heartbeatInterval)))));
	const cleanupAndStopEffect = (reason, exitProcess = false) => gen(function* () {
		if (stopping) return;
		stopping = true;
		yield* interrupt(heartbeatFiber);
		yield* try_({
			try: () => {
				if (typeof unsubPending === "function") unsubPending();
				else if (unsubPending && typeof unsubPending.unsubscribe === "function") unsubPending.unsubscribe();
			},
			catch: (err) => formatBridgeError(err)
		}).pipe(catch_((errReason) => logDebug(`[desktop-bridge] unsubscribe ignored: ${errReason}`)));
		yield* mutateEffect(refRevokeHost, {
			hostId,
			reason
		}).pipe(asVoid, catch_((err) => logDebug(`[desktop-bridge] best-effort revokeHost failed on exit: ${formatBridgeError(err)}`)));
		yield* closeClientSafeEffect();
		doneUnsafe(doneDeferred, void_$1);
		if (exitProcess) process.exit(0);
	});
	yield* addFinalizer(() => stopping ? void_ : cleanupAndStopEffect("desktop-bridge scope closed", false));
	yield* acquireRelease(sync(() => {
		const onSigInt = () => {
			runFork(logInfo("[desktop-bridge] SIGINT received — revoking NIP-HOST grant and closing Effuse socket…").pipe(andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGINT)", true))));
		};
		const onSigTerm = () => {
			runFork(logInfo("[desktop-bridge] SIGTERM received — revoking NIP-HOST grant and closing Effuse socket…").pipe(andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGTERM)", true))));
		};
		process.on("SIGINT", onSigInt);
		process.on("SIGTERM", onSigTerm);
		return {
			onSigInt,
			onSigTerm
		};
	}), ({ onSigInt, onSigTerm }) => sync(() => {
		process.removeListener("SIGINT", onSigInt);
		process.removeListener("SIGTERM", onSigTerm);
	}));
	const seenExecIds = new Set();
	let pendingExecCount = 0;
	const completeWithPreparedEffect = (execId, result) => prepareCompleteExecPayloadEffect({
		execId,
		result,
		syncUrl: effectiveSyncUrl,
		generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
		fetchImpl
	}).pipe(flatMap((payload) => mutateEffect(refCompleteExec, payload)), asVoid);
	const processExecEffect = (exec) => gen(function* () {
		const rawExecId = exec["execId"];
		if (stopping || typeof rawExecId !== "string" || !rawExecId) return;
		const execId = rawExecId;
		const claimedOpt = yield* mutateEffect(refClaimExec, {
			execId,
			claimedBy: hostId
		}).pipe(matchEffect({
			onFailure: (err) => logWarning(`[desktop-bridge] claimExec skipped exec=${execId}: ${err.message}`).pipe(as(none())),
			onSuccess: (val) => succeed$1(some(val))
		}));
		if (isNone(claimedOpt)) return;
		const claimed = claimedOpt.value;
		const req = isObj(claimed) ? claimed : exec;
		if (req["grantId"] !== activeGrantId || req["epoch"] !== activeGrantEpoch || currentEpoch !== activeGrantEpoch) {
			yield* mutateEffect(refCompleteExec, {
				execId,
				status: "refused",
				refusalCode: currentEpoch !== activeGrantEpoch ? "revoked" : "stale_epoch",
				error: "Desktop host refused request: grant or epoch mismatch."
			});
			return;
		}
		const reqCommand = typeof req["command"] === "string" ? req["command"] : "";
		const chatsOutcome = executeDesktopChatsCommand(reqCommand, {
			allowChatHistory: Boolean(opts.allowChatHistory),
			chatHistoryOpts
		});
		if (chatsOutcome !== null) {
			if (chatsOutcome.refused) {
				yield* logWarning(`[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} exec=${execId}`);
				yield* mutateEffect(refCompleteExec, {
					execId,
					status: "refused",
					refusalCode: chatsOutcome.refusalCode,
					error: chatsOutcome.error
				}).pipe(catch_(() => mutateEffect(refCompleteExec, {
					execId,
					status: "refused",
					refusalCode: "forbidden",
					error: chatsOutcome.error
				})));
				return;
			}
			yield* logInfo(`[desktop-bridge] CHATS (effuse) exec=${execId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, chatsOutcome);
			return;
		}
		const worktreeOutcome = yield* tryPromise({
			try: () => executeDesktopWorktreeCommand(reqCommand, {
				realRoots,
				...worktreeOpts !== void 0 ? { worktreeOpts } : {},
				onAdmitWorktree: (wtRealPath) => {
					admittedWorktreeRoots.add(wtRealPath);
				},
				onRevokeWorktree: (wtRealPath) => {
					admittedWorktreeRoots.delete(wtRealPath);
				}
			}),
			catch: toBridgeError
		});
		if (worktreeOutcome !== null) {
			yield* logInfo(`[desktop-bridge] WORKTREE (effuse) exec=${execId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, worktreeOutcome);
			return;
		}
		const workspaceOutcome = yield* tryPromise({
			try: () => executeDesktopWorkspaceCommand(reqCommand, {
				realRoots: [...realRoots],
				admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
				...worktreeOpts !== void 0 ? { worktreeOpts } : {}
			}),
			catch: toBridgeError
		});
		if (workspaceOutcome !== null) {
			yield* logInfo(`[desktop-bridge] WORKSPACE (effuse) exec=${execId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, workspaceOutcome);
			return;
		}
		const handoffOutcome = yield* tryPromise({
			try: () => executeDesktopHandoffCommand(reqCommand, {
				realRoots,
				admittedWorktreeRoots,
				...worktreeOpts !== void 0 ? { worktreeOpts } : {},
				onAdmitWorktree: (wtRealPath) => {
					admittedWorktreeRoots.add(wtRealPath);
				}
			}),
			catch: toBridgeError
		});
		if (handoffOutcome !== null) {
			yield* logInfo(`[desktop-bridge] HANDOFF (effuse) exec=${execId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, handoffOutcome);
			return;
		}
		const previewOutcome = yield* tryPromise({
			try: () => executeDesktopPreviewCommand(reqCommand, { fetchImpl }),
			catch: toBridgeError
		});
		if (previewOutcome !== null) {
			yield* logInfo(`[desktop-bridge] PREVIEW (effuse) exec=${execId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, previewOutcome);
			return;
		}
		const acpRuntimeOutcome = yield* tryPromise({
			try: () => executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl }),
			catch: toBridgeError
		});
		if (acpRuntimeOutcome !== null) {
			yield* logInfo(`[desktop-bridge] ACP_RUNTIME (effuse) exec=${execId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, acpRuntimeOutcome);
			return;
		}
		const providerTurnOutcome = yield* tryPromise({
			try: () => executeDesktopProviderTurnCommand(reqCommand, {
				realRoots,
				admittedWorktreeRoots,
				...worktreeOpts !== void 0 ? { worktreeOpts } : {},
				onAdmitWorktree: (wtRealPath) => {
					admittedWorktreeRoots.add(wtRealPath);
				},
				onRevokeWorktree: (wtRealPath) => {
					admittedWorktreeRoots.delete(wtRealPath);
				},
				bridgeOpts: opts,
				fetchImpl
			}),
			catch: toBridgeError
		});
		if (providerTurnOutcome !== null) {
			if (providerTurnOutcome.refused) {
				yield* mutateEffect(refCompleteExec, {
					execId,
					status: "refused",
					refusalCode: providerTurnOutcome.refusalCode || "forbidden",
					error: providerTurnOutcome.error || "Refused local provider turn."
				});
				return;
			}
			yield* logInfo(`[desktop-bridge] PROVIDER_TURN (effuse) exec=${execId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`);
			yield* completeWithPreparedEffect(execId, providerTurnOutcome);
			return;
		}
		const effectiveRoots = admittedWorktreeRoots.size > 0 ? [...realRoots, ...admittedWorktreeRoots] : realRoots;
		const rawReqCwd = req["cwd"];
		const pathCheck = typeof rawReqCwd === "string" ? isRealPathAllowed(rawReqCwd, effectiveRoots) : {
			ok: false,
			realTarget: ""
		};
		if (!pathCheck.ok) {
			yield* logWarning(`[desktop-bridge] REFUSED outside_workspace exec=${execId} cwd=${String(rawReqCwd ?? "")}`);
			yield* mutateEffect(refCompleteExec, {
				execId,
				status: "refused",
				refusalCode: "outside_workspace",
				error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${String(rawReqCwd ?? "")}`
			});
			return;
		}
		const reqTimeoutMs = typeof req["timeoutMs"] === "number" && req["timeoutMs"] > 0 ? req["timeoutMs"] : 6e4;
		const result = yield* acquireUseRelease(sync(() => {
			activeExecCount += 1;
			if (!opts.once) runFork(publishHeartbeatEffect());
		}), () => gen(function* () {
			yield* logInfo(`[desktop-bridge] EXEC (effuse) exec=${execId} active=${activeExecCount}/${maxRuns} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`);
			const cmdResult = runCommandImpl === runBoundedCommand ? yield* runBoundedCommandEffect(reqCommand, pathCheck.realTarget, reqTimeoutMs, MAX_SYNC_CAPTURE_BYTES) : yield* tryPromise({
				try: () => runCommandImpl(reqCommand, pathCheck.realTarget, reqTimeoutMs, MAX_SYNC_CAPTURE_BYTES),
				catch: toBridgeError
			});
			yield* logInfo(`[desktop-bridge] DONE (effuse) exec=${execId} status=${cmdResult.status} exit=${String(cmdResult.exitCode)} duration=${cmdResult.durationMs}ms`);
			return cmdResult;
		}), () => sync(() => {
			activeExecCount = Math.max(0, activeExecCount - 1);
			if (!opts.once) runFork(publishHeartbeatEffect());
		}));
		yield* completeWithPreparedEffect(execId, result);
	});
	const pendingQueryArgs = typeof syncAuth.accountId === "string" && syncAuth.accountId.trim().length > 0 ? {
		accountId: syncAuth.accountId.trim(),
		hostId
	} : { hostId };
	unsubPending = client.onUpdate(refPendingExecs, pendingQueryArgs, (pendingList) => {
		if (stopping) return;
		const items = Array.isArray(pendingList) ? pendingList : [];
		const newlyQueued = [];
		for (const exec of items) {
			if (!isObj(exec) || typeof exec["execId"] !== "string") continue;
			const execId = exec["execId"];
			if (seenExecIds.has(execId)) continue;
			seenExecIds.add(execId);
			pendingExecCount += 1;
			newlyQueued.push({
				execId,
				exec
			});
		}
		for (const { execId, exec } of newlyQueued) runFork(run(execFibers, execId, execSemaphore.withPermits(1)(processExecEffect(exec)).pipe(catch_((err) => logError(`[desktop-bridge] exec processing error: ${formatBridgeError(err)}`)), ensuring$2(suspend$2(() => {
			pendingExecCount = Math.max(0, pendingExecCount - 1);
			if (opts.once && pendingExecCount === 0) return cleanupAndStopEffect("desktop-bridge --once completed", false);
			return void_;
		})))));
		if (opts.once && items.length === 0 && pendingExecCount === 0) runFork(cleanupAndStopEffect("desktop-bridge --once idle", false));
	}, (err) => {
		if (!stopping) runFork(logError(`[desktop-bridge] pendingExecs subscription error: ${formatBridgeError(err)}`));
	});
	yield* _await(doneDeferred);
	return {
		started: true,
		hostId,
		grantId: activeGrantId,
		epoch: currentEpoch
	};
}));
var runEffuseRelay = (options) => desktopBridgeRuntime.runPromise(runEffuseRelayEffect(options));
var runConvexRelay = runEffuseRelay;
// src/standalone/desktop-host-bridge/relay-http.ts
var formatHttpRelayError = (err) => err instanceof Error ? err.message : String(err);
var toHttpBridgeError = (err) => err instanceof DesktopBridgeError ? err : new DesktopBridgeError({
	message: formatHttpRelayError(err),
	cause: err
});
var runHttpLongPollRelayEffect = ({ opts, hostId, realRoots, generation, fetchImpl = fetch, runCommandImpl = runBoundedCommand, chatHistoryOpts = void 0, worktreeOpts = void 0 }) => scoped(gen(function* () {
	const runFork = runForkWith(yield* context());
	const collectCapabilities = createHostTelemetryCollector(realRoots, Math.max(1, Math.min(16, Number(opts.maxRuns) || computeDefaultMaxRuns())), {
		allowChatHistory: Boolean(opts.allowChatHistory),
		hostId,
		hostLabel: opts.label
	});
	const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts);
	const grantWorkspaceRoots = realRoots.includes(managedWorktreeRoot) ? [...realRoots] : [...realRoots, managedWorktreeRoot];
	const admittedWorktreeRoots = new Set();
	const apiJsonEffect = (method, routePath, body) => tryPromise({
		try: () => apiJson(opts, method, routePath, body, fetchImpl),
		catch: toHttpBridgeError
	});
	if (collectCapabilities.refreshLocalModels) {
		const refresh = collectCapabilities.refreshLocalModels;
		yield* tryPromise({
			try: () => refresh(),
			catch: (err) => formatHttpRelayError(err)
		}).pipe(asVoid, catch_((reason) => logDebug(`[desktop-bridge] refreshLocalModels ignored (http): ${reason}`)));
	}
	const reg = yield* apiJsonEffect("POST", "/api/desktop/hosts/register", {
		hostId,
		label: opts.label,
		hostname: os.hostname(),
		platform: process.platform,
		arch: process.arch,
		generation,
		workspaceRoots: grantWorkspaceRoots,
		capabilities: collectCapabilities(0)
	});
	const regBody = asObj(reg.body);
	if (!reg.ok || !isObj(regBody["host"])) return yield* fail$4(new DesktopBridgeError({ message: `registration failed (${reg.status}): ${JSON.stringify(reg.body)}` }));
	const grantRes = yield* apiJsonEffect("POST", `/api/desktop/hosts/${encodeURIComponent(hostId)}/grants`, {
		rights: opts.allowChatHistory ? ["consult_read", "terminal"] : ["terminal"],
		workspaceRoots: grantWorkspaceRoots,
		ttlSeconds: opts.ttlSeconds
	});
	const rawGrant = asObj(grantRes.body)["grant"];
	if (!grantRes.ok || !isObj(rawGrant)) return yield* fail$4(new DesktopBridgeError({ message: `grant issuance failed (${grantRes.status}): ${JSON.stringify(grantRes.body)}` }));
	const activeGrantId = typeof rawGrant["id"] === "string" ? rawGrant["id"] : String(rawGrant["id"] ?? "");
	const activeGrantEpoch = typeof rawGrant["epoch"] === "number" ? rawGrant["epoch"] : 0;
	let currentEpoch = activeGrantEpoch;
	let stopping = false;
	let lastHttpDiscoveredFingerprint = "";
	let lastHttpDiscoveredAtMs = 0;
	const syncDiscoveredLocalAccountsHttpEffect = () => gen(function* () {
		const payloadAccounts = probeLocalProviderClis({
			hostId,
			hostLabel: opts.label
		}).accounts.map((a) => ({
			providerAccountId: a.providerAccountId,
			provider: a.provider,
			label: a.label,
			identitySummary: a.identitySummary,
			availableModels: a.availableModels,
			status: a.status,
			...a.statusDetail ? { statusDetail: a.statusDetail } : {}
		}));
		lastHttpDiscoveredAtMs = yield* currentTimeMillis;
		const fingerprint = JSON.stringify(payloadAccounts);
		if (fingerprint === lastHttpDiscoveredFingerprint) return;
		if ((yield* apiJsonEffect("POST", "/api/provider-accounts/local-discovered", {
			desktopHostId: hostId,
			hostLabel: opts.label,
			accounts: payloadAccounts
		})).ok) lastHttpDiscoveredFingerprint = fingerprint;
	}).pipe(catch_((err) => logDebug(`[desktop-bridge] local-discovered sync skipped (http, non-fatal): ${formatHttpRelayError(err)}`)));
	yield* syncDiscoveredLocalAccountsHttpEffect();
	writeStateFileIfConfigured(opts, {
		transport: "http",
		hostId,
		grantId: activeGrantId,
		epoch: currentEpoch,
		origin: opts.origin,
		workspaceRoots: realRoots,
		startedAtMs: yield* currentTimeMillis
	});
	yield* logInfo(`[desktop-bridge] connected (http) origin=${opts.origin} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`);
	yield* logInfo(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`);
	if (opts.allowChatHistory) yield* logInfo(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`);
	const shutdownEffect = (sig) => gen(function* () {
		if (stopping) return;
		stopping = true;
		yield* logInfo(`[desktop-bridge] ${sig} received — revoking NIP-HOST grant and bumping epoch…`);
		yield* apiJsonEffect("POST", `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`, { reason: `desktop-bridge shutdown (${sig})` }).pipe(asVoid, catch_((err) => logDebug(`[desktop-bridge] best-effort HTTP revoke failed on exit: ${formatHttpRelayError(err)}`)));
		process.exit(0);
	});
	yield* acquireRelease(sync(() => {
		const onSigInt = () => {
			runFork(shutdownEffect("SIGINT"));
		};
		const onSigTerm = () => {
			runFork(shutdownEffect("SIGTERM"));
		};
		process.on("SIGINT", onSigInt);
		process.on("SIGTERM", onSigTerm);
		return {
			onSigInt,
			onSigTerm
		};
	}), ({ onSigInt, onSigTerm }) => sync(() => {
		process.removeListener("SIGINT", onSigInt);
		process.removeListener("SIGTERM", onSigTerm);
	}));
	const postResultEffect = (reqId, body) => apiJsonEffect("POST", `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`, body);
	let backoffMs = 1e3;
	const discoveryResyncIntervalMs = Math.max(5e3, Number(opts.heartbeatMs) || 3e4);
	while (!stopping) {
		const nowMs = yield* currentTimeMillis;
		if (!opts.once && nowMs - lastHttpDiscoveredAtMs >= discoveryResyncIntervalMs) yield* syncDiscoveredLocalAccountsHttpEffect();
		if ((yield* gen(function* () {
			const poll = yield* apiJsonEffect("GET", `/api/desktop/hosts/${encodeURIComponent(hostId)}/poll?waitMs=${opts.pollWaitMs}`);
			if (!poll.ok) {
				yield* logError(`[desktop-bridge] poll failed (${poll.status}): ${JSON.stringify(poll.body)}`);
				if (opts.once) return "stop";
				yield* sleep(millis(backoffMs));
				backoffMs = Math.min(15e3, backoffMs * 2);
				return "continue";
			}
			backoffMs = 1e3;
			const pollBody = asObj(poll.body);
			const polledEpoch = pollBody["epoch"];
			if (typeof polledEpoch === "number" && polledEpoch > currentEpoch) {
				yield* logInfo(`[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${polledEpoch}); local grant ${activeGrantId} revoked.`);
				currentEpoch = polledEpoch;
			}
			const req = pollBody["request"];
			if (!isObj(req)) return opts.once ? "stop" : "continue";
			const reqId = typeof req["requestId"] === "string" ? req["requestId"] : String(req["requestId"] ?? "");
			const reqCommand = typeof req["command"] === "string" ? req["command"] : "";
			if (req["grantId"] !== activeGrantId || req["epoch"] !== activeGrantEpoch || currentEpoch !== activeGrantEpoch) {
				yield* postResultEffect(reqId, {
					status: "refused",
					refusalCode: currentEpoch !== activeGrantEpoch ? "revoked" : "stale_epoch",
					error: "Desktop host refused request: grant or epoch mismatch."
				});
				return opts.once ? "stop" : "continue";
			}
			const chatsOutcome = executeDesktopChatsCommand(reqCommand, {
				allowChatHistory: Boolean(opts.allowChatHistory),
				chatHistoryOpts
			});
			if (chatsOutcome !== null) {
				if (chatsOutcome.refused) {
					yield* logWarning(`[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} req=${reqId}`);
					const refRes = yield* postResultEffect(reqId, {
						status: "refused",
						refusalCode: chatsOutcome.refusalCode,
						error: chatsOutcome.error
					});
					if (!refRes.ok && refRes.status === 400) yield* postResultEffect(reqId, {
						status: "refused",
						refusalCode: "forbidden",
						error: chatsOutcome.error
					});
				} else {
					yield* logInfo(`[desktop-bridge] CHATS (http) req=${reqId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`);
					yield* postResultEffect(reqId, {
						status: chatsOutcome.status,
						exitCode: chatsOutcome.exitCode,
						signal: chatsOutcome.signal,
						stdout: chatsOutcome.stdout,
						stderr: chatsOutcome.stderr,
						truncated: chatsOutcome.truncated,
						durationMs: chatsOutcome.durationMs
					});
				}
				return opts.once ? "stop" : "continue";
			}
			const worktreeOutcome = yield* tryPromise({
				try: () => executeDesktopWorktreeCommand(reqCommand, {
					realRoots,
					...worktreeOpts !== void 0 ? { worktreeOpts } : {},
					onAdmitWorktree: (wtRealPath) => {
						admittedWorktreeRoots.add(wtRealPath);
					},
					onRevokeWorktree: (wtRealPath) => {
						admittedWorktreeRoots.delete(wtRealPath);
					}
				}),
				catch: toHttpBridgeError
			});
			if (worktreeOutcome !== null) {
				yield* logInfo(`[desktop-bridge] WORKTREE (http) req=${reqId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`);
				yield* postResultEffect(reqId, {
					status: worktreeOutcome.status,
					exitCode: worktreeOutcome.exitCode,
					signal: worktreeOutcome.signal,
					stdout: worktreeOutcome.stdout,
					stderr: worktreeOutcome.stderr,
					truncated: worktreeOutcome.truncated,
					durationMs: worktreeOutcome.durationMs
				});
				return opts.once ? "stop" : "continue";
			}
			const workspaceOutcome = yield* tryPromise({
				try: () => executeDesktopWorkspaceCommand(reqCommand, {
					realRoots: [...realRoots],
					admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
					...worktreeOpts !== void 0 ? { worktreeOpts } : {}
				}),
				catch: toHttpBridgeError
			});
			if (workspaceOutcome !== null) {
				yield* logInfo(`[desktop-bridge] WORKSPACE (http) req=${reqId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`);
				yield* postResultEffect(reqId, {
					status: workspaceOutcome.status,
					exitCode: workspaceOutcome.exitCode,
					signal: workspaceOutcome.signal,
					stdout: workspaceOutcome.stdout,
					stderr: workspaceOutcome.stderr,
					truncated: workspaceOutcome.truncated,
					durationMs: workspaceOutcome.durationMs
				});
				return opts.once ? "stop" : "continue";
			}
			const handoffOutcome = yield* tryPromise({
				try: () => executeDesktopHandoffCommand(reqCommand, {
					realRoots,
					admittedWorktreeRoots,
					...worktreeOpts !== void 0 ? { worktreeOpts } : {},
					onAdmitWorktree: (wtRealPath) => {
						admittedWorktreeRoots.add(wtRealPath);
					}
				}),
				catch: toHttpBridgeError
			});
			if (handoffOutcome !== null) {
				yield* logInfo(`[desktop-bridge] HANDOFF (http) req=${reqId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`);
				yield* postResultEffect(reqId, {
					status: handoffOutcome.status,
					exitCode: handoffOutcome.exitCode,
					signal: handoffOutcome.signal,
					stdout: handoffOutcome.stdout,
					stderr: handoffOutcome.stderr,
					truncated: handoffOutcome.truncated,
					durationMs: handoffOutcome.durationMs
				});
				return opts.once ? "stop" : "continue";
			}
			const previewOutcome = yield* tryPromise({
				try: () => executeDesktopPreviewCommand(reqCommand, { fetchImpl }),
				catch: toHttpBridgeError
			});
			if (previewOutcome !== null) {
				yield* logInfo(`[desktop-bridge] PREVIEW (http) req=${reqId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`);
				yield* postResultEffect(reqId, {
					status: previewOutcome.status,
					exitCode: previewOutcome.exitCode,
					signal: previewOutcome.signal,
					stdout: previewOutcome.stdout,
					stderr: previewOutcome.stderr,
					truncated: previewOutcome.truncated,
					durationMs: previewOutcome.durationMs
				});
				return opts.once ? "stop" : "continue";
			}
			const acpRuntimeOutcome = yield* tryPromise({
				try: () => executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl }),
				catch: toHttpBridgeError
			});
			if (acpRuntimeOutcome !== null) {
				yield* logInfo(`[desktop-bridge] ACP_RUNTIME (http) req=${reqId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`);
				yield* postResultEffect(reqId, {
					status: acpRuntimeOutcome.status,
					exitCode: acpRuntimeOutcome.exitCode,
					signal: acpRuntimeOutcome.signal,
					stdout: acpRuntimeOutcome.stdout,
					stderr: acpRuntimeOutcome.stderr,
					truncated: acpRuntimeOutcome.truncated,
					durationMs: acpRuntimeOutcome.durationMs
				});
				return opts.once ? "stop" : "continue";
			}
			const providerTurnOutcome = yield* tryPromise({
				try: () => executeDesktopProviderTurnCommand(reqCommand, {
					realRoots,
					admittedWorktreeRoots,
					...worktreeOpts !== void 0 ? { worktreeOpts } : {},
					onAdmitWorktree: (wtRealPath) => {
						admittedWorktreeRoots.add(wtRealPath);
					},
					onRevokeWorktree: (wtRealPath) => {
						admittedWorktreeRoots.delete(wtRealPath);
					},
					bridgeOpts: opts,
					fetchImpl
				}),
				catch: toHttpBridgeError
			});
			if (providerTurnOutcome !== null) {
				if (providerTurnOutcome.refused) yield* postResultEffect(reqId, {
					status: "refused",
					refusalCode: providerTurnOutcome.refusalCode || "forbidden",
					error: providerTurnOutcome.error || "Refused local provider turn."
				});
				else {
					yield* logInfo(`[desktop-bridge] PROVIDER_TURN (http) req=${reqId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`);
					yield* postResultEffect(reqId, {
						status: providerTurnOutcome.status,
						exitCode: providerTurnOutcome.exitCode,
						signal: providerTurnOutcome.signal,
						stdout: providerTurnOutcome.stdout,
						stderr: providerTurnOutcome.stderr,
						truncated: providerTurnOutcome.truncated,
						durationMs: providerTurnOutcome.durationMs
					});
				}
				return opts.once ? "stop" : "continue";
			}
			const effectiveRoots = admittedWorktreeRoots.size > 0 ? [...realRoots, ...admittedWorktreeRoots] : realRoots;
			const rawReqCwd = req["cwd"];
			const pathCheck = typeof rawReqCwd === "string" ? isRealPathAllowed(rawReqCwd, effectiveRoots) : {
				ok: false,
				realTarget: ""
			};
			if (!pathCheck.ok) {
				yield* logWarning(`[desktop-bridge] REFUSED outside_workspace req=${reqId} cwd=${String(rawReqCwd ?? "")}`);
				yield* postResultEffect(reqId, {
					status: "refused",
					refusalCode: "outside_workspace",
					error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${String(rawReqCwd ?? "")}`
				});
				return opts.once ? "stop" : "continue";
			}
			const reqTimeoutMs = typeof req["timeoutMs"] === "number" && req["timeoutMs"] > 0 ? req["timeoutMs"] : 6e4;
			yield* logInfo(`[desktop-bridge] EXEC req=${reqId} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`);
			const result = runCommandImpl === runBoundedCommand ? yield* runBoundedCommandEffect(reqCommand, pathCheck.realTarget, reqTimeoutMs, 262144) : yield* tryPromise({
				try: () => runCommandImpl(reqCommand, pathCheck.realTarget, reqTimeoutMs, 262144),
				catch: toHttpBridgeError
			});
			yield* logInfo(`[desktop-bridge] DONE req=${reqId} status=${result.status} exit=${String(result.exitCode)} duration=${result.durationMs}ms`);
			const httpResult = result.status === "timeout" ? {
				...result,
				status: "failed"
			} : result;
			yield* postResultEffect(reqId, httpResult);
			return opts.once ? "stop" : "continue";
		}).pipe(catch_((err) => gen(function* () {
			if (stopping) return "stop";
			yield* logError(`[desktop-bridge] poll loop error: ${formatHttpRelayError(err)}`);
			if (opts.once) return "stop";
			yield* sleep(millis(backoffMs));
			backoffMs = Math.min(15e3, backoffMs * 2);
			return "continue";
		})))) === "stop") break;
	}
	return {
		transport: "http",
		hostId,
		grantId: activeGrantId,
		epoch: currentEpoch
	};
}));
var runHttpLongPollRelay = (options) => desktopBridgeRuntime.runPromise(runHttpLongPollRelayEffect(options));
var startDesktopHostBridgeEffect = (opts, deps = {}) => gen(function* () {
	const fetchImpl = deps.fetchImpl || fetch;
	const runCommandImpl = deps.runCommandImpl || runBoundedCommand;
	const hostId = resolveHostId(opts.hostId);
	const realRoots = resolveRealWorkspaces(opts.workspaces);
	const generation = Math.floor((yield* currentTimeMillis) / 1e3);
	if (!opts.httpOnly) {
		const syncAuth = yield* tryPromise({
			try: () => acquireSyncToken(opts, fetchImpl),
			catch: toHttpBridgeError
		});
		if (syncAuth.ok && typeof syncAuth.token === "string" && typeof syncAuth.syncUrl === "string") {
			const nowMs = yield* currentTimeMillis;
			const effuseOutcome = yield* runEffuseRelayEffect({
				opts,
				syncAuth: {
					token: syncAuth.token,
					expiresAtMs: typeof syncAuth.expiresAtMs === "number" ? syncAuth.expiresAtMs : nowMs + 54e4,
					syncUrl: syncAuth.syncUrl,
					convexUrl: syncAuth.syncUrl,
					...typeof syncAuth.accountId === "string" ? { accountId: syncAuth.accountId } : {},
					...typeof syncAuth.sid === "string" ? { sid: syncAuth.sid } : {}
				},
				hostId,
				realRoots,
				generation,
				fetchImpl,
				webSocketFactory: deps.webSocketFactory,
				createClientImpl: deps.createClientImpl || null,
				makeFunctionRefImpl: deps.makeFunctionRefImpl || null,
				runCommandImpl,
				chatHistoryOpts: deps.chatHistoryOpts,
				worktreeOpts: deps.worktreeOpts
			});
			if (effuseOutcome.started) return {
				transport: "effuse",
				...effuseOutcome
			};
			yield* logInfo(`[desktop-bridge] Effuse reactive relay unavailable (${effuseOutcome.reason}); falling back to HTTP long-poll.`);
		} else if (!syncAuth.ok && syncAuth.reason !== "http_only_requested") yield* logInfo(`[desktop-bridge] sync-token did not return Effuse sync endpoint (${syncAuth.reason}); falling back to HTTP long-poll.`);
	}
	return yield* runHttpLongPollRelayEffect({
		opts,
		hostId,
		realRoots,
		generation,
		fetchImpl,
		runCommandImpl,
		chatHistoryOpts: deps.chatHistoryOpts,
		worktreeOpts: deps.worktreeOpts
	});
});
var startDesktopHostBridge = (opts, deps = {}) => desktopBridgeRuntime.runPromise(startDesktopHostBridgeEffect(opts, deps));
// src/standalone/desktop-host-bridge.ts
if (Boolean(process.argv[1]) && nodePath.resolve(process.argv[1]) === nodePath.resolve(new URL(import.meta.url).pathname)) {
	const opts = parseArgs(process.argv.slice(2));
	desktopBridgeRuntime.runPromise(startDesktopHostBridgeEffect(opts).pipe(catchCause((cause) => logError(`[desktop-bridge] fatal: ${String(cause)}`).pipe(andThen(sync(() => process.exit(1)))))));
}
export { DESKTOP_ACP_RUNTIME_CAPABILITY, DESKTOP_ACP_RUNTIME_COMMAND_PREFIX, DESKTOP_CHATS_CAPABILITY, DESKTOP_CHATS_COMMAND_PREFIX, DESKTOP_CHATS_DISABLED_ERROR, DESKTOP_CHATS_REFUSAL_CODE, DESKTOP_CONSULT_READ_CAPABILITY, DESKTOP_CONSULT_READ_COMMAND_PREFIX, DESKTOP_HANDOFF_CAPABILITY, DESKTOP_HANDOFF_COMMAND_PREFIX, DESKTOP_PREVIEW_CAPABILITY, DESKTOP_PREVIEW_COMMAND_PREFIX, DESKTOP_PROVIDER_TURN_CAPABILITY as DESKTOP_PROVIDER_CAPABILITY, DESKTOP_PROVIDER_TURN_CAPABILITY, DESKTOP_PROVIDER_TURN_COMMAND_PREFIX, DESKTOP_SENSITIVE_ENV_KEYS, DESKTOP_SENSITIVE_ENV_PATTERN, DESKTOP_WORKSPACE_CAPABILITY, DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY, DESKTOP_WORKSPACE_COMMAND_PREFIX, DESKTOP_WORKSPACE_GIT_CAPABILITY, DESKTOP_WORKSPACE_WRITE_CAPABILITY, DESKTOP_WORKTREE_CAPABILITY, DESKTOP_WORKTREE_COMMAND_PREFIX, LOCAL_LLM_CAPABILITY_PREFIX, MAX_CONVEX_CAPTURE_BYTES, MAX_OUTPUT_BYTES, MAX_SYNC_CAPTURE_BYTES, acquireSyncToken, apiJson, buildSanitizedDesktopChildEnv, createDefaultEffuseRelayClient, createDesktopLoopbackProviderServer, createHostTelemetryCollector, detectDesktopAcpPlatformTarget, discoverDesktopListeningPorts, discoverLocalRepos, executeDesktopAcpRuntimeCommand, executeDesktopChatsCommand, executeDesktopHandoffCommand, executeDesktopPreviewCommand, executeDesktopProviderTurnCommand, executeDesktopWorkspaceCommand, executeDesktopWorktreeCommand, handleDesktopChatsRequest, handleDesktopHandoffRequest, handleDesktopPreviewRequest, handleDesktopWorkspaceRequest, handleDesktopWorktreeRequest, installDesktopAcpDistribution, isRealPathAllowed, isSymlinkOrDangling, materializeWorktreeProjectContext, parseArgs, prepareCompleteExecPayload, probeLocalAcpRuntimes, probeLocalOpenWeightModels, probeLocalProviderClis, redactDesktopSecrets, resolveManagedWorktreeRoot, runBoundedCommand, runConvexRelay, runEffuseRelay, runHttpLongPollRelay, scrubChatSecrets, startDesktopHostBridge, uploadDesktopBlob, uploadDesktopBlobToConvex, validateDesktopPreviewTarget, verifyDesktopArchiveSha256 };
