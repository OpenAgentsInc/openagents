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
	if (from && typeof from === "object" || typeof from === "function") {
		for (let key of __getOwnPropNames(from)) if (!__hasOwnProp.call(to, key) && key !== except) {
			desc = __getOwnPropDesc(from, key);
			__defProp(to, key, {
				get: desc && desc.get && !desc.configurable ? desc.get : () => from[key],
				enumerable: !desc || desc.enumerable
			});
		}
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));
let node_fs = require("node:fs");
let node_os = require("node:os");
let node_path = require("node:path");
let node_fs_promises = require("node:fs/promises");
node_fs = __toESM(node_fs, 1);
node_os = __toESM(node_os, 1);
node_path = __toESM(node_path, 1);
node_fs_promises = __toESM(node_fs_promises, 1);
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
var isDone = (u) => hasProperty$1(u, DoneTypeId);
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
var TypeId$16 = "~effect/Option";
var CommonProto$1 = {
	[TypeId$16]: { _A: (_) => _ },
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
var isOption = (input) => hasProperty(input, TypeId$16);
var isNone$1 = (fa) => fa._tag === "None";
var isSome$1 = (fa) => fa._tag === "Some";
var none$1 = Object.create(NoneProto);
var SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
var some$1 = (value) => new SomeImpl(value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/result.js
var TypeId$15 = "~effect/Result";
var CommonProto = {
	[TypeId$15]: {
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
var isResult = (input) => hasProperty(input, TypeId$15);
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
function make$11(compare) {
	return (self, that) => self === that ? 0 : compare(self, that);
}
var String$5 = make$11((self, that) => self < that ? -1 : 1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Option.js
var none = () => none$1;
var some = some$1;
var TypeId$14 = "~effect/Context";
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
var notFound = Symbol();
var lookup = (self, key) => {
	const impl = self;
	if (impl.overlay !== void 0) return overlayLookup(impl, key);
	const value = impl.base.get(key);
	return value === void 0 && !impl.base.has(key) ? notFound : value;
};
var overlayLookup = (self, key) => {
	for (let overlay = self.overlay; overlay; overlay = overlay.parent) if (overlay.key === key) return overlay.value;
	const value = self.base.get(key);
	if (value === void 0 && !self.base.has(key)) return notFound;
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
	[TypeId$14]: { _Services: identity },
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
var isContext = (u) => hasProperty$1(u, TypeId$14);
var empty$2 = () => emptyContext;
var emptyContext = makeUnsafe$2(new Map());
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
	return value === notFound ? void 0 : value;
};
var defaultValueCacheKey = "~effect/Context/defaultValue";
var getDefaultValue = (ref) => {
	if (defaultValueCacheKey in ref) return ref[defaultValueCacheKey];
	return ref[defaultValueCacheKey] = ref.defaultValue();
};
var getReferenceUnsafe = (self, ref) => {
	const value = lookup(self, ref.key);
	return value === notFound ? getDefaultValue(ref) : value;
};
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/array.js
var isArrayNonEmpty$1 = (self) => self.length > 0;
globalThis.Array.isArray;
var isArrayNonEmpty = isArrayNonEmpty$1;
var isReadonlyArrayNonEmpty = isArrayNonEmpty$1;
var empty$1 = () => [];
var map$2 = dual(2, (self, f) => self.map(f));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Duration.js
var TypeId$13 = "~effect/Duration";
var bigint0$1 = BigInt(0);
var bigint1$1 = BigInt(1);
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
var fromNanosNumber = (nanos) => make$9(Number.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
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
	const absolute = numerator < bigint0$1 ? -numerator : numerator;
	const rounded = absolute / denominator + (absolute % denominator * bigint2 >= denominator ? bigint1$1 : bigint0$1);
	return numerator < bigint0$1 ? -rounded : rounded;
};
var fromMillisString = (input, scale) => {
	const millis = Number(input) * scale;
	if (!Number.isFinite(millis)) return make$9(millis);
	const nanos = parseNanos(input, BigInt(scale) * bigint1e6);
	return make$9(Number.isInteger(millis) && BigInt(millis) * bigint1e6 === nanos ? millis : nanos);
};
var DURATION_REGEXP = /^(-?\d+(?:\.\d+)?)\s+(nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?)$/;
var fromInputUnsafe = (input) => {
	switch (typeof input) {
		case "number": return millis(input);
		case "bigint": return nanos(input);
		case "string": {
			if (input === "Infinity") return infinity;
			if (input === "-Infinity") return negativeInfinity;
			const match = DURATION_REGEXP.exec(input);
			if (!match) break;
			const [_, valueStr, unit] = match;
			if (unit === "nano" || unit === "nanos") return nanos(parseNanos(valueStr, bigint1$1));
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
			if (TypeId$13 in input) return input;
			if (Array.isArray(input)) {
				if (input.length !== 2 || !input.every(isNumber)) return invalid$1(input);
				if (Number.isNaN(input[0]) || Number.isNaN(input[1])) return zero$1;
				if (input[0] === -1e400 || input[1] === -1e400) return negativeInfinity;
				if (input[0] === 1e400 || input[1] === 1e400) return infinity;
				const nanos = input[0] * 1e9 + input[1];
				return Number.isFinite(nanos) && Number.isInteger(input[0]) && Number.isInteger(input[1]) ? make$9(BigInt(input[0]) * bigint1e9 + BigInt(input[1])) : fromNanosNumber(nanos);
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
				if (!Number.isFinite(millis)) return make$9(millis);
				const exact = sumObjectNanos(obj);
				return exact === void 0 || BigInt(millis) * bigint1e6 === exact ? make$9(millis) : make$9(exact);
			}
			const nanos = millis * 1e6 + (obj.microseconds ?? 0) * 1e3 + (obj.nanoseconds ?? 0);
			const exact = Number.isFinite(nanos) ? sumObjectNanos(obj) : void 0;
			return exact === void 0 ? fromNanosNumber(nanos) : make$9(exact);
		}
	}
	return invalid$1(input);
};
var isIntegerOrUnset = (n) => !n || Number.isInteger(n);
var sumObjectNanos = (obj) => {
	if (!isIntegerOrUnset(obj.weeks) || !isIntegerOrUnset(obj.days) || !isIntegerOrUnset(obj.hours) || !isIntegerOrUnset(obj.minutes) || !isIntegerOrUnset(obj.seconds) || !isIntegerOrUnset(obj.milliseconds) || !isIntegerOrUnset(obj.microseconds) || !isIntegerOrUnset(obj.nanoseconds)) return void 0;
	let nanos = bigint0$1;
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
var invalid$1 = (input) => {
	throw new Error(`Invalid Input: ${input}`);
};
var zeroDurationValue = {
	_tag: "Millis",
	millis: 0
};
var infinityDurationValue = { _tag: "Infinity" };
var negativeInfinityDurationValue = { _tag: "NegativeInfinity" };
var DurationProto = {
	[TypeId$13]: TypeId$13,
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
var make$9 = (input) => {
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
	} else if (input === bigint0$1) duration.value = zeroDurationValue;
	else duration.value = {
		_tag: "Nanos",
		nanos: input
	};
	return duration;
};
var isDuration = (u) => hasProperty(u, TypeId$13);
var zero$1 = make$9(0);
var infinity = make$9(1e400);
var negativeInfinity = make$9(-1e400);
var nanos = (nanos) => make$9(nanos);
var millis = (millis) => make$9(millis);
var toNanosUnsafe = (input) => {
	const self = fromInputUnsafe(input);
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
			resume(succeed$3(exits));
		}
		loop();
		return sync(() => cancel?.());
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
var succeed$3 = exitSucceed;
var failCause$1 = exitFailCause;
var fail$3 = exitFail;
var sync = makePrimitive({
	op: "Sync",
	[evaluate](fiber) {
		const value = (0, this[args])();
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
	}
});
var suspend$1 = makePrimitive({
	op: "Suspend",
	[evaluate](_fiber) {
		return (0, this[args])();
	}
});
var failCauseSync$1 = (evaluate) => suspend$1(() => failCause$1(evaluate()));
var die$2 = (defect) => exitDie(defect);
var void_$1 = succeed$3(void 0);
var try_$1 = (options) => {
	const evaluate = typeof options === "function" ? options : options.try;
	const catcher = typeof options === "function" ? (cause) => new UnknownError(cause, "An error occurred in Effect.try") : options.catch;
	return suspend$1(() => {
		try {
			return succeed$3(evaluate());
		} catch (err) {
			return fail$3(catcher(err));
		}
	});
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
		return hasInterrupts(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$1(cause)) : failCause$1(cause);
	}
});
var callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
var fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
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
			if (state.done) return succeed$3(state.value);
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
	return (0, this.payload)(value);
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
var combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : catchCauseUnary(finalizer, (cause) => failCause$1(causeElectDefects(causeCombine(exit_.cause, cause))));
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
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$1(fiber._interruptedCause);
	}
})(true);
Array.prototype[Symbol.iterator];
var resolveConcurrency = (concurrency) => concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency ?? 1);
var iterateEager = () => (options) => {
	const onItem = options.onItem;
	const step = options.step;
	const resumeSequential = (state, items, index, end, effect) => flatMap$1(exit$1(effect), (itemExit) => step(state, items[index], itemExit, index) ?? runSequential(state, items, index + 1, end) ?? void_$1);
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
							return flatMap$1(fibers ? fiberInterruptAll(fibers) : void_$1, () => terminal?._tag === "Failure" ? terminal : void_$1);
						});
					}, fibers);
				} else {
					effect = void 0;
					const fiber = forkUnsafe(parentFiber, eff, true, true, "inherit");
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
var iterateConcurrent = () => (options) => iterateConcurrentImpl(options);
var forkUnsafe = (parent, effect, immediate = false, daemon = false, uninterruptible = false) => {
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
var succeed$2 = exitSucceed;
var failCause = exitFailCause;
var fail$2 = exitFail;
var void_ = exitVoid;
var isSuccess = exitIsSuccess;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/dateTime.js
var TypeId$12 = "~effect/DateTime";
var TimeZoneTypeId = "~effect/DateTime/TimeZone";
var Proto$4 = {
	[TypeId$12]: TypeId$12,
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
var isDateTime$1 = (u) => hasProperty(u, TypeId$12);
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
var succeed$1 = succeed$3;
var suspend = suspend$1;
var fail$1 = fail$3;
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
var TypeId$11 = "~effect/BigDecimal";
var BigDecimalProto = {
	[TypeId$11]: TypeId$11,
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
var isBigDecimal = (u) => hasProperty(u, TypeId$11);
var make$7 = (value, scale) => {
	if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`);
	const o = Object.create(BigDecimalProto);
	o.value = value;
	o.scale = scale;
	return o;
};
var makeNormalized = (value, scale) => {
	const o = make$7(value, scale);
	o.normalized = o;
	return o;
};
var bigint0 = BigInt(0);
var bigint1 = BigInt(1);
var bigint10 = BigInt(10);
var zero = makeNormalized(bigint0, 0);
var normalize = (self) => {
	if (self.normalized === void 0) {
		if (self.value === bigint0) self.normalized = zero;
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
var comparisonPowersOfTen = [bigint1];
var compareBigInt = (self, that) => self === that ? 0 : self < that ? -1 : 1;
var compareMagnitude = (self, that) => {
	const selfDigits = `${self.value < bigint0 ? -self.value : self.value}`;
	const thatDigits = `${that.value < bigint0 ? -that.value : that.value}`;
	const exponentDifference = BigInt(selfDigits.length - thatDigits.length) - BigInt(self.scale) + BigInt(that.scale);
	if (exponentDifference !== bigint0) return exponentDifference < bigint0 ? -1 : 1;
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
var sign = (n) => n.value === bigint0 ? 0 : n.value < bigint0 ? -1 : 1;
var format = (n) => {
	const normalized = normalize(n);
	if (Math.abs(normalized.scale) >= 16) return toExponential(normalized);
	const negative = normalized.value < bigint0;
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
	const point = normalized.value < bigint0 ? 2 : 1;
	const head = digits.slice(0, point);
	const tail = digits.slice(point);
	const exp = tail.length - normalized.scale;
	return `${head}${tail === "" ? "" : `.${tail}`}e${exp >= 0 ? "+" : ""}${exp}`;
};
var isZero = (n) => n.value === bigint0;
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
var succeed = succeed$2;
var missingExit = succeed(missing);
var sameExit = Object.assign(succeed(missing), { [missing]: true });
var isSameExit = (result) => result[missing] === true;
var toOption = (value) => value === missing ? none() : some(value);
var fromOptionExit = (option) => option._tag === "None" ? missingExit : succeed(option.value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaIssue.js
var TypeId$6 = "~effect/SchemaIssue/Issue";
function isIssue(u) {
	return hasProperty(u, TypeId$6) && u[TypeId$6] === TypeId$6;
}
var IssueNodeImpl = class {
	[TypeId$6] = TypeId$6;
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
var TypeId$5 = "~effect/SchemaTransformation/Transformation";
var Transformation = class extends Class$1 {
	[TypeId$5] = TypeId$5;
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
	return hasProperty(u, TypeId$5) && u[TypeId$5] === TypeId$5;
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
var TypeId$4 = "~effect/Schema";
var ASTNodeImpl = class {
	[TypeId$4] = TypeId$4;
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
			if (state.issues) return fail$1(new Composite(ast, state.issues, input, options));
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
				if (!Array.isArray(input)) return fail$1(new InvalidType(ast, input, options));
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
	if (issue === void 0) return failCause(map(exit.cause, (issue) => new Composite(ast, [new Pointer([key], issue)], s.input, s.options)));
	return addIssue(s, ast, new Pointer([key], issue));
};
var addIssue = (s, ast, issue) => {
	if (s.options.errors !== "all") return fail$2(new Composite(ast, [issue], s.input, s.options));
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
				if (exitValue._tag === "Failure") return wrapPropertyKeyIssue(s, ast, key, exitValue) ?? void_;
				const value = isSameExit(exitValue) ? inputValue : exitValue[args];
				if (k2 !== missing && value !== missing) {
					if (hasProperties && (expectedKeys.has(key) || expectedKeys.has(typeof k2 === "number" ? globalThis.String(k2) : k2))) return void_;
					assignProperty(s.out, k2, value);
				}
				return void_;
			};
			const parseIndex = (s, key, index, exitKey) => {
				if (!exitKey) {
					const eff = index.parserKey(key, s.options);
					if (!effectIsExit(eff)) return flatMap(exit(eff), (exit) => parseIndex(s, key, index, exit));
					exitKey = eff;
				}
				if (exitKey._tag === "Failure") return wrapPropertyKeyIssue(s, ast, key, exitKey) ?? void_;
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
				if (!(typeof input === "object" && input !== null && !Array.isArray(input))) return yield* fail$1(new InvalidType(ast, input, options));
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
				if (state.issues) return yield* fail$1(new Composite(ast, state.issues, input, options));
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
			if (!(typeof input === "object" && input !== null && !Array.isArray(input))) return fail$1(new InvalidType(ast, input, options));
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
			if (candidates.length === 0) return fail$1(new AnyOf(ast, [], input, options));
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
	if (!issue) return failCause(cause);
	return fail$2(new AnyOf(ast, [issue], input, options));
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
		return fail$1(new AnyOf(ast, state.issues ?? [], input, options));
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
		return fail$1(new AnyOf(state.ast, state.issues ?? [], state.input, state.options));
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
				return fail$2(new OneOf(s.ast, s.successes, s.input, s.options));
			}
			s.out = exit;
			if (s.successes) s.successes.push(s.ast.types[i]);
			else return void_;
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
function applyToLastLink(f) {
	return (ast) => ast.encoding ? replaceEncoding(ast, updateLastLink(ast.encoding, f)) : ast;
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
var optionalKey = setContextFlag("isOptional");
var optional$1 = memoize((ast) => optionalKey(new Union$1([ast, undefined_])));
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
	const succeed$6 = value === 0 ? sameExit : succeed(value);
	return (input, options) => {
		if (input === missing) return missingExit;
		if (input === value) return succeed$6;
		return fail$1(new InvalidType(ast, input, options));
	};
}
var refinements = new WeakMap();
function fromRefinement(ast, refinement) {
	const parser = (input, options) => {
		if (input === missing) return missingExit;
		if (refinement(input)) return sameExit;
		return fail$1(new InvalidType(ast, input, options));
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
							if (issues) result = fail$1(new Composite(ast, issues, input, options));
						}
					}
				} else result = flatMap(result, (value) => {
					if (input !== missing && value !== missing) {
						const issues = collectIssues(encodingChecks, input, void 0, ast, options);
						if (issues) return fail$1(new Composite(ast, issues, input, options));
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
						if (issues) result = fail$1(new Composite(ast, issues, value, options));
					}
				} else result = flatMap(result, (value) => {
					if (value !== missing) {
						const issues = collectIssues(checks, value, void 0, ast, options);
						if (issues) return fail$1(new Composite(ast, issues, value, options));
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
function resolve(ast) {
	const cached = cache.get(ast);
	if (cached !== void 0) return cached;
	const entry = compiler === void 0 ? new InterpretedEntry(ast) : new CompilerEntry(ast, compiler(ast, resolve), resolve);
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
function make$2(schema) {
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
	if (value === missing) return fail$1(new InvalidValue());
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
var TypeId$3 = "~effect/Schema/Schema";
var RebuildOptions = Symbol();
var SchemaProto = {
	[TypeId$3]: TypeId$3,
	get make() {
		const value = make$2(this);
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
		return make$1(ast, this[RebuildOptions]);
	}
};
function make$1(ast, options) {
	function Schema() {}
	const self = Object.setPrototypeOf(Schema, SchemaProto);
	if (options && (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__"))) Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }));
	else Object.assign(self, options);
	self[RebuildOptions] = options;
	self.ast = ast;
	return self;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Struct.js
var lambda = (f) => f;
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
({ ...BaseProto });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Schema.js
var TypeId = TypeId$3;
var decodeUnknownOption = decodeUnknownOption$1;
var make = make$1;
function isSchema(u) {
	return hasProperty(u, TypeId) && u[TypeId] === TypeId;
}
var optional = lambda((self) => {
	const schema = UndefinedOr(self);
	return make(optional$1(self.ast), { schema });
});
function Literal(literal) {
	const out = make(new Literal$1(literal), {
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
var Unknown = make(unknown);
var Null = make(null_);
var Undefined = make(undefined_);
var String$1 = make(string);
var Number$1 = make(number);
var Boolean$1 = make(boolean);
function makeStruct(ast, fields) {
	return make(ast, {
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
	return make(record(key.ast, value.ast), {
		key,
		value
	});
}
var ArraySchema = lambda((schema) => make(new Arrays(false, [], [schema.ast]), { value: schema }));
function makeUnion(ast, members) {
	return make(ast, {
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
	return make(union(members, void 0, void 0), {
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
		return make(decodeTo$1(from.ast, to.ast, transformation ? makeTransformation(transformation) : passthrough()), {
			from,
			to
		});
	};
}
function withConstructorDefault(defaultValue) {
	return (schema) => make(withConstructorDefault$1(schema.ast, defaultValue), { schema });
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
globalThis.RegExp;
globalThis.URL;
var JsonString = String$1.annotate({ expected: "a string that will be decoded as JSON" });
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
		static [TypeId] = TypeId;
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
		return memo = decodeTo(make(new Declaration([from.ast], () => (input, ast, options) => {
			return isClassValue(input) ? succeed$1(input) : fail$1(new InvalidType(ast, input, options));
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
Literals([
	"view",
	"read",
	"use",
	"write",
	"create",
	"manage",
	"grant"
]);
Literals([
	"no_side_effects",
	"idempotency_key",
	"non_idempotent"
]);
var ActionOutcomeStateSchema = Literals(["not_started", "unknown"]);
Literals(["view", "read"]);
var ActionScopeKindSchema = Literals([
	"account",
	"team",
	"project"
]);
var canonicalJsonStringify = (value) => {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJsonStringify).join(",")}]`;
	const rec = value;
	return `{${Object.keys(rec).filter((k) => rec[k] !== void 0).sort().map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(rec[k])}`).join(",")}}`;
};
var ActionQueryOptionsSchema = Struct({
	limit: optional(Number$1),
	cursor: optional(String$1),
	sort: optional(String$1),
	filter: optional(Record(String$1, Unknown))
});
var ActionInvokeOptionsSchema = Struct({
	version: optional(Number$1),
	idempotency_key: optional(String$1),
	query: optional(ActionQueryOptionsSchema)
});
Struct({
	action: String$1,
	input: optional(Record(String$1, Unknown)),
	options: optional(ActionInvokeOptionsSchema),
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1)
});
Struct({
	request_id: String$1,
	error: Struct({
		code: String$1,
		message: String$1,
		details: Struct({
			outcome: ActionOutcomeStateSchema,
			reason: optional(String$1),
			policy_ids: optional(ArraySchema(String$1)),
			reference: optional(String$1),
			current_revision: optional(Number$1),
			available_versions: optional(ArraySchema(Number$1))
		})
	})
});
Struct({
	request_id: String$1,
	action: String$1,
	options: Struct({
		version: Number$1,
		query: optional(ActionQueryOptionsSchema),
		replayed: optional(Boolean$1)
	}),
	result: Unknown
});
var TaggedResourceRefSchema = Struct({
	resource_type: String$1,
	resource_id: String$1
});
Struct({
	tag_id: String$1,
	scope: ActionScopeKindSchema,
	scope_id: String$1,
	name: String$1,
	revision: Number$1,
	target_count: Number$1,
	created_at_ms: Number$1,
	updated_at_ms: Number$1
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1),
	tag: String$1,
	targets: ArraySchema(TaggedResourceRefSchema)
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1),
	tag_id: String$1,
	new_name: String$1,
	expected_revision: Number$1
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1),
	tag_id: String$1,
	expected_revision: Number$1
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1),
	tag: String$1,
	resource_type: optional(String$1)
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1),
	resource_type: String$1,
	resource_id: String$1
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1)
});
Struct({
	uri: optional(String$1),
	query: optional(String$1),
	limit: optional(Number$1)
});
Struct({
	scope: optional(ActionScopeKindSchema),
	scope_id: optional(String$1),
	loop_id: String$1,
	fencing_epoch: optional(Number$1),
	conversation_id: optional(String$1),
	workspace_dir: optional(String$1),
	timeout_ms: optional(Number$1)
});
// ../../packages/shared/src/sha256.ts
var UTF8_ENCODER = new TextEncoder();
var BYTE_TO_HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
var SHA256_K = new Uint32Array([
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
var bytesToHex = (bytes) => {
	let hex = "";
	for (let i = 0; i < bytes.length; i++) hex += BYTE_TO_HEX[bytes[i]];
	return hex;
};
var Sha256 = class {
	h0 = 0x6a09e667;
	h1 = 0xbb67ae85;
	h2 = 0x3c6ef372;
	h3 = 0xa54ff53a;
	h4 = 0x510e527f;
	h5 = 0x9b05688c;
	h6 = 528734635;
	h7 = 0x5be0cd19;
	block = new Uint8Array(64);
	blockView = new DataView(this.block.buffer);
	w = new Uint32Array(64);
	blockLen = 0;
	totalBytes = 0;
	finalized = false;
	compressBlock(view, byteOffset) {
		const w = this.w;
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(byteOffset + i * 4, false);
		for (let i = 16; i < 64; i++) {
			const w15 = w[i - 15];
			const w2 = w[i - 2];
			const s0 = (w15 >>> 7 | w15 << 25) ^ (w15 >>> 18 | w15 << 14) ^ w15 >>> 3;
			const s1 = (w2 >>> 17 | w2 << 15) ^ (w2 >>> 19 | w2 << 13) ^ w2 >>> 10;
			w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
		}
		let a = this.h0;
		let b = this.h1;
		let c = this.h2;
		let d = this.h3;
		let e = this.h4;
		let f = this.h5;
		let g = this.h6;
		let h = this.h7;
		for (let i = 0; i < 64; i++) {
			const S1 = (e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7);
			const ch = e & f ^ ~e & g;
			const temp1 = h + S1 + ch + SHA256_K[i] + w[i] >>> 0;
			const temp2 = ((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c) >>> 0;
			h = g;
			g = f;
			f = e;
			e = d + temp1 >>> 0;
			d = c;
			c = b;
			b = a;
			a = temp1 + temp2 >>> 0;
		}
		this.h0 = this.h0 + a >>> 0;
		this.h1 = this.h1 + b >>> 0;
		this.h2 = this.h2 + c >>> 0;
		this.h3 = this.h3 + d >>> 0;
		this.h4 = this.h4 + e >>> 0;
		this.h5 = this.h5 + f >>> 0;
		this.h6 = this.h6 + g >>> 0;
		this.h7 = this.h7 + h >>> 0;
	}
	update(chunk) {
		if (this.finalized) throw new Error("Sha256 instance already finalized.");
		const bytes = typeof chunk === "string" ? UTF8_ENCODER.encode(chunk) : chunk;
		const len = bytes.length;
		if (len === 0) return this;
		this.totalBytes += len;
		let offset = 0;
		if (this.blockLen > 0 && this.blockLen + len >= 64) {
			const needed = 64 - this.blockLen;
			this.block.set(bytes.subarray(0, needed), this.blockLen);
			this.compressBlock(this.blockView, 0);
			this.blockLen = 0;
			offset = needed;
		}
		if (offset + 64 <= len) {
			const directView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			while (offset + 64 <= len) {
				this.compressBlock(directView, offset);
				offset += 64;
			}
		}
		if (offset < len) {
			this.block.set(bytes.subarray(offset), this.blockLen);
			this.blockLen += len - offset;
		}
		return this;
	}
	digest() {
		if (this.finalized) throw new Error("Sha256 instance already finalized.");
		this.finalized = true;
		this.block[this.blockLen] = 128;
		this.blockLen += 1;
		if (this.blockLen > 56) {
			this.block.fill(0, this.blockLen, 64);
			this.compressBlock(this.blockView, 0);
			this.blockLen = 0;
		}
		this.block.fill(0, this.blockLen, 56);
		this.blockView.setUint32(56, Math.floor(this.totalBytes / 536870912) >>> 0, false);
		this.blockView.setUint32(60, this.totalBytes * 8 >>> 0, false);
		this.compressBlock(this.blockView, 0);
		const out = new Uint8Array(32);
		const outView = new DataView(out.buffer);
		outView.setUint32(0, this.h0, false);
		outView.setUint32(4, this.h1, false);
		outView.setUint32(8, this.h2, false);
		outView.setUint32(12, this.h3, false);
		outView.setUint32(16, this.h4, false);
		outView.setUint32(20, this.h5, false);
		outView.setUint32(24, this.h6, false);
		outView.setUint32(28, this.h7, false);
		return out;
	}
	digestHex() {
		return bytesToHex(this.digest());
	}
};
var sha256Hex = (data) => new Sha256().update(data).digestHex();
// ../../packages/shared/src/sdk-codegen.ts
var resolveInputSchema = (entry) => entry.inputSchema !== void 0 ? entry.inputSchema : entry.input_schema;
var resolveOutputSchema = (entry) => entry.outputSchema !== void 0 ? entry.outputSchema : entry.output_schema;
var TS_RESERVED = new Set([
	"break",
	"case",
	"catch",
	"class",
	"const",
	"continue",
	"debugger",
	"default",
	"delete",
	"do",
	"else",
	"enum",
	"export",
	"extends",
	"false",
	"finally",
	"for",
	"function",
	"if",
	"import",
	"in",
	"instanceof",
	"new",
	"null",
	"return",
	"super",
	"switch",
	"this",
	"throw",
	"true",
	"try",
	"typeof",
	"var",
	"void",
	"while",
	"with",
	"yield"
]);
var PY_RESERVED = new Set([
	"False",
	"None",
	"True",
	"and",
	"as",
	"assert",
	"async",
	"await",
	"break",
	"class",
	"continue",
	"def",
	"del",
	"elif",
	"else",
	"except",
	"finally",
	"for",
	"from",
	"global",
	"if",
	"import",
	"in",
	"is",
	"lambda",
	"nonlocal",
	"not",
	"or",
	"pass",
	"raise",
	"return",
	"try",
	"while",
	"with",
	"yield"
]);
var parseSdkTargetLanguage = (raw) => {
	const norm = raw.trim().toLowerCase();
	if (norm === "ts" || norm === "typescript") return "ts";
	if (norm === "py" || norm === "python") return "py";
	return null;
};
var selectSdkCatalogSource = (params) => {
	if (params.hasCatalogFlag && params.hasExplicitOriginFlag) return "conflict";
	if (params.hasCatalogFlag) return "file";
	if (params.hasExplicitOriginFlag || params.hasDefaultOrigin) return "origin";
	return "missing";
};
var hasDotDotPathSegment = (p) => {
	return p.split(/[\\/]/).some((seg) => seg === "..");
};
var admitSdkOutputDirectory = (outDir, confineCwd) => {
	if (outDir.length < 1 || outDir.length > 512) return false;
	for (let i = 0; i < outDir.length; i += 1) {
		const code = outDir.charCodeAt(i);
		if (code < 32 || code === 127) return false;
	}
	if (confineCwd) {
		if (outDir.startsWith("/") || outDir.startsWith("\\")) return false;
		if (hasDotDotPathSegment(outDir)) return false;
	}
	return true;
};
var evaluateSdkCheckExitCode = (params) => params.fileExists && params.digestMatches && params.bytesMatch ? 0 : 1;
var toCamelCase = (snakeOrDots) => {
	const parts = snakeOrDots.split(/[._-]+/).filter((p) => p.length > 0);
	if (parts.length === 0) return "action";
	const merged = `${parts[0].toLowerCase()}${parts.slice(1).map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join("")}`;
	const safeStart = /^[0-9]/.test(merged) ? `_${merged}` : merged;
	return TS_RESERVED.has(safeStart) ? `${safeStart}_` : safeStart;
};
var toPascalCase = (raw) => {
	const camel = toCamelCase(raw);
	const clean = camel.endsWith("_") ? camel.slice(0, -1) : camel;
	return clean.charAt(0).toUpperCase() + clean.slice(1);
};
var toSnakeCase = (dotsOrCamel) => {
	const snake = dotsOrCamel.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[.-]+/g, "_").replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
	const base = snake.length > 0 ? snake : "action";
	const safeStart = /^[0-9]/.test(base) ? `_${base}` : base;
	return PY_RESERVED.has(safeStart) ? `${safeStart}_` : safeStart;
};
var splitActionDomainAndVerb = (actionName) => {
	const stripped = actionName.startsWith("openagents.") ? actionName.slice(11) : actionName;
	const lastDot = stripped.lastIndexOf(".");
	if (lastDot <= 0) return {
		domainRaw: "core",
		verbRaw: stripped
	};
	return {
		domainRaw: stripped.slice(0, lastDot),
		verbRaw: stripped.slice(lastDot + 1)
	};
};
var isObjRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var renderTsTypeFromJsonSchema = (schema, depth = 0) => {
	if (depth > 5 || !isObjRecord(schema)) return "Record<string, unknown>";
	if (Object.prototype.hasOwnProperty.call(schema, "const")) return JSON.stringify(schema["const"]);
	if (Array.isArray(schema["enum"]) && schema["enum"].length > 0) return schema["enum"].map((v) => JSON.stringify(v)).join(" | ");
	const t = schema["type"];
	if (Array.isArray(t)) return t.map((sub) => renderTsTypeFromJsonSchema({
		...schema,
		type: sub
	}, depth + 1)).join(" | ");
	if (t === "string") return "string";
	if (t === "number" || t === "integer") return "number";
	if (t === "boolean") return "boolean";
	if (t === "null") return "null";
	if (t === "array") return `ReadonlyArray<${schema["items"] ? renderTsTypeFromJsonSchema(schema["items"], depth + 1) : "unknown"}>`;
	if (t === "object" || isObjRecord(schema["properties"]) || Array.isArray(schema["required"])) {
		const props = isObjRecord(schema["properties"]) ? schema["properties"] : {};
		const reqList = Array.isArray(schema["required"]) ? schema["required"].filter((k) => typeof k === "string") : [];
		const reqSet = new Set(reqList);
		const allKeys = Array.from(new Set([...Object.keys(props), ...reqList])).sort();
		const allowExtra = schema["additionalProperties"] !== false;
		if (allKeys.length === 0) return "Readonly<Record<string, unknown>>";
		const lines = [];
		for (const k of allKeys) {
			const propSchema = Object.prototype.hasOwnProperty.call(props, k) ? props[k] : void 0;
			const propTs = propSchema ? renderTsTypeFromJsonSchema(propSchema, depth + 1) : "unknown";
			const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
			if (reqSet.has(k)) lines.push(`readonly ${safeKey}: ${propTs}`);
			else lines.push(`readonly ${safeKey}?: ${propTs} | undefined`);
		}
		if (allowExtra) lines.push("readonly [key: string]: unknown");
		return `{ ${lines.join("; ")} }`;
	}
	return "unknown";
};
var renderPyTypeFromJsonSchema = (schema, depth = 0) => {
	if (depth > 4 || !isObjRecord(schema)) return "dict[str, Any]";
	if (Array.isArray(schema["enum"]) && schema["enum"].length > 0) {
		if (schema["enum"].every((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")) return `Literal[${schema["enum"].map((v) => typeof v === "boolean" ? v ? "True" : "False" : JSON.stringify(v)).join(", ")}]`;
	}
	const t = schema["type"];
	if (t === "string") return "str";
	if (t === "integer") return "int";
	if (t === "number") return "float | int";
	if (t === "boolean") return "bool";
	if (t === "null") return "None";
	if (t === "array") return `list[${schema["items"] ? renderPyTypeFromJsonSchema(schema["items"], depth + 1) : "Any"}]`;
	if (t === "object" || isObjRecord(schema["properties"])) return "dict[str, Any]";
	return "Any";
};
var computeCatalogDigestHex = (actions) => {
	const sorted = [...actions].sort((a, b) => a.name === b.name ? a.version - b.version : a.name.localeCompare(b.name));
	return {
		sorted,
		sha256: sha256Hex(canonicalJsonStringify(sorted.map((a) => ({
			name: a.name,
			version: a.version,
			effect: a.effect,
			idempotency: a.idempotency,
			input_schema: resolveInputSchema(a) ?? null,
			output_schema: resolveOutputSchema(a) ?? null
		}))))
	};
};
var generateWorkspaceSdk = (params) => {
	const { sorted, sha256 } = computeCatalogDigestHex(params.actions);
	if (params.lang === "ts") return {
		fileName: "workspace-client.ts",
		content: renderTypeScriptSdk(sorted, sha256),
		catalogSha256: sha256,
		actionCount: sorted.length
	};
	return {
		fileName: "workspace_client.py",
		content: renderPythonSdk(sorted, sha256),
		catalogSha256: sha256,
		actionCount: sorted.length
	};
};
var renderTypeScriptSdk = (actions, catalogSha256) => {
	const lines = [
		"// AUTO-GENERATED BY `openagents sdk generate --lang ts` — DO NOT EDIT BY HAND.",
		`// @openagents-catalog-sha256: ${catalogSha256}`,
		`// @openagents-action-count: ${actions.length}`,
		"",
		"export type ActionScopeKind = \"account\" | \"team\" | \"project\"",
		"",
		"export interface WorkspaceInvokeOptions {",
		"  readonly scope?: ActionScopeKind | undefined",
		"  readonly scopeId?: string | undefined",
		"  readonly version?: number | undefined",
		"  readonly idempotencyKey?: string | undefined",
		"  readonly expectedRevision?: number | undefined",
		"  readonly query?: Readonly<Record<string, unknown>> | undefined",
		"  readonly preferPost?: boolean | undefined",
		"}",
		"",
		"export interface WorkspaceInvokeEnvelope<T = Record<string, unknown>> {",
		"  readonly request_id: string",
		"  readonly action: string",
		"  readonly version: number",
		"  readonly result: T",
		"}",
		"",
		"export interface OpenAgentsWorkspaceClientConfig {",
		"  readonly origin: string",
		"  readonly bearerToken?: string | undefined",
		"  readonly defaultScope?: ActionScopeKind | undefined",
		"  readonly defaultScopeId?: string | undefined",
		"  readonly fetchImpl?: typeof fetch | undefined",
		"  readonly timeoutMs?: number | undefined",
		"}",
		""
	];
	const inputTypeEntries = [];
	const outputTypeEntries = [];
	const metaEntries = [];
	const domainGroups = new Map();
	for (const act of actions) {
		const { domainRaw, verbRaw } = splitActionDomainAndVerb(act.name);
		const domainProp = toCamelCase(domainRaw);
		const methodBase = toCamelCase(verbRaw);
		const typeStem = toPascalCase(`${domainRaw}_${verbRaw}_v${act.version}`);
		const inputTypeName = `${typeStem}Input`;
		const outputTypeName = `${typeStem}Output`;
		const rawInSchema = resolveInputSchema(act);
		const rawOutSchema = resolveOutputSchema(act);
		const inputTs = renderTsTypeFromJsonSchema(rawInSchema);
		const outputTs = rawOutSchema ? renderTsTypeFromJsonSchema(rawOutSchema) : "Record<string, unknown>";
		lines.push(`/** ${act.name} (v${act.version}, effect=${act.effect}, idempotency=${act.idempotency}): ${act.description.replace(/\*\//g, "* /")} */`);
		lines.push(`export type ${inputTypeName} = ${inputTs}`);
		lines.push(`export type ${outputTypeName} = ${outputTs}`);
		lines.push("");
		inputTypeEntries.push(`  readonly ${JSON.stringify(act.name)}: ${inputTypeName}`);
		outputTypeEntries.push(`  readonly ${JSON.stringify(act.name)}: ${outputTypeName}`);
		metaEntries.push(`  ${JSON.stringify(act.name)}: { version: ${act.version}, effect: ${JSON.stringify(act.effect)}, idempotency: ${JSON.stringify(act.idempotency)} }`);
		const bucket = domainGroups.get(domainProp) ?? [];
		const methodName = bucket.some((b) => b.methodName === methodBase) ? `${methodBase}V${act.version}` : methodBase;
		bucket.push({
			methodName,
			action: act,
			inputTypeName,
			outputTypeName
		});
		domainGroups.set(domainProp, bucket);
	}
	lines.push("export interface WorkspaceActionInputMap {");
	lines.push(...inputTypeEntries);
	lines.push("}");
	lines.push("");
	lines.push("export interface WorkspaceActionOutputMap {");
	lines.push(...outputTypeEntries);
	lines.push("}");
	lines.push("");
	lines.push("const ACTION_META: Readonly<Record<string, { readonly version: number; readonly effect: string; readonly idempotency: string }>> = {");
	lines.push(metaEntries.join(",\n"));
	lines.push("}");
	lines.push("");
	lines.push("export class WorkspaceActionError extends Error {");
	lines.push("  readonly status: number");
	lines.push("  readonly code: string");
	lines.push("  readonly details: Readonly<Record<string, unknown>>");
	lines.push("  constructor(status: number, code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {");
	lines.push("    super(message)");
	lines.push("    this.name = \"WorkspaceActionError\"");
	lines.push("    this.status = status");
	lines.push("    this.code = code");
	lines.push("    this.details = details");
	lines.push("  }");
	lines.push("}");
	lines.push("");
	lines.push("export const createOpenAgentsWorkspaceClient = (config: OpenAgentsWorkspaceClientConfig) => {");
	lines.push("  const baseOrigin = config.origin.trim().replace(/\\/+$/, \"\")");
	lines.push("  const fetchFn = config.fetchImpl ?? globalThis.fetch");
	lines.push("  const timeoutMs = config.timeoutMs ?? 15_000");
	lines.push("");
	lines.push("  const invoke = async <K extends keyof WorkspaceActionInputMap>(");
	lines.push("    action: K,");
	lines.push("    input: WorkspaceActionInputMap[K],");
	lines.push("    opts: WorkspaceInvokeOptions = {}");
	lines.push("  ): Promise<WorkspaceInvokeEnvelope<WorkspaceActionOutputMap[K]>> => {");
	lines.push("    const meta = ACTION_META[action as string]");
	lines.push("    const scope = opts.scope ?? config.defaultScope ?? \"account\"");
	lines.push("    const scopeId = opts.scopeId ?? config.defaultScopeId ?? \"self\"");
	lines.push("    const version = opts.version ?? meta?.version ?? 1");
	lines.push("    const headers: Record<string, string> = {}");
	lines.push("    if (config.bearerToken) headers[\"authorization\"] = `Bearer ${config.bearerToken}`");
	lines.push("    const payloadInput: Record<string, unknown> = {");
	lines.push("      ...(input as Record<string, unknown>),");
	lines.push("      ...(opts.expectedRevision !== undefined ? { expected_revision: opts.expectedRevision } : {})");
	lines.push("    }");
	lines.push("    const canGet = !opts.preferPost && opts.idempotencyKey === undefined && meta?.idempotency === \"no_side_effects\"");
	lines.push("    if (canGet) {");
	lines.push("      const encodedInput = encodeURIComponent(JSON.stringify(payloadInput))");
	lines.push("      const getUrl = `${baseOrigin}/api/v1/invoke/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}/v${version}/${encodeURIComponent(action as string)}?input=${encodedInput}`");
	lines.push("      if (getUrl.length <= 8192) {");
	lines.push("        const res = await fetchFn(getUrl, { method: \"GET\", headers, signal: AbortSignal.timeout(timeoutMs) })");
	lines.push("        const json = (await res.json()) as Record<string, any>");
	lines.push("        if (!res.ok) {");
	lines.push("          throw new WorkspaceActionError(res.status, String(json?.error?.code ?? \"invoke_failed\"), String(json?.error?.message ?? res.statusText), json?.error?.details ?? {})");
	lines.push("        }");
	lines.push("        return json as WorkspaceInvokeEnvelope<WorkspaceActionOutputMap[K]>");
	lines.push("      }");
	lines.push("    }");
	lines.push("    headers[\"content-type\"] = \"application/json\"");
	lines.push("    const res = await fetchFn(`${baseOrigin}/api/v1/invoke`, {");
	lines.push("      method: \"POST\",");
	lines.push("      headers,");
	lines.push("      body: JSON.stringify({");
	lines.push("        action,");
	lines.push("        scope,");
	lines.push("        scope_id: scopeId,");
	lines.push("        input: payloadInput,");
	lines.push("        options: {");
	lines.push("          version,");
	lines.push("          ...(opts.idempotencyKey !== undefined ? { idempotency_key: opts.idempotencyKey } : {}),");
	lines.push("          ...(opts.query !== undefined ? { query: opts.query } : {})");
	lines.push("        }");
	lines.push("      }),");
	lines.push("      signal: AbortSignal.timeout(timeoutMs)");
	lines.push("    })");
	lines.push("    const json = (await res.json()) as Record<string, any>");
	lines.push("    if (!res.ok) {");
	lines.push("      throw new WorkspaceActionError(res.status, String(json?.error?.code ?? \"invoke_failed\"), String(json?.error?.message ?? res.statusText), json?.error?.details ?? {})");
	lines.push("    }");
	lines.push("    return json as WorkspaceInvokeEnvelope<WorkspaceActionOutputMap[K]>");
	lines.push("  }");
	lines.push("");
	lines.push("  return {");
	lines.push("    invoke,");
	const sortedDomains = Array.from(domainGroups.keys()).sort();
	for (const dom of sortedDomains) {
		const methods = domainGroups.get(dom);
		lines.push(`    ${dom}: {`);
		for (const m of methods) lines.push(`      ${m.methodName}: (input: ${m.inputTypeName}, opts?: WorkspaceInvokeOptions) => invoke(${JSON.stringify(m.action.name)}, input, opts),`);
		lines.push("    },");
	}
	lines.push("  }");
	lines.push("}");
	lines.push("");
	return lines.join("\n");
};
var renderPythonSdk = (actions, catalogSha256) => {
	const lines = [
		"# AUTO-GENERATED BY `openagents sdk generate --lang py` — DO NOT EDIT BY HAND.",
		`# @openagents-catalog-sha256: ${catalogSha256}`,
		`# @openagents-action-count: ${actions.length}`,
		"from __future__ import annotations",
		"",
		"import json",
		"import urllib.error",
		"import urllib.parse",
		"import urllib.request",
		"from typing import Any, Literal, NotRequired, TypedDict",
		"",
		"ActionScopeKind = Literal[\"account\", \"team\", \"project\"]",
		"",
		"class WorkspaceActionError(Exception):",
		"    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None = None) -> None:",
		"        super().__init__(message)",
		"        self.status = status",
		"        self.code = code",
		"        self.details = details or {}",
		""
	];
	const metaEntries = [];
	const domainGroups = new Map();
	for (const act of actions) {
		const { domainRaw, verbRaw } = splitActionDomainAndVerb(act.name);
		const domSnake = toSnakeCase(domainRaw);
		const verbSnake = toSnakeCase(verbRaw);
		const classStem = toPascalCase(`${domainRaw}_${verbRaw}_v${act.version}`);
		let typedDictName = null;
		const rawInSchema = resolveInputSchema(act);
		if (isObjRecord(rawInSchema)) {
			const props = isObjRecord(rawInSchema["properties"]) ? rawInSchema["properties"] : {};
			const reqList = Array.isArray(rawInSchema["required"]) ? rawInSchema["required"].filter((k) => typeof k === "string") : [];
			const allKeys = Array.from(new Set([...Object.keys(props), ...reqList])).sort();
			const validIdentKeys = allKeys.filter((k) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) && !PY_RESERVED.has(k));
			if (validIdentKeys.length > 0 && validIdentKeys.length === allKeys.length) {
				typedDictName = `${classStem}Input`;
				const reqSet = new Set(reqList);
				lines.push(`class ${typedDictName}(TypedDict, total=False):`);
				for (const k of validIdentKeys) {
					const pyType = Object.prototype.hasOwnProperty.call(props, k) ? renderPyTypeFromJsonSchema(props[k]) : "Any";
					const wrapped = reqSet.has(k) ? pyType : `NotRequired[${pyType}]`;
					lines.push(`    ${k}: ${wrapped}`);
				}
				lines.push("");
			}
		}
		metaEntries.push(`    ${JSON.stringify(act.name)}: {"version": ${act.version}, "effect": ${JSON.stringify(act.effect)}, "idempotency": ${JSON.stringify(act.idempotency)}},`);
		const bucket = domainGroups.get(domSnake) ?? [];
		const methodName = bucket.some((b) => b.methodName === verbSnake) ? `${verbSnake}_v${act.version}` : verbSnake;
		bucket.push({
			methodName,
			action: act,
			typedDictName
		});
		domainGroups.set(domSnake, bucket);
	}
	lines.push("_ACTION_META: dict[str, dict[str, Any]] = {");
	lines.push(...metaEntries);
	lines.push("}");
	lines.push("");
	const sortedDomains = Array.from(domainGroups.keys()).sort();
	for (const dom of sortedDomains) {
		const domClass = `_${toPascalCase(dom)}Domain`;
		lines.push(`class ${domClass}:`);
		lines.push("    def __init__(self, client: OpenAgentsWorkspaceClient) -> None:");
		lines.push("        self._client = client");
		lines.push("");
		for (const m of domainGroups.get(dom)) {
			const paramType = m.typedDictName ? `${m.typedDictName} | dict[str, Any]` : "dict[str, Any]";
			lines.push(`    def ${m.methodName}(self, input_data: ${paramType} | None = None, *, scope: ActionScopeKind | None = None, scope_id: str | None = None, idempotency_key: str | None = None, expected_revision: int | None = None) -> dict[str, Any]:`);
			lines.push(`        return self._client.invoke(${JSON.stringify(m.action.name)}, dict(input_data or {}), scope=scope, scope_id=scope_id, idempotency_key=idempotency_key, expected_revision=expected_revision)`);
			lines.push("");
		}
	}
	lines.push("class OpenAgentsWorkspaceClient:");
	lines.push("    def __init__(self, origin: str, *, bearer_token: str | None = None, default_scope: ActionScopeKind = \"account\", default_scope_id: str = \"self\", timeout_seconds: float = 15.0) -> None:");
	lines.push("        self._origin = origin.strip().rstrip(\"/\")");
	lines.push("        self._bearer_token = bearer_token");
	lines.push("        self._default_scope: ActionScopeKind = default_scope");
	lines.push("        self._default_scope_id = default_scope_id");
	lines.push("        self._timeout = timeout_seconds");
	for (const dom of sortedDomains) {
		const domClass = `_${toPascalCase(dom)}Domain`;
		lines.push(`        self.${dom} = ${domClass}(self)`);
	}
	lines.push("");
	lines.push("    def invoke(self, action: str, input_data: dict[str, Any] | None = None, *, scope: ActionScopeKind | None = None, scope_id: str | None = None, version: int | None = None, idempotency_key: str | None = None, expected_revision: int | None = None, prefer_post: bool = False) -> dict[str, Any]:");
	lines.push("        meta = _ACTION_META.get(action, {})");
	lines.push("        eff_scope = scope or self._default_scope");
	lines.push("        eff_scope_id = scope_id or self._default_scope_id");
	lines.push("        eff_ver = int(version if version is not None else meta.get(\"version\", 1))");
	lines.push("        payload = dict(input_data or {})");
	lines.push("        if expected_revision is not None:");
	lines.push("            payload[\"expected_revision\"] = expected_revision");
	lines.push("        headers: dict[str, str] = {}");
	lines.push("        if self._bearer_token:");
	lines.push("            headers[\"Authorization\"] = f\"Bearer {self._bearer_token}\"");
	lines.push("        if not prefer_post and idempotency_key is None and meta.get(\"idempotency\") == \"no_side_effects\":");
	lines.push("            enc = urllib.parse.quote(json.dumps(payload, separators=(\",\", \":\")), safe=\"\")");
	lines.push("            get_url = f\"{self._origin}/api/v1/invoke/{urllib.parse.quote(eff_scope, safe='')}/{urllib.parse.quote(eff_scope_id, safe='')}/v{eff_ver}/{urllib.parse.quote(action, safe='')}?input={enc}\"");
	lines.push("            if len(get_url) <= 8192:");
	lines.push("                return self._send(\"GET\", get_url, None, headers)");
	lines.push("        headers[\"Content-Type\"] = \"application/json\"");
	lines.push("        opts: dict[str, Any] = {\"version\": eff_ver}");
	lines.push("        if idempotency_key is not None:");
	lines.push("            opts[\"idempotency_key\"] = idempotency_key");
	lines.push("        body = json.dumps({\"action\": action, \"scope\": eff_scope, \"scope_id\": eff_scope_id, \"input\": payload, \"options\": opts}).encode(\"utf-8\")");
	lines.push("        return self._send(\"POST\", f\"{self._origin}/api/v1/invoke\", body, headers)");
	lines.push("");
	lines.push("    def _send(self, method: str, url: str, body: bytes | None, headers: dict[str, str]) -> dict[str, Any]:");
	lines.push("        req = urllib.request.Request(url, data=body, headers=headers, method=method)");
	lines.push("        try:");
	lines.push("            with urllib.request.urlopen(req, timeout=self._timeout) as resp:");
	lines.push("                return json.loads(resp.read().decode(\"utf-8\"))");
	lines.push("        except urllib.error.HTTPError as exc:");
	lines.push("            raw = exc.read().decode(\"utf-8\", errors=\"replace\")");
	lines.push("            try:");
	lines.push("                parsed = json.loads(raw)");
	lines.push("                err = parsed.get(\"error\", {})");
	lines.push("                raise WorkspaceActionError(exc.code, str(err.get(\"code\", \"invoke_failed\")), str(err.get(\"message\", raw)), err.get(\"details\", {})) from None");
	lines.push("            except json.JSONDecodeError:");
	lines.push("                raise WorkspaceActionError(exc.code, \"invoke_failed\", raw) from None");
	lines.push("");
	return lines.join("\n");
};
var extractGeneratedSdkDigestHeader = (content) => {
	const m = /(?:\/\/|#)\s*@openagents-catalog-sha256:\s*([0-9a-f]{64})/i.exec(content);
	return m ? m[1].toLowerCase() : null;
};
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
var SKILL_MAX_BYTES = 2097152;
var SECRET_TOKEN_RE = /(?:\bsk-[A-Za-z0-9_-]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bxox[baprs]-[A-Za-z0-9-]{12,}\b|\boa_collab1\.[A-Za-z0-9._-]+\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b)/;
var HOST_ABS_PATH_RE = /(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/)/;
var isValidSkillSlug = (slug) => slug.length >= 2 && slug.length <= 63 && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug);
var classifySkillSyncThreeWay = (params) => {
	const base = params.baseSha256?.trim() || null;
	const local = params.localSha256?.trim() || null;
	const remote = params.remoteSha256?.trim() || null;
	const force = params.forceMode ?? "none";
	const hasBase = base !== null;
	const hasLocal = local !== null;
	const hasRemote = remote !== null;
	const localEqRemote = hasLocal && hasRemote && local === remote;
	const localEqBase = hasBase && hasLocal && local === base;
	const remoteEqBase = hasBase && hasRemote && remote === base;
	if (!hasLocal && !hasRemote) return "noop";
	if (hasLocal && hasRemote && localEqRemote) return "in_sync";
	if (force === "force_local" && hasLocal) return "push_local";
	if (force === "force_remote" && hasRemote) return "pull_remote";
	if (hasLocal && !hasRemote) {
		if (hasBase && localEqBase) return "remote_deleted";
		return "push_local";
	}
	if (!hasLocal && hasRemote) {
		if (hasBase && remoteEqBase) return "local_deleted";
		return "pull_remote";
	}
	if (hasBase && localEqBase && !remoteEqBase) return "pull_remote";
	if (hasBase && !localEqBase && remoteEqBase) return "push_local";
	return "conflict_diverged";
};
var computeSkillBundleSha256 = (files) => {
	return sha256Hex(canonicalJsonStringify([...files].map((f) => ({
		path: f.path.trim().replace(/\\/g, "/"),
		content: f.content.replace(/\r\n/g, "\n")
	})).sort((a, b) => a.path.localeCompare(b.path))));
};
var hasPathEscape = (relPath) => {
	if (relPath.length === 0 || relPath.length > 240) return true;
	if (relPath.startsWith("/") || relPath.startsWith("\\")) return true;
	for (let i = 0; i < relPath.length; i += 1) {
		const code = relPath.charCodeAt(i);
		if (code < 32 || code === 127) return true;
	}
	return relPath.split(/[\\/]/).some((s) => s.length === 0 || s === "." || s === "..");
};
var admitSkillBundle = (files) => {
	if (files.length < 1 || files.length > 64) return {
		ok: false,
		status: 400,
		code: "invalid_bundle_count",
		message: `Skill bundle must contain between 1 and 64 files.`
	};
	const encoder = new TextEncoder();
	let totalBytes = 0;
	let hasSkillMd = false;
	let pathEscape = false;
	let secretLeak = false;
	const seenPaths = new Set();
	const normalizedFiles = [];
	for (const raw of files) {
		const rel = raw.path.trim().replace(/\\/g, "/");
		if (hasPathEscape(rel) || seenPaths.has(rel)) {
			pathEscape = true;
			break;
		}
		seenPaths.add(rel);
		if (rel === "SKILL.md") hasSkillMd = true;
		const cleanContent = raw.content.replace(/\r\n/g, "\n");
		totalBytes += encoder.encode(cleanContent).byteLength;
		if (SECRET_TOKEN_RE.test(cleanContent) || HOST_ABS_PATH_RE.test(cleanContent)) secretLeak = true;
		normalizedFiles.push({
			path: rel,
			content: cleanContent
		});
	}
	if (pathEscape) return {
		ok: false,
		status: 422,
		code: "skill_path_escape",
		message: "Skill bundle contains disallowed relative/duplicate path segments."
	};
	if (totalBytes < 1 || totalBytes > 2097152) return {
		ok: false,
		status: 400,
		code: "invalid_bundle_size",
		message: `Skill bundle total size must be between 1 and ${SKILL_MAX_BYTES} bytes.`
	};
	if (!hasSkillMd) return {
		ok: false,
		status: 400,
		code: "missing_skill_md",
		message: "Skill bundle must include a root SKILL.md file."
	};
	if (secretLeak) return {
		ok: false,
		status: 422,
		code: "skill_secret_detected",
		message: "Skill bundle contains secret credentials or host-local user directory paths."
	};
	normalizedFiles.sort((a, b) => a.path.localeCompare(b.path));
	return {
		ok: true,
		normalizedFiles,
		bundleSha256: computeSkillBundleSha256(normalizedFiles),
		totalBytes
	};
};
// src/standalone/oa-pro-arch-skills.ts
var buildHeadersAndOrigin = (deps) => {
	const { parsed, opts, defaultOrigin, resolveProAuth } = deps;
	const origin = (parsed.getOne("origin") || opts.env?.["OA_CONTROL_PLANE_ORIGIN"] || process.env["OA_CONTROL_PLANE_ORIGIN"] || defaultOrigin).trim().replace(/\/+$/, "");
	const explicitToken = (parsed.getOne("token") ?? "").trim();
	const headers = {
		accept: "application/json",
		"content-type": "application/json"
	};
	if (explicitToken) headers["authorization"] = `Bearer ${explicitToken}`;
	else try {
		Object.assign(headers, resolveProAuth(origin, opts).headers);
	} catch {}
	return {
		origin,
		headers
	};
};
var runSyncSkillsCommand = async (deps) => {
	const { parsed, defaultCwd, httpTimeoutMs, fetchImpl, stdout, stderr, mapRpcExitCode } = deps;
	if ((parsed.positional[0] ?? "").trim() !== "skills") {
		stderr("Usage: oa-pro sync skills [--dir .agents/skills] [--direction both|push|pull] [--dry-run] [--force-local|--force-remote]\n");
		return 2;
	}
	const skillsDir = node_path.default.resolve(defaultCwd, parsed.getOne("dir") ?? ".agents/skills");
	const direction = (parsed.getOne("direction") ?? "both").trim().toLowerCase();
	if (direction !== "both" && direction !== "push" && direction !== "pull") {
		stderr("oa-pro sync skills: --direction must be \"both\", \"push\", or \"pull\".\n");
		return 2;
	}
	const forceMode = parsed.bools.has("force-local") ? "force_local" : parsed.bools.has("force-remote") ? "force_remote" : "none";
	const dryRun = parsed.bools.has("dry-run");
	const scope = parsed.getOne("scope") ?? "account";
	const scopeId = parsed.getOne("scope-id") ?? "self";
	const { origin, headers } = buildHeadersAndOrigin(deps);
	const callAction = async (action, input) => {
		const res = await fetchImpl(`${origin}/api/v1/invoke`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				action,
				scope,
				scope_id: scopeId,
				input,
				options: { version: 1 }
			}),
			signal: AbortSignal.timeout(httpTimeoutMs)
		});
		const json = await res.json();
		return {
			status: res.status,
			ok: res.ok,
			body: json
		};
	};
	const manifestPath = node_path.default.join(skillsDir, ".sync-manifest.json");
	const baseShas = {};
	const rawManifest = await node_fs_promises.default.readFile(manifestPath, "utf8").catch(() => null);
	if (rawManifest !== null) {
		const decoded = parseJsonSafe(rawManifest);
		if (decoded.ok && isRecord(decoded.value) && isRecord(decoded.value["skills"])) {
			for (const [k, v] of Object.entries(decoded.value["skills"])) if (typeof v === "string") baseShas[k] = v;
		}
	}
	const localBundles = new Map();
	const rootEntries = await node_fs_promises.default.readdir(skillsDir, { withFileTypes: true }).catch(() => null);
	if (rootEntries !== null) for (const entry of rootEntries) {
		if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
		const slug = entry.name;
		if (!isValidSkillSlug(slug)) continue;
		const slugRoot = node_path.default.join(skillsDir, slug);
		const files = [];
		let foundSymlink = false;
		const walkRel = async (relDir) => {
			const absDir = relDir ? node_path.default.join(slugRoot, relDir) : slugRoot;
			const subEntries = await node_fs_promises.default.readdir(absDir, { withFileTypes: true }).catch(() => []);
			for (const sub of subEntries) {
				if (sub.name.startsWith(".")) continue;
				if (sub.isSymbolicLink()) {
					foundSymlink = true;
					return;
				}
				const relFile = relDir ? `${relDir}/${sub.name}` : sub.name;
				if (sub.isDirectory()) await walkRel(relFile);
				else if (sub.isFile()) files.push({
					path: relFile,
					content: await node_fs_promises.default.readFile(node_path.default.join(slugRoot, relFile), "utf8")
				});
			}
		};
		await walkRel("");
		if (foundSymlink) {
			stderr(`oa-pro sync skills (${slug}) [skill_path_escape]: symlinks forbidden in skill bundle.\n`);
			return 2;
		}
		if (files.length === 0) continue;
		const admitted = admitSkillBundle(files);
		if (!admitted.ok) {
			stderr(`oa-pro sync skills (${slug}) [${admitted.code}]: ${admitted.message}\n`);
			return 2;
		}
		localBundles.set(slug, {
			sha256: admitted.bundleSha256,
			files: admitted.normalizedFiles
		});
	}
	const remResp = await callAction("openagents.skill.list_manifest", {});
	if (!remResp.ok) {
		stderr(`oa-pro sync skills: failed to list remote skills (${remResp.status}).\n`);
		return mapRpcExitCode(remResp.status);
	}
	const remoteMap = new Map();
	const remResult = isRecord(remResp.body["result"]) ? remResp.body["result"] : {};
	const remSkills = Array.isArray(remResult["skills"]) ? remResult["skills"] : [];
	for (const s of remSkills) if (isRecord(s) && typeof s["slug"] === "string" && typeof s["bundle_sha256"] === "string") remoteMap.set(s["slug"], s["bundle_sha256"]);
	const allSlugs = Array.from(new Set([...localBundles.keys(), ...remoteMap.keys()])).sort();
	const pushed = [];
	const pulled = [];
	const inSync = [];
	const conflicts = [];
	for (const slug of allSlugs) {
		const local = localBundles.get(slug);
		const remoteSha = remoteMap.get(slug) ?? null;
		const decision = classifySkillSyncThreeWay({
			baseSha256: baseShas[slug] ?? null,
			localSha256: local?.sha256 ?? null,
			remoteSha256: remoteSha,
			forceMode
		});
		if (decision === "in_sync" || decision === "noop") {
			if (local) baseShas[slug] = local.sha256;
			inSync.push(slug);
			continue;
		}
		if (decision === "conflict_diverged") {
			conflicts.push(slug);
			continue;
		}
		if (decision === "push_local" && local && (direction === "both" || direction === "push")) {
			if (!dryRun) {
				const putRes = await callAction("openagents.skill.put_bundle", {
					slug,
					files: local.files,
					...remoteSha ? { expected_sha256: remoteSha } : {}
				});
				if (!putRes.ok) {
					stderr(`oa-pro sync skills: push '${slug}' failed (${putRes.status}).\n`);
					return mapRpcExitCode(putRes.status);
				}
				baseShas[slug] = local.sha256;
			}
			pushed.push(slug);
		} else if (decision === "pull_remote" && remoteSha && (direction === "both" || direction === "pull")) {
			if (!dryRun) {
				const getRes = await callAction("openagents.skill.get_bundle", { slug });
				if (!getRes.ok) {
					stderr(`oa-pro sync skills: pull '${slug}' failed (${getRes.status}).\n`);
					return mapRpcExitCode(getRes.status);
				}
				const getResult = isRecord(getRes.body["result"]) ? getRes.body["result"] : {};
				const fetchedFiles = Array.isArray(getResult["files"]) ? getResult["files"] : [];
				const targetDir = node_path.default.join(skillsDir, slug);
				await node_fs_promises.default.mkdir(targetDir, { recursive: true });
				for (const f of fetchedFiles) if (isRecord(f) && typeof f["path"] === "string" && typeof f["content"] === "string") {
					const dest = node_path.default.join(targetDir, f["path"]);
					await node_fs_promises.default.mkdir(node_path.default.dirname(dest), { recursive: true });
					await node_fs_promises.default.writeFile(dest, f["content"], "utf8");
				}
				baseShas[slug] = typeof getResult["bundle_sha256"] === "string" ? getResult["bundle_sha256"] : remoteSha;
			}
			pulled.push(slug);
		}
	}
	if (!dryRun && (pushed.length > 0 || pulled.length > 0 || inSync.length > 0)) {
		await node_fs_promises.default.mkdir(skillsDir, { recursive: true });
		await node_fs_promises.default.writeFile(manifestPath, JSON.stringify({
			version: 1,
			skills: baseShas
		}, null, 2), "utf8");
	}
	const summary = {
		ok: conflicts.length === 0,
		dryRun,
		pushed,
		pulled,
		inSync,
		conflicts
	};
	stdout(`${JSON.stringify(summary, null, 2)}\n`);
	if (conflicts.length > 0) {
		stderr(`Three-way skill sync halted on divergent edits: ${conflicts.join(", ")}. Pass --force-local or --force-remote to resolve.\n`);
		return 5;
	}
	return 0;
};
var runArchDescribeCommand = async (deps) => {
	const { parsed, defaultCwd, httpTimeoutMs, fetchImpl, stdout, stderr, mapRpcExitCode } = deps;
	if ((parsed.positional[0] ?? "").trim() !== "describe") {
		stderr("Usage: oa-pro arch describe [--tag <tag>] [--svg <out.svg>] [--scope <s>] [--scope-id <id>]\n");
		return 2;
	}
	const tag = parsed.getOne("tag");
	const svgOut = parsed.getOne("svg");
	const scope = parsed.getOne("scope") ?? "account";
	const scopeId = parsed.getOne("scope-id") ?? "self";
	const { origin, headers } = buildHeadersAndOrigin(deps);
	const action = svgOut ? "openagents.arch.render_svg" : "openagents.arch.describe";
	const res = await fetchImpl(`${origin}/api/v1/invoke`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			action,
			scope,
			scope_id: scopeId,
			input: { ...tag ? { tag } : {} },
			options: { version: 1 }
		}),
		signal: AbortSignal.timeout(httpTimeoutMs)
	});
	const json = await res.json();
	if (!res.ok) {
		stderr(`oa-pro arch describe failed (${res.status}).\n`);
		return mapRpcExitCode(res.status);
	}
	const resultObj = isRecord(json["result"]) ? json["result"] : {};
	if (svgOut && typeof resultObj["svg"] === "string") {
		const targetSvg = node_path.default.resolve(defaultCwd, svgOut);
		await node_fs_promises.default.mkdir(node_path.default.dirname(targetSvg), { recursive: true });
		await node_fs_promises.default.writeFile(targetSvg, resultObj["svg"], "utf8");
	}
	stdout(`${JSON.stringify(resultObj, null, 2)}\n`);
	return 0;
};
decodeUnknownOption(fromJsonString(Record(String$1, Unknown)));
Literals([
	"1h",
	"3h",
	"tomorrow-9am",
	"next-monday",
	"indefinite"
]);
Literals([
	"active",
	"snoozed",
	"settled",
	"archived"
]);
Struct({
	id: String$1,
	conversationId: String$1,
	title: String$1,
	action: Literals([
		"settle",
		"unsettle",
		"snooze",
		"wake",
		"archive",
		"unarchive",
		"pin",
		"unpin",
		"delete"
	]),
	label: String$1,
	previousPinned: optional(Boolean$1),
	previousArchived: optional(Boolean$1),
	previousSettledAtMs: optional(NullOr(Number$1)),
	previousSnoozedUntilMs: optional(NullOr(Number$1)),
	createdAtMs: Number$1,
	expiresAtMs: Number$1
});
var ActivityLogDisplayMode = Literals([
	"show_all",
	"hide_successful",
	"hide_all",
	"zen"
]);
Literals([
	"status",
	"messages",
	"everything"
]);
var GlobalSearchHit = Struct({
	id: String$1,
	kind: Literals([
		"conversation",
		"project",
		"pull_request",
		"setting"
	]),
	title: String$1,
	subtitle: String$1,
	snippet: optional(String$1),
	matchTerm: optional(String$1),
	conversationId: optional(String$1),
	projectId: optional(String$1),
	prNumber: optional(Number$1),
	repoSlug: optional(String$1),
	settingSection: optional(String$1),
	archived: optional(Boolean$1),
	settled: optional(Boolean$1),
	snoozed: optional(Boolean$1),
	updatedAtMs: optional(Number$1),
	score: Number$1
});
Struct({
	query: String$1,
	phrases: ArraySchema(String$1),
	tokens: ArraySchema(String$1),
	hits: ArraySchema(GlobalSearchHit),
	counts: Struct({
		conversations: Number$1,
		projects: Number$1,
		pullRequests: Number$1,
		settings: Number$1
	})
});
Literals([
	"openagents.settings.get",
	"openagents.settings.set",
	"openagents.project.list",
	"openagents.project.create",
	"openagents.project.update",
	"openagents.project.archive",
	"openagents.team.list",
	"openagents.team.create",
	"openagents.team.invite",
	"openagents.team.switch",
	"openagents.environment.list",
	"openagents.environment.upsert",
	"openagents.environment.select",
	"openagents.connectors.start_oauth",
	"openagents.local_model.status",
	"openagents.local_model.download",
	"openagents.local_model.select",
	"openagents.local_model.sharing",
	...[
		"openagents.rsi_chat.onboard",
		"openagents.rsi_chat.start",
		"openagents.rsi_chat.pause",
		"openagents.rsi_chat.resume",
		"openagents.rsi_chat.set_cap",
		"openagents.rsi_chat.status"
	]
]);
var ChatApprovalsMode = Literals([
	"ask",
	"plan",
	"auto"
]);
Struct({
	approvals: ChatApprovalsMode,
	notifications: Struct({
		desktop: Boolean$1,
		sound: Boolean$1,
		push: Boolean$1
	}),
	voice: Struct({
		enabled: Boolean$1,
		autoSpeak: Boolean$1,
		dictationShortcut: optional(String$1)
	}),
	activityLogMode: ActivityLogDisplayMode,
	defaultModel: String$1,
	defaultHost: String$1,
	activeTeamId: NullOr(String$1),
	activeEnvironmentId: NullOr(String$1),
	updatedAtMs: Number$1
});
var ChatSettingChange = Struct({
	id: String$1,
	setting: String$1,
	key: String$1,
	previousValue: String$1,
	nextValue: String$1,
	previousRaw: optional(Unknown),
	undoable: optional(Boolean$1),
	undone: optional(Boolean$1)
});
var ChatActionCardPayload = Struct({
	id: String$1,
	kind: Literals([
		"oauth",
		"folder",
		"credits",
		"pair_device",
		"sign_in",
		"app_update",
		"custom"
	]),
	icon: optional(String$1),
	title: String$1,
	detail: optional(String$1),
	actionLabel: String$1,
	href: optional(String$1),
	external: optional(Boolean$1),
	actionId: optional(String$1),
	provider: optional(String$1),
	completed: optional(Boolean$1),
	completedLabel: optional(String$1)
});
Struct({ keys: optional(ArraySchema(String$1)) });
Struct({
	approvals: optional(ChatApprovalsMode),
	notifications: optional(Struct({
		desktop: optional(Boolean$1),
		sound: optional(Boolean$1),
		push: optional(Boolean$1)
	})),
	voice: optional(Struct({
		enabled: optional(Boolean$1),
		autoSpeak: optional(Boolean$1),
		dictationShortcut: optional(String$1)
	})),
	activityLogMode: optional(ActivityLogDisplayMode),
	defaultModel: optional(String$1),
	defaultHost: optional(String$1)
});
Struct({
	teamId: optional(String$1),
	includeArchived: optional(Boolean$1)
});
Struct({
	name: String$1,
	teamId: optional(NullOr(String$1)),
	description: optional(String$1),
	goal: optional(String$1),
	instructions: optional(String$1),
	githubRepo: optional(String$1),
	defaultModel: optional(String$1),
	defaultEnvironmentId: optional(String$1)
});
Struct({
	projectId: String$1,
	name: optional(String$1),
	description: optional(String$1),
	goal: optional(String$1),
	instructions: optional(String$1),
	githubRepo: optional(String$1),
	defaultModel: optional(NullOr(String$1)),
	defaultEnvironmentId: optional(NullOr(String$1))
});
Struct({
	projectId: String$1,
	archived: optional(Boolean$1)
});
Struct({});
Struct({
	name: String$1,
	description: optional(String$1)
});
Struct({
	teamId: String$1,
	email: String$1,
	role: optional(Literals([
		"owner",
		"admin",
		"member",
		"viewer"
	]))
});
Struct({ teamId: NullOr(String$1) });
Struct({ teamId: optional(NullOr(String$1)) });
Struct({
	id: optional(String$1),
	teamId: optional(NullOr(String$1)),
	name: String$1,
	description: optional(String$1),
	image: optional(String$1),
	repos: optional(ArraySchema(Struct({
		slug: optional(String$1),
		ref: optional(String$1),
		dir: optional(String$1),
		repo: optional(String$1),
		branch: optional(String$1)
	}))),
	setupCommand: optional(String$1),
	isDefault: optional(Boolean$1)
});
Struct({ environmentId: String$1 });
Struct({
	provider: String$1,
	accessMode: optional(Literals(["read_only", "read_write"])),
	accountHint: optional(String$1),
	returnTo: optional(String$1)
});
Struct({ hostId: optional(String$1) });
Struct({
	modelId: String$1,
	hostId: optional(String$1)
});
Struct({
	modelId: String$1,
	hostId: optional(String$1)
});
Struct({
	enabled: Boolean$1,
	hostId: optional(String$1),
	maxConcurrent: optional(Number$1)
});
Struct({
	slug: optional(String$1),
	title: optional(String$1),
	targetTitle: optional(String$1),
	goalStatement: optional(String$1),
	template: optional(String$1),
	benchmarkId: optional(String$1),
	repoSlug: optional(String$1),
	goldenTestCmd: optional(String$1),
	benchCmd: optional(String$1),
	scorerCmd: optional(String$1),
	direction: optional(Literals([
		"maximize",
		"minimize",
		"higher_is_better",
		"lower_is_better"
	])),
	unitLabel: optional(String$1),
	workloadCount: optional(Number$1),
	baselineScoreBps: optional(Number$1),
	calibrationUsdMicros: optional(Number$1),
	targetKind: optional(String$1),
	confidentialityTier: optional(String$1),
	monthlyCapUsdMicros: optional(Number$1),
	reserveFloorUsdMicros: optional(Number$1),
	conversationId: optional(String$1),
	projectId: optional(String$1)
});
Struct({
	loopId: String$1,
	monthlyCapUsdMicros: optional(Number$1),
	rrule: optional(String$1),
	conversationId: optional(String$1)
});
Struct({ loopId: String$1 });
Struct({
	loopId: String$1,
	conversationId: optional(String$1)
});
Struct({
	loopId: String$1,
	monthlyCapUsdMicros: Number$1,
	reserveFloorUsdMicros: optional(Number$1),
	autoResume: optional(Boolean$1)
});
Struct({ loopId: String$1 });
var SECRET_KEY_RE = /(?:^|_|-)(?:secret|token|password|passwd|apikey|api_key|private_key|client_secret|access_token|refresh_token|id_token|code_verifier|authorization|cookie|credential|mnemonic|seed|bearer)(?:$|_|-)|(?:access|refresh|id|auth|bearer|session)Token|(?:client|api|private|shared|webhook)Secret|(?:api|private|encryption|signing)Key|codeVerifier/i;
var SECRET_VALUE_PATTERNS = [
	/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
	/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
	/\b(?:gho|ghp|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
	/\bxox[baprs]-[A-Za-z0-9-]{16,}/g,
	/\bya29\.[A-Za-z0-9._-]{20,}/g,
	/\bAIza[0-9A-Za-z_-]{30,}/g,
	/\b(?:eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
	/([?&](?:access_token|refresh_token|client_secret|code_verifier|api_key|token|secret)=)([^&\s]+)/gi
];
var redactChatControlText = (value) => {
	let out = value;
	for (const re of SECRET_VALUE_PATTERNS) {
		re.lastIndex = 0;
		if (re.source.startsWith("([?&]")) out = out.replace(re, "$1[REDACTED]");
		else out = out.replace(re, "[REDACTED]");
	}
	return out;
};
var redactChatControlSecrets = (value, depth = 0) => {
	if (depth > 12 || value === null || value === void 0) return value;
	if (typeof value === "string") return redactChatControlText(value);
	if (Array.isArray(value)) return value.map((item) => redactChatControlSecrets(item, depth + 1));
	if (typeof value === "object") {
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			if (SECRET_KEY_RE.test(k)) continue;
			out[k] = redactChatControlSecrets(v, depth + 1);
		}
		return out;
	}
	return value;
};
decodeUnknownOption(ChatSettingChange);
decodeUnknownOption(ChatActionCardPayload);
// ../../packages/shared/src/rsi-shift-policy.ts
var formatRsiUsdCredits = (usdMicros) => {
	if (!Number.isFinite(usdMicros) || usdMicros <= 0) return "$0.00";
	const totalCents = Math.round(usdMicros / 1e4);
	return `$${Math.floor(totalCents / 100)}.${String(totalCents % 100).padStart(2, "0")}`;
};
// ../../packages/shared/src/rsi-service.ts
var RSI_SCORE_SCHEMA_ID = "openagents.rsi.score.v1";
var RSI_CALIBRATION_SCHEMA_ID = "openagents.rsi.calibration.v1";
var RSI_PROMOTION_RECEIPT_SCHEMA_ID = "openagents.rsi.promotion-receipt.v1";
var RsiTargetKind = Literals([
	"codebase",
	"coding_agent",
	"support_ops",
	"company_operator",
	"browser_workflow",
	"model_surgery",
	"custom"
]);
var RsiLeverKind = Literals([
	"L-A_prompt_context",
	"L-B_skill_tool_recipe",
	"L-C_repo_code_harness",
	"L-D_operator_policy",
	"L-E_exact_authority_core",
	"L-F_sovereign_lora"
]);
var RsiLoopStatus = Literals([
	"draft",
	"calibrating",
	"ready",
	"active",
	"conserving_85",
	"paused_user",
	"paused_cutoff",
	"frozen_overfit_audit",
	"archived"
]);
var RsiPromotionMode = Literals([
	"draft_pr_human_merge",
	"refinery_auto_merge",
	"artifact_auto_activate"
]);
var RsiConfidentialityTier = Literals([
	"standard_zdr",
	"hardened_os",
	"measured_bare_metal",
	"confidential_silicon",
	"local_enrolled_only"
]);
Literals([
	"cloud_managed",
	"hybrid_enrolled_host",
	"earn_offset"
]);
var RsiFailureCode = Literals([
	"F1_PREMISE_DRIFT",
	"F2_BLIND_MUTATION",
	"F3_EXACT_CALC_CFG",
	"F4_TOOL_GRAMMAR_TRUNC",
	"F5_EPOCH_MEMORY_LOSS",
	"F6_PREMATURE_FINISH",
	"F7_DEAD_END_THRASH",
	"F8_THINKING_TIMEOUT_BURN",
	"F9_DOMAIN_TOOLCHAIN_GAP",
	"F10_INFRA_ENV_FAULT"
]);
var RsiRungId = Literals([
	"rung_0_preflight",
	"rung_0_5_fast_screen",
	"rung_1_canary",
	"rung_2_dev_ablation",
	"rung_3_confirm_abba",
	"rung_4_vault_audit"
]);
var RsiCalibrationReasonCode = Literals([
	"ok",
	"invalid_cases_sha256",
	"invalid_scorer_sha256",
	"invalid_policy_sha256",
	"empty_dev_split",
	"empty_confirm_split",
	"null_probe_vacuous",
	"baseline_harness_errors",
	"confirm_boundary_unverified",
	"invalid_cv_bounds",
	"cv_exceeded"
]);
Literals([
	"continue",
	"abort_budget_cap",
	"abort_futility_sprt"
]);
Literals([
	"ok",
	"warn_high_gap",
	"freeze_overfit_audit"
]);
Literals([
	"reanchor_coord_cv.v1",
	"bounded_reflection.v1",
	"code_patch.v1",
	"classe.v1",
	"lora.v1"
]);
Literals([
	"ok",
	"dse_missing_compiled_artifact_id",
	"dse_missing_sealed_holdout",
	"dse_holdout_train_reuse",
	"dse_invalid_optimizer_kind",
	"dse_missing_dataset_rev",
	"dse_missing_cost_evidence",
	"dse_expected_loss_regressed"
]);
var RsiPromotionReasonCode = Literals([
	"promoted",
	"cutoff_tripped",
	"forbidden_path_touched",
	"contamination_detected",
	"scaffold_mismatch",
	"confirm_harness_errors",
	"golden_regressed",
	"no_verified_win",
	"memory_below_simple_search_floor",
	"authority_mutants_survived",
	"surgery_gates_failed",
	"refinery_review_incomplete",
	"dse_missing_compiled_artifact_id",
	"dse_missing_sealed_holdout",
	"dse_holdout_train_reuse",
	"dse_invalid_optimizer_kind",
	"dse_missing_dataset_rev",
	"dse_missing_cost_evidence",
	"dse_expected_loss_regressed"
]);
var RsiBenchmarkContract = Struct({
	benchmarkId: String$1,
	scaffoldId: String$1,
	direction: Literals(["maximize", "minimize"]),
	unitLabel: String$1,
	casesSha256: String$1,
	scorerSha256: String$1,
	policySha256: String$1,
	devCaseCount: Number$1,
	canaryCaseCount: Number$1,
	confirmCaseCount: Number$1,
	vaultCaseCount: Number$1,
	confirmTrialsPerCase: Number$1,
	maxRepeatabilityCvBps: Number$1,
	forbiddenPathGlobs: ArraySchema(String$1)
});
var RsiBudgetPolicy = Struct({
	systemTag: String$1,
	monthlyCapUsdMicros: Number$1,
	minAccountFloorUsdMicros: Number$1,
	maxExperimentUsdMicros: Number$1,
	maxConsecutiveFailures: Number$1
});
Struct({
	loopId: String$1,
	projectId: String$1,
	teamId: NullOr(String$1),
	ownerAccountId: String$1,
	slug: String$1,
	title: String$1,
	goalStatement: String$1,
	targetKind: RsiTargetKind,
	allowedLevers: ArraySchema(RsiLeverKind),
	promotionMode: RsiPromotionMode,
	confidentialityTier: RsiConfidentialityTier,
	benchmark: RsiBenchmarkContract,
	budget: RsiBudgetPolicy,
	baselineScoreBps: NullOr(Number$1),
	championScoreBps: NullOr(Number$1),
	championArtifactRef: NullOr(String$1),
	status: RsiLoopStatus,
	revision: Number$1,
	createdAtMs: Number$1,
	updatedAtMs: Number$1
});
var RsiScoreOutputV1Json = fromJsonString(Struct({
	schema: Literal(RSI_SCORE_SCHEMA_ID),
	passed: Boolean$1,
	score_bps: Number$1,
	golden_regressed: Boolean$1,
	harness_errors: Number$1,
	metrics: optional(Record(String$1, Number$1))
}));
var RsiCalibrationReceiptJson = fromJsonString(Struct({
	schema: Literal(RSI_CALIBRATION_SCHEMA_ID),
	receiptId: String$1,
	loopId: String$1,
	benchmarkId: String$1,
	casesSha256: String$1,
	scorerSha256: String$1,
	policySha256: String$1,
	devCaseCount: Number$1,
	canaryCaseCount: Number$1,
	confirmCaseCount: Number$1,
	vaultCaseCount: Number$1,
	nullProbeScoreBps: Number$1,
	nullProbeCaughtFailure: Boolean$1,
	baselineScoreBps: Number$1,
	baselineRepeatabilityCvBps: Number$1,
	maxRepeatabilityCvBps: Number$1,
	baselineHarnessErrors: Number$1,
	confirmProtected403Verified: Boolean$1,
	estimatedCycleUsdMicros: Number$1,
	admitted: Boolean$1,
	reason: RsiCalibrationReasonCode,
	calibratedAtMs: Number$1
}));
Struct({
	claimId: String$1,
	loopId: String$1,
	fencingEpoch: Number$1,
	lever: RsiLeverKind,
	failureCodeTargeted: NullOr(RsiFailureCode),
	hypothesisSummary: String$1,
	deadEndSignature: String$1,
	baseChampionRef: NullOr(String$1),
	maxExperimentUsdMicros: Number$1,
	claimedAtMs: Number$1
});
Struct({
	claimId: String$1,
	loopId: String$1,
	rung: RsiRungId,
	passed: Boolean$1,
	stopReason: Literals([
		"completed",
		"preflight_failed",
		"early_futility_bailout",
		"budget_cap_exceeded",
		"ablation_no_gain",
		"confirm_quarantined",
		"overfit_freeze"
	]),
	completedPairs: Number$1,
	rescuesN01: Number$1,
	regressionsN10: Number$1,
	candidateScoreBps: Number$1,
	championScoreBps: Number$1,
	deltaScoreBps: Number$1,
	pMcNemarOneSided: NullOr(Number$1),
	bootstrapLow95Bps: NullOr(Number$1),
	bootstrapHigh95Bps: NullOr(Number$1),
	efficiencyGainBps: Number$1,
	harnessErrors: Number$1,
	goldenRegressed: Boolean$1,
	spentUsdMicros: Number$1,
	evaluatedAtMs: Number$1
});
var RsiPromotionReceiptJson = fromJsonString(Struct({
	schema: Literal(RSI_PROMOTION_RECEIPT_SCHEMA_ID),
	promotionId: String$1,
	loopId: String$1,
	claimId: String$1,
	lever: RsiLeverKind,
	promotionMode: RsiPromotionMode,
	admitted: Boolean$1,
	reason: RsiPromotionReasonCode,
	previousScoreBps: Number$1,
	newChampionScoreBps: Number$1,
	confirmDeltaBps: Number$1,
	devDeltaBps: Number$1,
	generalizationGapBps: Number$1,
	rescuesN01: Number$1,
	regressionsN10: Number$1,
	pMcNemarOneSided: Number$1,
	bootstrapLow95Bps: Number$1,
	bootstrapHigh95Bps: Number$1,
	efficiencyGainBps: Number$1,
	spentUsdMicros: Number$1,
	costPerBasisPointMicros: NullOr(Number$1),
	promotedArtifactRef: NullOr(String$1),
	createdAtMs: Number$1
}));
var RsiLoopErrorCode = Literals([
	"loop_not_found",
	"calibration_failed",
	"holdout_boundary_violated",
	"duplicate_dead_end_signature",
	"forbidden_path_modified",
	"cutoff_tripped",
	"promotion_gate_rejected",
	"cas_revision_conflict",
	"invalid_wire_payload"
]);
TaggedError()("RsiLoopError", {
	code: RsiLoopErrorCode,
	status: Number$1,
	message: String$1
});
decodeUnknownOption(RsiScoreOutputV1Json);
decodeUnknownOption(RsiCalibrationReceiptJson);
decodeUnknownOption(RsiPromotionReceiptJson);
Literals([
	"P1_explorer",
	"P2_proposer",
	"P3_judge",
	"P4_refinery",
	"scorer"
]);
// src/standalone/oa-pro-rsi.ts
var TEMPLATE_SHORTHAND_MAP = {
	t1: "T1_repo_performance",
	t2: "T2_pr_replay_harbor",
	t3: "T3_support_ops",
	t4: "T4_company_operator",
	t5: "T5_browser_workflow",
	t6: "T6_custom_scorer"
};
var normalizeRsiTemplateArg = (raw) => {
	const clean = (raw ?? "").trim();
	return clean.length > 0 ? TEMPLATE_SHORTHAND_MAP[clean.toLowerCase()] ?? clean : void 0;
};
var parseUsdDollarsToMicros = (raw) => {
	const clean = (raw ?? "").trim().replace(/^\$/, "").trim();
	if (clean.length === 0) return null;
	const num = Number(clean);
	return Number.isFinite(num) && num > 0 ? Math.round(num * 1e6) : null;
};
var asNum = (value) => typeof value === "number" && Number.isFinite(value) ? value : void 0;
var formatScoreBps = (bps, unitLabel) => {
	if (bps === void 0) return "—";
	return unitLabel === "ms" || unitLabel === "latency_ms" ? `${bps} ms` : `${(bps / 100).toFixed(2)}%`;
};
var printRsiUsage = (write) => write([
	"Usage: oa-pro rsi <subcommand> [options]",
	"",
	"Subcommands:",
	"  onboard     Synthesize or mine benchmark, verify 403 holdouts & run Day-Zero calibration (--goal <text> [--mine-git [dir]] [--mine-atif <path>] [--mine-support <path>] [--workspace <dir>] [--json])",
	"  mine        Cold-start mine an RSI benchmark from git history, ATIF sessions, or support exports (--source git|atif|support [--workspace <dir>] [--path <file>] [--json])",
	"  calibrate   Run Day-Zero Null/Oracle/CV calibration (--loop <id|slug> [--json])",
	"  start       Arm autonomous shift schedule (--loop <id|slug> [--cap-usd <dollars>] [--json])",
	"  run-shift   Execute one bounded 5-stage RSI shift (--loop <id|slug> [--workspace <dir>] [--json])",
	"  status      Query RSI loop trajectory & Cloud credit spend ([--loop <id|slug>] [--json])",
	"  pause       Pause autonomous RSI shifts (--loop <id|slug> [--json])",
	"  resume      Resume paused RSI shifts (--loop <id|slug> [--json])",
	"  cap         Update monthly Cloud credit cap (--loop <id|slug> --usd <dollars> [--json])",
	"  scorecard   Render auditable Markdown or JSON scorecard ([--loop <id|slug>] [--json])",
	""
].join("\n"));
var extractRpcError = (body, status) => {
	if (isRecord(body)) {
		if (isRecord(body["error"]) && typeof body["error"]["message"] === "string") return body["error"]["message"];
		if (typeof body["error"] === "string") return body["error"];
		if (typeof body["message"] === "string") return body["message"];
	}
	return `HTTP ${status}`;
};
var renderScorecardMarkdown = (card) => {
	const promos = Array.isArray(card["promotions"]) ? card["promotions"] : [];
	const entries = Array.isArray(card["ledgerEntries"]) ? card["ledgerEntries"] : [];
	const lines = [
		`# RSI Scorecard · ${asString(card["title"], "RSI Loop")} (\`${asString(card["loopId"], "—")}\`)`,
		"",
		`- **Slug:** \`${asString(card["slug"], "—")}\``,
		`- **Status:** \`${asString(card["status"], "ready")}\` (cutoff: \`${asString(card["cutoffDecision"], "ok")}\`)`,
		`- **Trajectory:** Baseline **${asString(card["baselineFormatted"], "—")}** -> Champion **${asString(card["championFormatted"], "—")}** (Net Gain: **${asString(card["netGainFormatted"], "+0.00%")}**)`,
		`- **Cloud Credits:** **${asString(card["periodSpendUsd"], "$0.00")}** / **${asString(card["monthlyCapUsd"], "$25.00")}** (Reserve floor: **${asString(card["reserveFloorUsd"], "$5.00")}**)`,
		`- **Experiments:** ${String(card["experimentsCount"] ?? 0)} total · **Promotions:** ${String(card["promotionsCount"] ?? promos.length)}`,
		""
	];
	if (promos.length > 0) {
		lines.push("## Verified Champion Promotions", "");
		lines.push("| Promotion | Lever | Baseline -> Champion | Delta | McNemar p | Regressions | Spend (USD) |");
		lines.push("| --- | --- | --- | --- | --- | --- | --- |");
		for (const raw of promos) {
			if (!isRecord(raw)) continue;
			const unit = asOptionalString(card["unitLabel"]);
			const prev = formatScoreBps(asNum(raw["previousScoreBps"] ?? raw["previous_score_bps"]), unit);
			const next = formatScoreBps(asNum(raw["newChampionScoreBps"] ?? raw["new_champion_score_bps"]), unit);
			const delta = asNum(raw["confirmDeltaBps"] ?? raw["confirm_delta_bps"]) ?? 0;
			const deltaFmt = `${delta >= 0 ? "+" : ""}${(delta / 100).toFixed(2)}%`;
			const pVal = asNum(raw["pMcNemarOneSided"] ?? raw["p_mcnemar_one_sided"]);
			const regs = asNum(raw["regressionsN10"] ?? raw["regressions_n10"]) ?? 0;
			const spend = formatRsiUsdCredits(asNum(raw["spentUsdMicros"] ?? raw["spent_usd_micros"]) ?? 0);
			lines.push(`| \`${asString(raw["promotionId"] ?? raw["promotion_id"], "promo")}\` | \`${asString(raw["lever"], "L-C")}\` | ${prev} -> ${next} | ${deltaFmt} | ${pVal !== void 0 ? pVal.toFixed(4) : "—"} | ${regs} | ${spend} |`);
		}
		lines.push("");
	} else lines.push("_No Champion promotions recorded yet._", "");
	if (entries.length > 0) {
		lines.push(`## Recent Ledger Receipts (${entries.length})`, "");
		for (const raw of entries.slice(0, 10)) {
			if (!isRecord(raw)) continue;
			const kind = asString(raw["kind"] ?? raw["outcome"] ?? raw["status"], "entry");
			const id = asString(raw["claimId"] ?? raw["promotionId"] ?? raw["experimentId"] ?? raw["id"], "exp");
			const summary = asString(raw["hypothesisSummary"] ?? raw["reason"] ?? raw["lever"], "");
			lines.push(`- \`${id}\` [${kind}]${summary ? ` — ${summary}` : ""}`);
		}
		lines.push("");
	}
	return lines.join("\n");
};
var runRsiCommand = async (deps) => {
	const { parsed, opts, envOrigin, defaultCwd, defaultOrigin, httpTimeoutMs, fetchImpl, stdout, stderr, resolveProAuth, redactSecrets, mapRpcExitCode } = deps;
	const verb = (parsed.positional[0] ?? "").trim().toLowerCase();
	if (!verb || verb === "help") {
		printRsiUsage(stdout);
		return 0;
	}
	const explicitOriginFlag = parsed.getOne("origin");
	const explicitToken = (parsed.getOne("token") ?? "").trim();
	let auth;
	let origin = (explicitOriginFlag || opts.env?.["OA_CONTROL_PLANE_ORIGIN"] || opts.env?.["OA_DESKTOP_ORIGIN"] || opts.env?.["OA_API_ORIGIN"] || envOrigin || defaultOrigin).trim().replace(/\/+$/, "");
	const headers = {
		accept: "application/json",
		"content-type": "application/json"
	};
	if (explicitToken) {
		try {
			origin = resolveProAuth(explicitOriginFlag, opts).origin;
		} catch {
			origin = origin.trim();
		}
		auth = {
			origin,
			headers: { authorization: `Bearer ${explicitToken}` }
		};
		headers["authorization"] = `Bearer ${explicitToken}`;
	} else try {
		auth = resolveProAuth(explicitOriginFlag, opts);
		origin = auth.origin;
		Object.assign(headers, auth.headers);
	} catch (err) {
		if (origin === defaultOrigin) {
			stderr(`oa-pro rsi auth error: ${redactSecrets(err instanceof Error ? err.message : String(err), auth)}\n`);
			return 3;
		}
		auth = {
			origin,
			headers: {}
		};
	}
	const scope = parsed.getOne("scope");
	const scopeId = parsed.getOne("scope-id");
	const isJson = parsed.bools.has("json");
	const emitOut = (text) => stdout(redactSecrets(text, auth));
	const emitErr = (text) => stderr(redactSecrets(text, auth));
	const explicitTimeoutMs = asNum(parsed.getOne("timeout-ms"));
	const effectiveTimeoutMs = explicitTimeoutMs !== void 0 && explicitTimeoutMs >= 1e3 ? Math.trunc(explicitTimeoutMs) : verb === "run-shift" || verb === "calibrate" || verb === "onboard" ? Math.max(httpTimeoutMs, 18e4) : httpTimeoutMs;
	const invokeAction = async (action, input) => {
		try {
			const res = await fetchImpl(`${origin}/api/v1/invoke`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					action,
					...scope ? { scope } : {},
					...scopeId ? { scope_id: scopeId } : {},
					input,
					options: { version: 1 }
				}),
				signal: AbortSignal.timeout(effectiveTimeoutMs)
			});
			const decoded = parseJsonSafe(await res.text());
			const body = decoded.ok ? decoded.value : {};
			if (!res.ok) return {
				ok: false,
				status: res.status,
				error: extractRpcError(body, res.status)
			};
			const rawResult = isRecord(body) && isRecord(body["result"]) ? body["result"] : isRecord(body) ? body : {};
			return {
				ok: true,
				status: res.status,
				result: redactChatControlSecrets(rawResult)
			};
		} catch (err) {
			return {
				ok: false,
				status: 503,
				error: err instanceof Error ? err.message : String(err)
			};
		}
	};
	const resolveLoopFlag = () => (parsed.getOne("loop") ?? parsed.positional[1] ?? "").trim();
	const requireLoopFlag = (cmd) => {
		const ref = resolveLoopFlag();
		if (!ref) emitErr(`oa-pro rsi ${cmd} requires --loop <id|slug>.\n`);
		return ref || null;
	};
	const parseOptionalCapFlag = (cmd, flagLabel = "--cap-usd") => {
		const raw = parsed.getOne("cap-usd") ?? parsed.getOne("usd");
		if (raw === void 0) return {
			ok: true,
			micros: void 0
		};
		const micros = parseUsdDollarsToMicros(raw);
		if (micros === null) {
			emitErr(`oa-pro rsi ${cmd}: invalid ${flagLabel} "${raw}" (expected positive USD amount).\n`);
			return { ok: false };
		}
		return {
			ok: true,
			micros
		};
	};
	const printJsonOrLine = (result, humanLine) => {
		emitOut(isJson ? `${JSON.stringify(result, null, 2)}\n` : `${humanLine}\n`);
		return 0;
	};
	if (verb === "onboard") {
		const goal = (parsed.getOne("goal") ?? parsed.positional.slice(1).join(" ")).trim();
		if (!goal) {
			emitErr("oa-pro rsi onboard requires --goal <text>.\n");
			return 2;
		}
		const cap = parseOptionalCapFlag("onboard");
		if (!cap.ok) return 2;
		const slug = parsed.getOne("slug");
		const title = parsed.getOne("title");
		const template = normalizeRsiTemplateArg(parsed.getOne("template"));
		const benchmarkId = parsed.getOne("benchmark");
		const direction = parsed.getOne("direction");
		const unitLabel = parsed.getOne("unit");
		const workspaceRaw = parsed.getOne("workspace");
		const mineGitArg = parsed.getOne("mine-git");
		const mineGitBool = parsed.bools.has("mine-git") || mineGitArg !== void 0;
		const mineAtifRaw = parsed.getOne("mine-atif");
		const mineSupportRaw = parsed.getOne("mine-support");
		const effectiveWorkspace = mineGitArg !== void 0 ? node_path.default.resolve(defaultCwd, mineGitArg) : workspaceRaw !== void 0 ? node_path.default.resolve(defaultCwd, workspaceRaw) : mineGitBool ? defaultCwd : void 0;
		const realScorer = parsed.bools.has("real-scorer");
		const mutatorSpecRaw = parsed.getOne("mutator-spec");
		let mutatorSpecObj;
		if (mutatorSpecRaw !== void 0) {
			const parsedSpec = parseJsonSafe(mutatorSpecRaw);
			if (!parsedSpec.ok || !isRecord(parsedSpec.value)) {
				emitErr("oa-pro rsi onboard: --mutator-spec must be a valid JSON object.\n");
				return 2;
			}
			mutatorSpecObj = parsedSpec.value;
		}
		const res = await invokeAction("openagents.rsi_chat.onboard", {
			goalStatement: goal,
			...slug ? { slug } : {},
			...title ? { title } : {},
			...template ? { template } : {},
			...benchmarkId ? { benchmarkId } : {},
			...direction ? { direction } : {},
			...unitLabel ? { unitLabel } : {},
			...realScorer ? { realScorer: true } : {},
			...mineGitBool ? {
				mineSource: "git",
				mineGit: true
			} : {},
			...mineAtifRaw ? {
				mineSource: "atif",
				mineAtifPath: node_path.default.resolve(defaultCwd, mineAtifRaw)
			} : {},
			...mineSupportRaw ? {
				mineSource: "support",
				mineSupportPath: node_path.default.resolve(defaultCwd, mineSupportRaw)
			} : {},
			...cap.micros !== void 0 ? { monthlyCapUsdMicros: cap.micros } : {},
			...effectiveWorkspace ? { workspaceDir: effectiveWorkspace } : {},
			...mutatorSpecObj ? { autonomousMutatorSpec: mutatorSpecObj } : {}
		});
		if (!res.ok) {
			emitErr(`oa-pro rsi onboard failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		const r = res.result;
		return printJsonOrLine(r, [
			`Onboarded RSI Loop ${asString(r["loopId"], "rsi_?")} (${asString(r["slug"], "loop")})`,
			`  Benchmark:   ${asString(r["benchmarkName"], asString(r["benchmarkId"], "synthesized"))}`,
			`  Status:      ${asString(r["status"], "ready")} · 403 Holdout Sealed: ${Boolean(r["confirmHoldoutSealed"] ?? true)}`,
			`  Baseline:    ${asString(r["baselineFormatted"], "—")} (Noise CV: ${asString(r["noiseCv"], "0.0%")})`,
			`  Monthly Cap: ${asString(r["monthlyCapUsd"], "$25.00")} USD (Reserve floor: ${asString(r["reserveFloorUsd"], "$5.00")} USD)`
		].join("\n"));
	}
	if (verb === "mine") {
		const source = (parsed.getOne("source") ?? "git").trim().toLowerCase();
		const slug = parsed.getOne("slug");
		const workspaceRaw = parsed.getOne("workspace") ?? parsed.getOne("repo-dir");
		const filePathRaw = parsed.getOne("path");
		const targetTemplate = normalizeRsiTemplateArg(parsed.getOne("template"));
		const res = await invokeAction("openagents.rsi.mine_benchmark", {
			source,
			...slug ? { slug } : {},
			...workspaceRaw ? { repo_dir: node_path.default.resolve(defaultCwd, workspaceRaw) } : { repo_dir: defaultCwd },
			...filePathRaw ? source === "atif" ? { atif_path: node_path.default.resolve(defaultCwd, filePathRaw) } : { export_path: node_path.default.resolve(defaultCwd, filePathRaw) } : {},
			...targetTemplate ? { target_template: targetTemplate } : {}
		});
		if (!res.ok) {
			emitErr(`oa-pro rsi mine failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		return printJsonOrLine(res.result, `Mined RSI Benchmark ${asString(res.result["benchmark_id"], "rsib_?")} (source=${asString(res.result["source"], source)}, records=${String(res.result["mined_record_count"] ?? 0)}, template=${asString(res.result["template"], "T2_pr_replay_harbor")})`);
	}
	if (verb === "calibrate") {
		const loopRef = requireLoopFlag("calibrate");
		if (!loopRef) return 2;
		const trialsRaw = parsed.getOne("trials");
		const trials = trialsRaw !== void 0 ? Number.parseInt(trialsRaw, 10) : void 0;
		const workspaceRaw = parsed.getOne("workspace");
		const res = await invokeAction("openagents.rsi.calibrate", {
			loop_id: loopRef,
			...workspaceRaw ? { workspace_dir: node_path.default.resolve(defaultCwd, workspaceRaw) } : {},
			...trials !== void 0 && Number.isInteger(trials) && trials > 0 ? { calibration_trials: trials } : {}
		});
		if (!res.ok) {
			emitErr(`oa-pro rsi calibrate failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		const loopObj = isRecord(res.result["loop"]) ? res.result["loop"] : {};
		const receipt = isRecord(res.result["receipt"]) ? res.result["receipt"] : {};
		const debited = formatRsiUsdCredits(asNum(res.result["debited_usd_micros"]) ?? 0);
		return printJsonOrLine(res.result, `Calibrated RSI Loop ${asString(loopObj["loopId"], loopRef)} -> status=${asString(loopObj["status"], "ready")} (admitted=${Boolean(receipt["admitted"] ?? res.result["admitted"] ?? true)}, spend=${debited} USD)`);
	}
	if (verb === "start") {
		const loopRef = requireLoopFlag("start");
		if (!loopRef) return 2;
		const cap = parseOptionalCapFlag("start");
		if (!cap.ok) return 2;
		const rrule = parsed.getOne("rrule");
		const res = await invokeAction("openagents.rsi_chat.start", {
			loopId: loopRef,
			...cap.micros !== void 0 ? { monthlyCapUsdMicros: cap.micros } : {},
			...rrule ? { rrule } : {}
		});
		if (!res.ok) {
			emitErr(`oa-pro rsi start failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		return printJsonOrLine(res.result, `Started RSI Loop ${asString(res.result["loopId"], loopRef)} (status=${asString(res.result["status"], "active")}, cap=${asString(res.result["monthlyCapUsd"], "$25.00")} USD, schedule=${asString(res.result["scheduleId"], "armed")})`);
	}
	if (verb === "run-shift") {
		const loopRef = requireLoopFlag("run-shift");
		if (!loopRef) return 2;
		const workspaceRaw = parsed.getOne("workspace");
		const res = await invokeAction("openagents.rsi.run_shift", {
			loop_id: loopRef,
			...workspaceRaw ? { workspace_dir: node_path.default.resolve(defaultCwd, workspaceRaw) } : {}
		});
		if (!res.ok) {
			emitErr(`oa-pro rsi run-shift failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		const shift = isRecord(res.result["shift"]) ? res.result["shift"] : res.result;
		const promoted = Boolean(shift["promoted"]);
		const spend = formatRsiUsdCredits(asNum(shift["spentUsdMicros"] ?? shift["spent_usd_micros"]) ?? 0);
		return printJsonOrLine(res.result, `Completed RSI shift on ${asString(shift["loopId"] ?? res.result["loop_id"], loopRef)}: outcome=${asString(shift["outcome"] ?? shift["status"], promoted ? "promoted" : "evaluated")} promoted=${promoted} spend=${spend} USD`);
	}
	if (verb === "status") {
		const loopRef = resolveLoopFlag();
		const res = await invokeAction("openagents.rsi_chat.status", { ...loopRef ? { loopId: loopRef } : {} });
		if (!res.ok) {
			emitErr(`oa-pro rsi status failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		if (res.result["status"] === "no_loops") return printJsonOrLine(res.result, "No RSI loops configured in this account.");
		const loopObj = isRecord(res.result["loop"]) ? res.result["loop"] : {};
		const rsiLoop = isRecord(res.result["rsiLoop"]) ? res.result["rsiLoop"] : {};
		const spend = formatRsiUsdCredits(asNum(rsiLoop["periodSpendUsdMicros"]) ?? 0);
		const cap = formatRsiUsdCredits(asNum(rsiLoop["monthlyCapUsdMicros"]) ?? 25e6);
		return printJsonOrLine(res.result, `RSI Loop ${asString(res.result["loopId"], loopRef)} (${asString(res.result["slug"], "—")}): status=${asString(res.result["status"], "ready")} baseline=${formatScoreBps(asNum(loopObj["baselineScoreBps"]))} champion=${formatScoreBps(asNum(loopObj["championScoreBps"]))} spend=${spend} / ${cap} USD`);
	}
	if (verb === "pause" || verb === "resume") {
		const loopRef = requireLoopFlag(verb);
		if (!loopRef) return 2;
		const res = await invokeAction(verb === "pause" ? "openagents.rsi_chat.pause" : "openagents.rsi_chat.resume", { loopId: loopRef });
		if (!res.ok) {
			emitErr(`oa-pro rsi ${verb} failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		return printJsonOrLine(res.result, `${verb === "pause" ? "Paused" : "Resumed"} RSI Loop ${asString(res.result["loopId"], loopRef)} -> status=${asString(res.result["status"], verb === "pause" ? "paused_user" : "active")}`);
	}
	if (verb === "cap") {
		const loopRef = resolveLoopFlag();
		const rawUsd = parsed.getOne("usd") ?? parsed.getOne("cap-usd");
		if (!loopRef || rawUsd === void 0) {
			emitErr("oa-pro rsi cap requires --loop <id|slug> --usd <dollars>.\n");
			return 2;
		}
		const cap = parseOptionalCapFlag("cap", "--usd");
		if (!cap.ok || cap.micros === void 0) return 2;
		const res = await invokeAction("openagents.rsi_chat.set_cap", {
			loopId: loopRef,
			monthlyCapUsdMicros: cap.micros
		});
		if (!res.ok) {
			emitErr(`oa-pro rsi cap failed: ${res.error}\n`);
			return mapRpcExitCode(res.status);
		}
		return printJsonOrLine(res.result, `Updated RSI Loop ${asString(res.result["loopId"], loopRef)} monthly cap -> ${asString(res.result["monthlyCapUsd"], formatRsiUsdCredits(cap.micros))} USD (status=${asString(res.result["status"], "ready")})`);
	}
	if (verb === "scorecard") {
		let loopRef = resolveLoopFlag();
		if (!loopRef) {
			const probe = await invokeAction("openagents.rsi_chat.status", {});
			if (!probe.ok) {
				emitErr(`oa-pro rsi scorecard failed: ${probe.error}\n`);
				return mapRpcExitCode(probe.status);
			}
			if (probe.result["status"] === "no_loops") return printJsonOrLine({
				schema: "openagents.rsi.scorecard.v1",
				status: "no_loops",
				currency: "USD",
				promotions: [],
				ledgerEntries: []
			}, "No RSI loops configured in this account.");
			loopRef = asString(probe.result["loopId"], "");
		}
		const statusRes = await invokeAction("openagents.rsi.status", { loop_id: loopRef });
		if (!statusRes.ok) {
			emitErr(`oa-pro rsi scorecard failed: ${statusRes.error}\n`);
			return mapRpcExitCode(statusRes.status);
		}
		const ledgerRes = await invokeAction("openagents.rsi.ledger", {
			loop_id: loopRef,
			limit: 20
		});
		const s = statusRes.result;
		const loopObj = isRecord(s["loop"]) ? s["loop"] : {};
		const benchObj = isRecord(loopObj["benchmark"]) ? loopObj["benchmark"] : {};
		const budgetObj = isRecord(loopObj["budget"]) ? loopObj["budget"] : {};
		const usdSpend = isRecord(s["usd_spend"]) ? s["usd_spend"] : {};
		const unitLabel = asOptionalString(benchObj["unitLabel"]);
		const baseBps = asNum(s["baseline_score_bps"] ?? loopObj["baselineScoreBps"]) ?? 0;
		const champBps = asNum(s["champion_score_bps"] ?? loopObj["championScoreBps"]) ?? baseBps;
		const netGainBps = asNum(s["net_gain_bps"]) ?? champBps - baseBps;
		const capMicros = asNum(s["monthly_cap_usd_micros"] ?? budgetObj["monthlyCapUsdMicros"]) ?? 25e6;
		const floorMicros = asNum(budgetObj["minAccountFloorUsdMicros"]) ?? 5e6;
		const spendMicros = asNum(s["tag_period_spend_micros"] ?? usdSpend["period_spend_usd_micros"]) ?? 0;
		const promotions = Array.isArray(s["recent_promotions"]) ? s["recent_promotions"] : [];
		const ledgerEntries = ledgerRes.ok && Array.isArray(ledgerRes.result["entries"]) ? ledgerRes.result["entries"] : ledgerRes.ok && Array.isArray(ledgerRes.result["items"]) ? ledgerRes.result["items"] : [];
		const scorecardBase = redactChatControlSecrets({
			schema: "openagents.rsi.scorecard.v1",
			loopId: asString(loopObj["loopId"], loopRef),
			slug: asString(loopObj["slug"], loopRef),
			title: asString(loopObj["title"], "RSI Loop"),
			status: asString(loopObj["status"], "ready"),
			currency: "USD",
			unitLabel: unitLabel ?? "score_bps",
			baselineScoreBps: baseBps,
			championScoreBps: champBps,
			netGainBps,
			baselineFormatted: formatScoreBps(baseBps, unitLabel),
			championFormatted: formatScoreBps(champBps, unitLabel),
			netGainFormatted: `${netGainBps >= 0 ? "+" : ""}${(netGainBps / 100).toFixed(2)}%`,
			promotionsCount: asNum(s["promotions_count"]) ?? promotions.length,
			experimentsCount: asNum(s["experiments_count"]) ?? 0,
			monthlyCapUsdMicros: capMicros,
			monthlyCapUsd: formatRsiUsdCredits(capMicros),
			reserveFloorUsdMicros: floorMicros,
			reserveFloorUsd: formatRsiUsdCredits(floorMicros),
			periodSpendUsdMicros: spendMicros,
			periodSpendUsd: formatRsiUsdCredits(spendMicros),
			cutoffDecision: asString(usdSpend["cutoff_decision"], "ok"),
			promotions,
			ledgerEntries
		});
		const markdown = renderScorecardMarkdown(scorecardBase);
		return printJsonOrLine({
			...scorecardBase,
			markdown
		}, markdown);
	}
	emitErr(`Unknown oa-pro rsi subcommand: "${verb}". Run "oa-pro rsi help" for usage.\n`);
	return 2;
};
// src/standalone/oa-pro.ts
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
	const flags = new Map();
	const bools = new Set();
	const positional = [];
	const booleanFlags = new Set([
		"apply",
		"json",
		"help",
		"auto-resume",
		"get",
		"preview",
		"check",
		"confine-cwd",
		"dry-run",
		"force-local",
		"force-remote"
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
		"  sdk            Generate deterministic TypeScript or Python workspace clients (--lang ts|py --out <dir> [--check])",
		"  sync           Bidirectional three-way skill sync (oa-pro sync skills [--dir .agents/skills] [--direction both|push|pull])",
		"  arch           Introspect live tagged workspace systems & render orthogonal schematic SVGs (oa-pro arch describe [--tag <t>] [--svg <out.svg>])",
		"  rsi            Onboard, calibrate, run, steer & audit OpenAgents RSI loops (onboard|calibrate|start|run-shift|status|pause|resume|cap|scorecard)",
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
	if (subcommand === "sync") return runSyncSkillsCommand({
		parsed,
		opts,
		defaultCwd,
		defaultOrigin: DEFAULT_ORIGIN,
		httpTimeoutMs: HTTP_TIMEOUT_MS,
		fetchImpl,
		stdout,
		stderr,
		resolveProAuth,
		mapRpcExitCode
	});
	if (subcommand === "arch") return runArchDescribeCommand({
		parsed,
		opts,
		defaultCwd,
		defaultOrigin: DEFAULT_ORIGIN,
		httpTimeoutMs: HTTP_TIMEOUT_MS,
		fetchImpl,
		stdout,
		stderr,
		resolveProAuth,
		mapRpcExitCode
	});
	if (subcommand === "rsi") return runRsiCommand({
		parsed,
		opts,
		envOrigin: opts.env?.["OA_CONTROL_PLANE_ORIGIN"] ?? opts.env?.["OA_DESKTOP_ORIGIN"] ?? opts.env?.["OA_API_ORIGIN"],
		defaultCwd,
		defaultOrigin: DEFAULT_ORIGIN,
		httpTimeoutMs: HTTP_TIMEOUT_MS,
		fetchImpl,
		stdout,
		stderr,
		resolveProAuth,
		redactSecrets,
		mapRpcExitCode
	});
	if (subcommand === "sdk") {
		if ((parsed.positional[0] ?? "").trim() !== "generate") {
			stderr("Usage: oa-pro sdk generate --lang ts|py [--catalog <path> | --origin <url>] --out <dir> [--check]\n");
			return 2;
		}
		const lang = parseSdkTargetLanguage(parsed.getOne("lang") ?? "");
		if (!lang) {
			stderr("oa-pro sdk generate requires --lang ts|py.\n");
			return 2;
		}
		const outDirRaw = (parsed.getOne("out") ?? "").trim();
		if (!admitSdkOutputDirectory(outDirRaw, parsed.bools.has("confine-cwd"))) {
			stderr("oa-pro sdk generate: invalid or disallowed --out directory path.\n");
			return 2;
		}
		const catalogFlag = parsed.getOne("catalog");
		const explicitOriginFlag = parsed.getOne("origin");
		const envOrigin = opts.env?.["OA_CONTROL_PLANE_ORIGIN"] ?? process.env["OA_CONTROL_PLANE_ORIGIN"] ?? "";
		const sourceMode = selectSdkCatalogSource({
			hasCatalogFlag: catalogFlag !== void 0,
			hasExplicitOriginFlag: explicitOriginFlag !== void 0,
			hasDefaultOrigin: Boolean(envOrigin.trim() || DEFAULT_ORIGIN)
		});
		if (sourceMode === "conflict") {
			stderr("oa-pro sdk generate: pass either --catalog <file> or --origin <url>, not both.\n");
			return 2;
		}
		if (sourceMode === "missing") {
			stderr("oa-pro sdk generate: missing catalog source (--catalog or --origin).\n");
			return 2;
		}
		let rawCatalogJson;
		if (sourceMode === "file" && catalogFlag) {
			const resolvedCatPath = node_path.default.resolve(defaultCwd, catalogFlag);
			let rawText;
			try {
				rawText = node_fs.default.readFileSync(resolvedCatPath, "utf8");
			} catch (e) {
				stderr(`oa-pro sdk generate: cannot read --catalog "${catalogFlag}": ${e instanceof Error ? e.message : String(e)}\n`);
				return 2;
			}
			const decoded = parseJsonSafe(rawText);
			if (!decoded.ok) {
				stderr("oa-pro sdk generate: --catalog file is not valid JSON.\n");
				return 2;
			}
			rawCatalogJson = decoded.value;
		} else {
			const targetOrigin = (explicitOriginFlag || envOrigin || DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
			const headers = { accept: "application/json" };
			const explicitToken = (parsed.getOne("token") ?? "").trim();
			if (explicitToken) headers["authorization"] = `Bearer ${explicitToken}`;
			else try {
				const auth = resolveProAuth(targetOrigin, opts);
				Object.assign(headers, auth.headers);
			} catch {}
			const res = await fetchImpl(`${targetOrigin}/api/v1/catalog/export?mode=all`, {
				method: "GET",
				headers,
				signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
			});
			if (!res.ok) {
				stderr(`oa-pro sdk generate: failed to fetch catalog (${res.status}).\n`);
				return mapRpcExitCode(res.status);
			}
			rawCatalogJson = await res.json();
		}
		const actionsArr = Array.isArray(rawCatalogJson) ? rawCatalogJson : isRecord(rawCatalogJson) && Array.isArray(rawCatalogJson["actions"]) ? rawCatalogJson["actions"] : null;
		if (!actionsArr) {
			stderr("oa-pro sdk generate: catalog payload must contain an 'actions' array.\n");
			return 2;
		}
		const generated = generateWorkspaceSdk({
			actions: actionsArr,
			lang
		});
		const resolvedOutDir = node_path.default.resolve(defaultCwd, outDirRaw);
		const targetFile = node_path.default.join(resolvedOutDir, generated.fileName);
		if (parsed.bools.has("check")) {
			const exists = node_fs.default.existsSync(targetFile);
			const currentContent = exists ? node_fs.default.readFileSync(targetFile, "utf8") : "";
			const headerSha = exists ? extractGeneratedSdkDigestHeader(currentContent) : null;
			if (evaluateSdkCheckExitCode({
				fileExists: exists,
				digestMatches: headerSha === generated.catalogSha256,
				bytesMatch: currentContent === generated.content
			}) !== 0) {
				stderr(`SDK drift detected in ${targetFile} (expected sha256=${generated.catalogSha256}, found=${headerSha ?? "missing"}).\n`);
				return 1;
			}
			if (parsed.bools.has("json")) stdout(`${JSON.stringify({
				ok: true,
				checked: true,
				file: targetFile,
				lang,
				actionCount: generated.actionCount,
				catalogSha256: generated.catalogSha256
			}, null, 2)}\n`);
			else stdout(`SDK check passed: ${targetFile} (${generated.actionCount} actions, sha256=${generated.catalogSha256.slice(0, 12)}).\n`);
			return 0;
		}
		node_fs.default.mkdirSync(resolvedOutDir, { recursive: true });
		node_fs.default.writeFileSync(targetFile, generated.content, "utf8");
		if (parsed.bools.has("json")) stdout(`${JSON.stringify({
			ok: true,
			file: targetFile,
			lang,
			actionCount: generated.actionCount,
			catalogSha256: generated.catalogSha256
		}, null, 2)}\n`);
		else stdout(`Generated ${lang.toUpperCase()} Workspace SDK: ${targetFile} (${generated.actionCount} actions, sha256=${generated.catalogSha256.slice(0, 12)}).\n`);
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
