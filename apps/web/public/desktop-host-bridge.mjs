#!/usr/bin/env node
// Firm reason: 6 (Bundled standalone desktop-host-bridge daemon from strict TypeScript source, #14322).
import nodePath from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import fsp from "node:fs/promises";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import http from "node:http";
// src/standalone/desktop-host-bridge/bridge-types.ts
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var asObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
var errCode = (err) => isObj(err) && typeof err["code"] === "string" ? err["code"] : "";
var errStatus = (err) => isObj(err) && typeof err["status"] === "number" ? err["status"] : void 0;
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
/**
* Reusable prototype that implements `Pipeable.pipe`.
*
* **When to use**
*
* Use when classes or object prototypes can reuse this value when they need the
* standard pipe implementation backed by `pipeArguments`.
*
* @stability stable
* @category prototypes
* @since 3.15.0
*/
var Prototype$1 = { pipe() {
	return pipeArguments(this, arguments);
} };
/**
* Provides a base constructor whose instances implement the standard `Pipeable.pipe`
* method.
*
* **When to use**
*
* Use when you need to define a class that supports Effect-style method
* chaining through `.pipe(...)`.
*
* @stability stable
* @category constructors
* @since 3.15.0
*/
var Class$1 = /*#__PURE__*/ function() {
	function PipeableBase() {}
	PipeableBase.prototype = Prototype$1;
	return PipeableBase;
}();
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
* Returns `true` when called.
*
* **When to use**
*
* Use when you need a thunk that returns `true` on every invocation.
*
* **Example** (Returning true from a thunk)
*
* ```ts import.meta.vitest
* import { Function } from "effect"
*
* Function.constTrue() // => true
* ```
*
* @stability stable
* @category constants
* @since 2.0.0
*/
var constTrue = /*#__PURE__*/ constant(true);
/**
* Returns `false` when called.
*
* **When to use**
*
* Use when you need a thunk that returns `false` on every invocation.
*
* **Example** (Returning false from a thunk)
*
* ```ts import.meta.vitest
* import { Function } from "effect"
*
* Function.constFalse() // => false
* ```
*
* @stability stable
* @category constants
* @since 2.0.0
*/
var constFalse = /*#__PURE__*/ constant(false);
/**
* Returns `undefined` when called.
*
* **When to use**
*
* Use when you need a thunk that returns `undefined` on every invocation.
*
* **Example** (Returning undefined from a thunk)
*
* ```ts import.meta.vitest
* import { Function } from "effect"
*
* Function.constUndefined() // => undefined
* ```
*
* @stability stable
* @category constants
* @since 2.0.0
*/
var constUndefined = /*#__PURE__*/ constant(void 0);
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
var constVoid = constUndefined;
/**
* Creates a memoized function whose input is an object, caching results by
* object identity.
*
* **When to use**
*
* Use to reuse the result of a synchronous computation whose output is stable
* for a given object reference.
*
* **Details**
*
* Each memoized wrapper owns a private `WeakMap` keyed by object identity.
*
* **Gotchas**
*
* `undefined` is reserved to represent a cache miss and is therefore not
* supported as a return value.
*
* Structurally equal objects do not share cache entries. If the same object is
* mutated after its first call, later calls still return the cached result for
* that reference.
*
* @stability stable
* @category caching
* @since 4.0.0
*/
function memoize(f) {
	const cache = /* @__PURE__ */ new WeakMap();
	return (a) => {
		const cached = cache.get(a);
		if (cached !== void 0) return cached;
		const result = f(a);
		cache.set(a, result);
		return result;
	};
}
/**
* Creates a memoized idempotent object transformation that caches both inputs
* and their outputs by object identity.
*
* **When to use**
*
* Use when an object transformation is idempotent and its output can be safely
* reused as a fixed point.
*
* **Details**
*
* After computing an input, the returned function caches both the input and
* the output. Calling it with either reference returns the output without
* invoking the supplied function again.
*
* **Gotchas**
*
* The returned function treats each computed output as a fixed point. If
* applying the supplied function to an output would produce an observably
* different value, this memoization changes that behavior.
*
* @see {@link memoize} for memoizing functions without an idempotence requirement
* @stability stable
* @category caching
* @since 4.0.0
*/
function memoizeIdempotent(f) {
	const cache = /* @__PURE__ */ new WeakMap();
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
var random$1 = (self) => {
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
var number$1 = (n) => {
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
var string$1 = (str) => {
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
var mapSeed = /*#__PURE__*/ string$1("Map");
var setSeed = /*#__PURE__*/ string$1("Set");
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
* Checks whether a value is a `string`.
*
* **When to use**
*
* Use when you need a `Predicate` guard to narrow an `unknown` value to a
* string.
*
* **Details**
*
* Uses `typeof input === "string"`.
*
* **Example** (Guarding strings)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* const data: unknown = "hi"
*
* if (Predicate.isString(data)) {
*   data.toUpperCase() // => "HI"
* }
* ```
*
* @see {@link isNumber}
* @see {@link isBoolean}
* @see {@link Refinement}
* @stability stable
* @category guards
* @since 2.0.0
*/
function isString$1(input) {
	return typeof input === "string";
}
/**
* Checks whether a value is a `number`.
*
* **When to use**
*
* Use when you need a `Predicate` guard to narrow an `unknown` value to a
* number.
*
* **Details**
*
* Uses `typeof input === "number"` and does not exclude `NaN` or `Infinity`.
*
* **Example** (Guarding numbers)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* const data: unknown = 42
*
* if (Predicate.isNumber(data)) {
*   data + 1 // => 43
* }
* ```
*
* @see {@link isBigInt}
* @see {@link isString}
* @stability stable
* @category guards
* @since 2.0.0
*/
function isNumber(input) {
	return typeof input === "number";
}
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
* Type guard that always returns `true`.
*
* **When to use**
*
* Use when you need a `Predicate` that always accepts, e.g. as a placeholder.
*
* **Example** (Matching every value)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* Predicate.isUnknown(123) // => true
* ```
*
* @see {@link isNever}
* @stability stable
* @category guards
* @since 2.0.0
*/
function isUnknown(_) {
	return true;
}
/**
* Checks whether a value is an `object` in the JavaScript sense (objects, arrays, functions).
*
* **When to use**
*
* Use when you need a `Predicate` guard that accepts arrays and functions as
* well as objects.
*
* **Details**
*
* Returns `true` for arrays and functions, and `false` for `null`.
*
* **Example** (Checking object keywords)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* Predicate.isObjectKeyword(() => 1) // => true
* Predicate.isObjectKeyword(null) // => false
* ```
*
* @see {@link isObject}
* @see {@link isObjectOrArray}
* @stability stable
* @category guards
* @since 4.0.0
*/
function isObjectKeyword(input) {
	return typeof input === "object" && input !== null || isFunction(input);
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
/**
* Checks whether a value has a `_tag` property equal to the given tag.
*
* **When to use**
*
* Use when you model tagged unions with a `_tag` field and want a quick
* `Predicate` guard for tagged values.
*
* **Details**
*
* Uses `hasProperty` and strict equality on `_tag`.
*
* **Example** (Guarding tagged values)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* const isOk = Predicate.isTagged("Ok")
*
* isOk({ _tag: "Ok", value: 1 }) // => true
* ```
*
* @see {@link hasProperty}
* @stability stable
* @category guards
* @since 2.0.0
*/
var isTagged = /*#__PURE__*/ dual(2, (self, tag) => hasProperty(self, "_tag") && self["_tag"] === tag);
/**
* Checks whether a value is iterable.
*
* **When to use**
*
* Use when you need a `Predicate` guard before iterating an unknown value.
*
* **Details**
*
* Accepts strings as iterable and uses `hasProperty` for `Symbol.iterator`.
*
* **Example** (Guarding iterables)
*
* ```ts import.meta.vitest
* import { Predicate } from "effect"
*
* const data: unknown = [1, 2, 3]
*
* Predicate.isIterable(data) // => true
* ```
*
* @see {@link isSet}
* @see {@link isMap}
* @stability stable
* @category guards
* @since 2.0.0
*/
function isIterable(input) {
	return hasProperty(input, Symbol.iterator) || isString$1(input);
}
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
function redact$2(u) {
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
function format$1(input, options) {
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
* Formats an array of property keys as a bracket-notation path string.
*
* @internal
*/
function formatPath(path) {
	return path.map((key) => `[${formatPropertyKey(key)}]`).join("");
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
/**
* Stringifies a value to JSON safely, silently dropping circular references.
*
* **When to use**
*
* Use when you need valid JSON output, unlike `format`, and the input may
* contain circular references that should be silently omitted rather than
* throwing a `TypeError`.
*
* **Details**
*
* Uses `JSON.stringify` internally with a replacer that tracks the current
* object ancestry. Circular references are replaced with `undefined`, which
* omits them from object output. `Redactable` values are automatically redacted
* before serialization. `BigInt` values are stringified with an `n` suffix.
* `Error` instances without a `toJSON` property include their enumerable
* properties plus `name` and `message`. Errors with `toJSON` keep their custom
* representation. Other values follow standard `JSON.stringify` behavior. The
* `space` parameter controls indentation and defaults to `0`.
*
* **Gotchas**
*
* When the root input is `undefined`, a symbol, or a function, `formatJson`
* returns `"null"` instead of the `undefined` returned by `JSON.stringify`.
* Nested values retain standard `JSON.stringify` behavior.
*
* **Example** (Formatting compact JSON)
*
* ```ts import.meta.vitest
* import { Formatter } from "effect"
*
* Formatter.formatJson({ name: "Alice", age: 30 }) // => "{\"name\":\"Alice\",\"age\":30}"
* ```
*
* **Example** (Handling circular references)
*
* ```ts import.meta.vitest
* import { Formatter } from "effect"
*
* const obj: any = { name: "test" }
* obj.self = obj
* Formatter.formatJson(obj) // => "{\"name\":\"test\"}"
* ```
*
* **Example** (Pretty-printed JSON)
*
* ```ts import.meta.vitest
* import { Formatter } from "effect"
*
* const output = Formatter.formatJson({ name: "Alice", age: 30 }, { space: 2 })
* output // => "{\n  \"name\": \"Alice\",\n  \"age\": 30\n}"
* ```
*
* @see {@link format}
* @see {@link Formatter}
* @stability stable
* @category serialization
* @since 4.0.0
*/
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
		(sources ??= /* @__PURE__ */ new WeakMap()).set(view, current);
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
/**
* Controls how values appear in logs and debugging output.
*
* Effect data types use `Inspectable` to provide stable string, JSON, and
* Node.js inspection output. This keeps custom values readable in logs, REPLs,
* test failures, and diagnostics. This module defines the Node inspect symbol,
* the `Inspectable` interface, safe conversion helpers, and shared prototype or
* class implementations for custom values.
*
* @stability stable
* @since 2.0.0
*/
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
		input = redact$2(input);
		if (hasProperty(input, "toJSON") && isFunction(input["toJSON"]) && input["toJSON"].length === 0) return input.toJSON();
		else if (Array.isArray(input)) return input.map(toJson);
		return input;
	} catch {
		return "[toJSON threw]";
	}
};
/**
* Converts an unknown value to a string for diagnostics.
*
* **When to use**
*
* Use to produce a diagnostic string from a value whose runtime type is unknown.
*
* **Details**
*
* Strings are returned unchanged. Objects are formatted as JSON using the
* provided whitespace setting when possible, and values that cannot be
* formatted are converted with `String`.
*
* @stability stable
* @category converting
* @since 2.0.0
*/
var toStringUnknown = (u, whitespace = 2) => {
	if (typeof u === "string") return u;
	try {
		return typeof u === "object" ? formatJson(u, { space: whitespace }) : format$1(u, { space: whitespace });
	} catch {
		return String(u);
	}
};
/**
* A base prototype object that implements the {@link Inspectable} interface.
*
* **When to use**
*
* Use as a prototype for plain objects that should share standard inspectable behavior.
*
* **Details**
*
* This object provides default implementations for the {@link Inspectable} methods.
* It can be used as a prototype for objects that want to be inspectable,
* or as a mixin to add inspection capabilities to existing objects.
*
* **Example** (Using the base inspectable prototype)
*
* ```ts import.meta.vitest
* import { Inspectable } from "effect"
*
* // Use as prototype
* const myObject = Object.create(Inspectable.BaseProto)
* myObject.name = "example"
* myObject.value = 42
*
* myObject.toString() // => "\"[toJSON threw]\""
*
* // Or extend in a constructor
* function MyClass(this: any, name: string) {
*   this.name = name
* }
* MyClass.prototype = Object.create(Inspectable.BaseProto)
* MyClass.prototype.constructor = MyClass
* ```
*
* @stability stable
* @category prototypes
* @since 2.0.0
*/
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
		return format$1(this.toJSON(), {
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
var isEffect$1 = (u) => hasProperty$1(u, EffectTypeId);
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
/** @internal */
var causeFromReasons = (reasons) => new CauseImpl(reasons);
var dedupeReasons = (self, that) => {
	const buckets = /* @__PURE__ */ new Map();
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
var causeEmpty = /*#__PURE__*/ new CauseImpl([]);
/** @internal */
var causeFail = (error) => new CauseImpl([new Fail(error)]);
/** @internal */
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
var isFailReason$1 = (self) => self._tag === "Fail";
/** @internal */
var isDieReason$1 = (self) => self._tag === "Die";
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
var withFiber$1 = /*#__PURE__*/ makePrimitive({
	op: "WithFiber",
	[evaluate](fiber) {
		return this[args](fiber);
	}
});
/**
* Accesses the current fiber to compute a value without a separate `succeed`
* operation.
*
* @internal
*/
var withFiberSucceed = /*#__PURE__*/ makePrimitive({
	op: "WithFiberSucceed",
	[evaluate](fiber) {
		const value = this[args](fiber);
		const cont = fiber.getCont(contA);
		return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value));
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
var isDone$1 = (u) => hasProperty$1(u, DoneTypeId);
var DoneVoid = {
	[DoneTypeId]: DoneTypeId,
	_tag: "Done",
	value: void 0
};
/** @internal */
var Done = (value) => {
	if (value === void 0) return DoneVoid;
	return {
		[DoneTypeId]: DoneTypeId,
		_tag: "Done",
		value
	};
};
var doneVoid = /*#__PURE__*/ exitFail(DoneVoid);
/** @internal */
var done$2 = (value) => {
	if (value === void 0) return doneVoid;
	return exitFail(Done(value));
};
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
var TypeId$28 = "~effect/Option";
var CommonProto$1 = {
	[TypeId$28]: { _A: (_) => _ },
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SomeProto = /*#__PURE__*/ Object.defineProperty(/*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto$1), {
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
var NoneHash = /*#__PURE__*/ hash("None");
var NoneProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto$1), {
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
/** @internal */
var isOption = (input) => hasProperty(input, TypeId$28);
/** @internal */
var isNone$1 = (fa) => fa._tag === "None";
/** @internal */
var isSome$1 = (fa) => fa._tag === "Some";
/** @internal */
var none$1 = /*#__PURE__*/ Object.create(NoneProto);
/** @internal */
var SomeImpl = function(value) {
	this.value = value;
};
SomeImpl.prototype = SomeProto;
/** @internal */
var some$1 = (value) => new SomeImpl(value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/result.js
var TypeId$27 = "~effect/Result";
var CommonProto = {
	[TypeId$27]: {
		/* v8 ignore next 2 */
		_A: (_) => _,
		_E: (_) => _
	},
	...PipeInspectableProto,
	[Symbol.iterator]() {
		return new SingleShotGen(this);
	}
};
var SuccessProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto), {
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
var FailureProto = /*#__PURE__*/ Object.assign(/*#__PURE__*/ Object.create(CommonProto), {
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
/** @internal */
var isResult = (input) => hasProperty(input, TypeId$27);
/** @internal */
var isFailure$2 = (result) => result._tag === "Failure";
/** @internal */
var isSuccess$2 = (result) => result._tag === "Success";
/** @internal */
var FailureImpl = function(failure) {
	this.failure = failure;
};
FailureImpl.prototype = FailureProto;
/** @internal */
var fail$8 = (failure) => new FailureImpl(failure);
/** @internal */
var SuccessImpl = function(success) {
	this.success = success;
};
SuccessImpl.prototype = SuccessProto;
/** @internal */
var succeed$6 = (success) => new SuccessImpl(success);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Order.js
/**
* Defines comparison functions for ordered values.
*
* An `Order<A>` compares two `A` values and returns whether the first is less
* than, equal to, or greater than the second. Orders are used for sorting,
* choosing minimum or maximum values, checking ranges, and building ordered data
* structures. This module includes built-in orders, constructors for custom
* orders, tools for reversing and combining comparisons, tuple and struct
* helpers, comparison predicates, clamping, and reducer support.
*
* @stability stable
* @since 2.0.0
*/
/**
* Creates a new `Order` instance from a comparison function.
*
* **When to use**
*
* Use when you need a sorting rule not covered by the built-in orders or input
* mapping helpers, and you can provide a total comparison.
*
* **Details**
*
* Uses reference equality (`===`) as a shortcut: if `self === that`, it returns
* `0` without calling the comparison function. The comparison function should
* return `-1`, `0`, or `1`, and the returned order satisfies total ordering
* laws when the comparison function does.
*
* **Example** (Creating an Order)
*
* ```ts import.meta.vitest
* import { Order } from "effect"
*
* const byAge = Order.make<{ name: string; age: number }>((self, that) => {
*   if (self.age < that.age) return -1
*   if (self.age > that.age) return 1
*   return 0
* })
*
* byAge({ name: "Alice", age: 30 }, { name: "Bob", age: 25 }) // => 1
* byAge({ name: "Alice", age: 25 }, { name: "Bob", age: 30 }) // => -1
* ```
*
* @see {@link mapInput} to transform an order by mapping the input type
* @see {@link combine} to combine multiple orders
* @stability stable
* @category constructors
* @since 2.0.0
*/
function make$19(compare) {
	return (self, that) => self === that ? 0 : compare(self, that);
}
/**
* Order instance for strings that compares them lexicographically using JavaScript's `<` operator.
*
* **When to use**
*
* Use when you need lexicographic string ordering.
*
* **Details**
*
* Uses lexicographic dictionary ordering. The empty string is less than any
* non-empty string, and comparisons are case-sensitive.
*
* **Example** (Ordering strings)
*
* ```ts import.meta.vitest
* import { Order } from "effect"
*
* Order.String("apple", "banana") // => -1
* Order.String("banana", "apple") // => 1
* Order.String("apple", "apple") // => 0
* ```
*
* @see {@link mapInput} to compare objects by a string property
* @see {@link Struct} to combine with other orders for struct comparison
* @stability stable
* @category instances
* @since 4.0.0
*/
var String$6 = /*#__PURE__*/ make$19((self, that) => self < that ? -1 : 1);
/**
* Order instance for numbers that compares them numerically.
*
* **When to use**
*
* Use when you need numeric ordering for numbers.
*
* **Details**
*
* `0` is considered equal to `-0`. All `NaN` values are considered equal to
* each other, and any `NaN` is considered less than any non-`NaN` number. All
* other values use standard numeric comparison.
*
* **Example** (Ordering numbers)
*
* ```ts import.meta.vitest
* import { Order } from "effect"
*
* Order.Number(1, 1) // => 0
* Order.Number(1, 2) // => -1
* Order.Number(2, 1) // => 1
*
* Order.Number(0, -0) // => 0
* Order.Number(NaN, 1) // => -1
* ```
*
* @see {@link mapInput} to compare objects by a number property
* @see {@link BigInt} for bigint comparisons
* @stability stable
* @category instances
* @since 4.0.0
*/
var Number$4 = /*#__PURE__*/ make$19((self, that) => {
	if (globalThis.Number.isNaN(self) && globalThis.Number.isNaN(that)) return 0;
	if (globalThis.Number.isNaN(self)) return -1;
	if (globalThis.Number.isNaN(that)) return 1;
	return self < that ? -1 : 1;
});
/**
* Transforms an `Order` on type `A` into an `Order` on type `B` by providing a function that
* maps values of type `B` to values of type `A`.
*
* **When to use**
*
* Use when you need to adapt an `Order` to compare a larger value by one
* derived property.
*
* **Details**
*
* Applies the mapping function to both values before comparison. The mapping
* function should be pure and not have side effects so the ordering properties
* of the original order are preserved.
*
* **Example** (Mapping Input)
*
* ```ts import.meta.vitest
* import { Order } from "effect"
*
* const byLength = Order.mapInput(Order.Number, (s: string) => s.length)
*
* byLength("a", "bb") // => -1
* byLength("bb", "a") // => 1
* byLength("aa", "bb") // => 0
* ```
*
* @see {@link combine} to combine mapped orders for multi-criteria comparison
* @see {@link Struct} to create orders for structs with multiple fields
* @stability stable
* @category mapping
* @since 2.0.0
*/
var mapInput = /*#__PURE__*/ dual(2, (self, f) => make$19((b1, b2) => self(f(b1), f(b2))));
/**
* Checks whether one value is strictly greater than another according to the given order.
*
* **When to use**
*
* Use when you need a boolean greater-than predicate using an `Order`.
*
* **Details**
*
* Returns `true` if the order returns `1`, meaning the first value is greater
* than the second. Equal or lesser values return `false`.
*
* **Example** (Checking greater-than comparisons)
*
* ```ts import.meta.vitest
* import { Order } from "effect"
*
* const isGreaterThanNumber = Order.isGreaterThan(Order.Number)
*
* isGreaterThanNumber(2, 1) // => true
* isGreaterThanNumber(1, 2) // => false
* isGreaterThanNumber(1, 1) // => false
* ```
*
* @see {@link isGreaterThanOrEqualTo} for non-strict greater than or equal
* @see {@link isLessThan} for strict less than
* @stability stable
* @category predicates
* @since 4.0.0
*/
var isGreaterThan$1 = (O) => dual(2, (self, that) => O(self, that) === 1);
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
/**
* Checks whether an `Option` is `None` (absent).
*
* **When to use**
*
* Use when you need to branch on an absent `Option` before accessing `.value`.
*
* **Details**
*
* - Acts as a type guard, narrowing to `None<A>`
*
* **Example** (Checking for None)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* Option.isNone(Option.some(1)) // => false
* Option.isNone(Option.none()) // => true
* ```
*
* @see {@link isSome} for the opposite check.
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isNone = isNone$1;
/**
* Checks whether an `Option` contains a value (`Some`).
*
* **When to use**
*
* Use when you need to branch on a present `Option` before accessing `.value`.
*
* **Details**
*
* - Acts as a type guard, narrowing to `Some<A>`
*
* **Example** (Checking for Some)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* Option.isSome(Option.some(1)) // => true
* Option.isSome(Option.none()) // => false
* ```
*
* @see {@link isNone} for the opposite check.
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isSome = isSome$1;
/**
* Extracts the value from a `Some`, or evaluates a fallback thunk on `None`.
*
* **When to use**
*
* Use when providing a default value for an absent `Option`
* - Unwrapping with lazy evaluation of the fallback
*
* **Details**
*
* - `Some` → returns the inner value
* - `None` → calls `onNone()` and returns its result
* - `onNone` is only called when needed (lazy)
*
* **Example** (Unwrapping with a fallback)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* Option.some(1).pipe(Option.getOrElse(() => 0)) // => 1
* Option.none().pipe(Option.getOrElse(() => 0)) // => 0
* ```
*
* @see {@link getOrNull} to fall back to `null`
* @see {@link getOrUndefined} to fall back to `undefined`
* @see {@link getOrThrow} to throw on `None`
*
* @stability stable
* @category getters
* @since 2.0.0
*/
var getOrElse = /*#__PURE__*/ dual(2, (self, onNone) => isNone(self) ? onNone() : self.value);
/**
* Extracts the value from a `Some`, or returns `undefined` for `None`.
*
* **When to use**
*
* Use when you need to pass absent `Option` values to APIs that expect
* `undefined`.
*
* **Details**
*
* - `Some` → the inner value
* - `None` → `undefined`
*
* **Example** (Unwrapping to undefined)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* Option.getOrUndefined(Option.some(1)) // => 1
* Option.getOrUndefined(Option.none()) // => undefined
* ```
*
* @see {@link getOrNull} to return `null` instead
* @see {@link getOrElse} for a custom fallback
*
* @stability stable
* @category getters
* @since 2.0.0
*/
var getOrUndefined$1 = /*#__PURE__*/ getOrElse(constUndefined);
/**
* Applies a function that returns an `Option` to the value of a `Some`,
* flattening the result. Returns `None` if the input is `None`.
*
* **When to use**
*
* Use when you need to chain dependent `Option` computations where each step
* may return `None`.
*
* **Details**
*
* - `Some` → applies `f` to the value and returns its `Option` result
* - `None` → returns `None` without calling `f`
* - Equivalent to `map` followed by {@link flatten}
*
* **Example** (Chaining optional lookups)
*
* ```ts import.meta.vitest
* import { Option } from "effect"
*
* interface User {
*   readonly name: string
*   readonly address: Option.Option<{ readonly street: Option.Option<string> }>
* }
*
* const user: User = {
*   name: "John",
*   address: Option.some({ street: Option.some("123 Main St") })
* }
*
* user.address.pipe(
*   Option.flatMap((addr) => addr.street)
* ) // => Option.some("123 Main St")
* ```
*
* @see {@link map} when `f` returns a plain value
* @see {@link andThen} for a more flexible variant
* @see {@link flatten} to unwrap a nested `Option<Option<A>>`
*
* @stability stable
* @category sequencing
* @since 2.0.0
*/
var flatMap$3 = /*#__PURE__*/ dual(2, (self, f) => isNone(self) ? none() : f(self.value));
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
		return make$18(this, self);
	},
	use(f) {
		return withFiber$1((fiber) => f(get$1(fiber.context, this)));
	},
	useSync(f) {
		return withFiber$1((fiber) => exitSucceed(f(get$1(fiber.context, this))));
	}
});
var ReferenceTypeId = "~effect/Context/Reference";
var TypeId$26 = "~effect/Context";
var FlattenAfterBaseHits = 8;
var makeFlat = (cacheRoot, base, maxDepth) => {
	const self = Object.create(Proto$8);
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
var makeUnsafe$5 = (mapUnsafe, options) => {
	const maxDepth = options?.maxDepth;
	return makeFlat(void 0, mapUnsafe, Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8);
};
var Proto$8 = {
	get mapUnsafe() {
		return this.base;
	},
	...PipeInspectableProto,
	[TypeId$26]: { _Services: identity },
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
var OverlayProto = /*#__PURE__*/ Object.create(Proto$8, { mapUnsafe: {
	get() {
		return flatten(this);
	},
	enumerable: true,
	configurable: true
} });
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
var isContext = (u) => hasProperty$1(u, TypeId$26);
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
var empty$4 = () => emptyContext;
var emptyContext = /*#__PURE__*/ makeUnsafe$5(/*#__PURE__*/ new Map());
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
var make$18 = (key, service) => makeUnsafe$5(/* @__PURE__ */ new Map([[key.key, service]]));
/**
* Adds a service to a given `Context`.
*
* **When to use**
*
* Use when you need to store a known service value in a `Context`.
*
* **Details**
*
* If the context already contains the same service key, the new service
* replaces the previous one.
*
* **Example** (Adding a service to a context)
*
* ```ts import.meta.vitest
* import { Context, pipe } from "effect"
*
* const Port = Context.Service<{ PORT: number }>("Port")
* const Timeout = Context.Service<{ TIMEOUT: number }>("Timeout")
*
* const someContext = Context.make(Port, { PORT: 8080 })
*
* const context = pipe(
*   someContext,
*   Context.add(Timeout, { TIMEOUT: 5000 })
* )
*
* const values = [Context.get(context, Port).PORT, Context.get(context, Timeout).TIMEOUT]
* values // => [8080, 5000]
* ```
*
* @see {@link addOrOmit} for adding or removing a service from an `Option`
*
* @stability stable
* @category combining
* @since 2.0.0
*/
var add = /*#__PURE__*/ dual(3, (self, key, service) => addUnsafe(self, key.key, service));
/**
* Adds a service by key to a given `Context` using a string key.
*
* @stability stable
* @category combining
* @since 4.0.0
*/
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
/**
* Returns the service currently stored for a key, or `undefined` when the key
* is absent.
*
* **When to use**
*
* Use when you need to read the service stored for a key without resolving
* `Context.Reference` defaults.
*
* **Gotchas**
*
* This is a raw lookup and does not resolve default values for
* `Context.Reference` keys.
*
* @see {@link getOption} for a reference-aware optional lookup
*
* @stability stable
* @category getters
* @since 4.0.0
*/
var getOrUndefined = /*#__PURE__*/ dual(2, (self, key) => getOrUndefinedUnsafe(self, key.key));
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
var get$1 = /* @__PURE__ */ dual(2, (self, service) => {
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
* Merges two `Context`s into one.
*
* **When to use**
*
* Use when you need to combine two contexts.
*
* **Details**
*
* When both contexts contain the same service key, the service from `that`
* overrides the service from `self`.
*
* The result shares the map underlying `self` when the overlays of `self` and
* the services of `that` together have at most `maxDepth` distinct keys (see
* {@link makeUnsafe}) and none of those keys is in that map. Otherwise `self`
* is copied, so a replaced service is not kept alive.
*
* **Example** (Merging two contexts)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* const Port = Context.Service<{ PORT: number }>("Port")
* const Timeout = Context.Service<{ TIMEOUT: number }>("Timeout")
*
* const firstContext = Context.make(Port, { PORT: 8080 })
* const secondContext = Context.make(Timeout, { TIMEOUT: 5000 })
*
* const context = Context.merge(firstContext, secondContext)
*
* const values = [Context.get(context, Port).PORT, Context.get(context, Timeout).TIMEOUT]
* values // => [8080, 5000]
* ```
*
* @see {@link mergeAll} for merging more than two contexts at once
*
* @stability stable
* @category combining
* @since 2.0.0
*/
var merge = /*#__PURE__*/ dual(2, (self, that) => {
	const impl = self;
	if (impl.overlay === void 0 && impl.base.size === 0) return that;
	const right = that.mapUnsafe;
	if (right.size === 0) return self;
	let cacheRoot = isContext(impl.cacheRoot) ? void 0 : impl.cacheRoot;
	right.forEach((_, key) => {
		if (fiberCachedKeys.has(key)) cacheRoot = void 0;
	});
	if (right.size <= impl.maxDepth) {
		const entries = /* @__PURE__ */ new Map();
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
	return makeUnsafe$5(map);
};
/**
* Creates a context key with a default value.
*
* **When to use**
*
* Use when you need to define a context key with a lazily computed default
* value.
*
* **Details**
*
* `Context.Reference` allows you to create a key that can hold a value. You
* can provide a default value for the service, which will automatically be used
* when the context is accessed, or override it with a custom implementation
* when needed. The default value is computed lazily and cached on the
* reference.
*
* **Example** (Creating references with default values)
*
* ```ts import.meta.vitest
* import { Context } from "effect"
*
* // Create a reference with a default value
* const messages: Array<string> = []
* const LoggerRef = Context.Reference("Logger", {
*   defaultValue: () => ({ log: (msg: string) => messages.push(`Default: ${msg}`) })
* })
*
* // The reference provides the default value when accessed from an empty context
* const context = Context.empty()
* const logger = Context.get(context, LoggerRef)
*
* // You can also override the default value
* const customContext = Context.make(LoggerRef, {
*   log: (msg: string) => messages.push(`Custom: ${msg}`)
* })
* const customLogger = Context.get(customContext, LoggerRef)
* logger.log("default")
* customLogger.log("message")
* messages // => ["Default: default", "Custom: message"]
* ```
*
* @see {@link Service} for required services without default values
*
* @stability stable
* @category services
* @since 3.11.0
*/
var Reference = Service;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/array.js
/**
* @since 2.0.0
*/
/** @internal */
var isArrayNonEmpty$1 = (self) => self.length > 0;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Result.js
/**
* Creates a `Result` holding a `Success` value.
*
* **Details**
*
* - Use when you have a value and want to lift it into the `Result` type
* - The error type `E` defaults to `never`
*
* **Example** (Wrapping a value)
*
* ```ts import.meta.vitest
* import { Result } from "effect"
*
* Result.succeed(42) // => Result.succeed(42)
* ```
*
* @see {@link fail} to create a Failure
* @see {@link void_ void} for a pre-built `Success<void>`
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var succeed$5 = succeed$6;
/**
* Creates a `Result` holding a `Failure` value.
*
* **When to use**
*
* Use to represent a failed `Result` with a typed failure value.
*
* **Details**
*
* - The success type `A` defaults to `never`
*
* **Example** (Creating a failure)
*
* ```ts import.meta.vitest
* import { Result } from "effect"
*
* Result.fail("Something went wrong") // => Result.fail("Something went wrong")
* ```
*
* @see {@link succeed} to create a Success
* @see {@link mapError} to transform the error
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fail$7 = fail$8;
/**
* Checks whether a `Result` is a `Failure`.
*
* **When to use**
*
* Use to narrow a known `Result` to the `Failure` variant.
*
* **Details**
*
* - Acts as a TypeScript type guard, narrowing to `Failure<A, E>`
* - After narrowing, you can access `.failure` to read the error value
*
* **Example** (Narrowing to failure)
*
* ```ts import.meta.vitest
* import { Result } from "effect"
*
* const result = Result.fail("oops")
*
* if (Result.isFailure(result)) {
*   result.failure // => "oops"
* }
* ```
*
* @see {@link isSuccess} for the opposite check
* @see {@link isResult} to check if a value is any Result
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isFailure$1 = isFailure$2;
/**
* Checks whether a `Result` is a `Success`.
*
* **When to use**
*
* Use to narrow a known `Result` to the `Success` variant.
*
* **Details**
*
* - Acts as a TypeScript type guard, narrowing to `Success<A, E>`
* - After narrowing, you can access `.success` to read the value
*
* **Example** (Narrowing to success)
*
* ```ts import.meta.vitest
* import { Result } from "effect"
*
* const result = Result.succeed(42)
*
* if (Result.isSuccess(result)) {
*   result.success // => 42
* }
* ```
*
* @see {@link isFailure} for the opposite check
* @see {@link isResult} to check if a value is any Result
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isSuccess$1 = isSuccess$2;
/**
* Transforms the success channel of a `Result`, leaving the failure channel unchanged.
*
* **When to use**
*
* Use to apply a transformation to the success value of a `Result` while
* preserving any existing failure.
*
* **Details**
*
* - If the result is a `Success`, applies `f` to the value and returns a new `Success`
* - If the result is a `Failure`, returns it as-is
* - Use {@link flatMap} if `f` returns a `Result` (to avoid nested Results)
*
* **Example** (Doubling the success value)
*
* ```ts import.meta.vitest
* import { pipe, Result } from "effect"
*
* pipe(
*   Result.succeed(3),
*   Result.map((n) => n * 2)
* ) // => Result.succeed(6)
* ```
*
* @see {@link mapError} to transform only the error value
* @see {@link mapBoth} to transform both channels
* @see {@link flatMap} when `f` returns a `Result`
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var map$5 = /*#__PURE__*/ dual(2, (self, f) => isSuccess$1(self) ? succeed$5(f(self.success)) : self);
/**
* Folds a `Result` into a single value by applying one of two functions.
*
* **When to use**
*
* Use when a `Result`'s success and failure branches should be collapsed into
* one plain output type.
*
* **Details**
*
* - Applies `onSuccess` if the result is a `Success`
* - Applies `onFailure` if the result is a `Failure`
* - Both branches must return the same type (or a common supertype)
*
* **Example** (Folding to a string)
*
* ```ts import.meta.vitest
* import { pipe, Result } from "effect"
*
* const format = Result.match({
*   onSuccess: (n: number) => `Got ${n}`,
*   onFailure: (e: string) => `Err: ${e}`
* })
*
* format(Result.succeed(42)) // => "Got 42"
*
* format(Result.fail("timeout")) // => "Err: timeout"
* ```
*
* @see {@link merge} to extract `A | E` without mapping
* @see {@link getOrElse} to unwrap only the success with a fallback
*
* @stability stable
* @category pattern matching
* @since 2.0.0
*/
var match$2 = /*#__PURE__*/ dual(2, (self, { onFailure, onSuccess }) => isFailure$1(self) ? onFailure(self.failure) : onSuccess(self.success));
/**
* Collects a structure of `Result`s into a single `Result` of collected values.
*
* **When to use**
*
* Use to collect independent `Result` values into one `Result` while preserving
* the original structure.
*
* **Details**
*
* Accepts:
* - A tuple/array: returns `Result` with a tuple/array of success values
* - A struct (record): returns `Result` with a struct of success values
* - An iterable: returns `Result` with an array of success values
*
* Short-circuits on the first `Failure` encountered; later elements are not inspected.
* Struct inputs use own enumerable string and symbol properties.
* Non-enumerable and inherited properties are ignored.
*
* **Example** (Collecting a tuple and a struct)
*
* ```ts import.meta.vitest
* import { Result } from "effect"
*
* // Tuple
* Result.all([Result.succeed(1), Result.succeed("two")]) // => Result.succeed([1, "two"])
*
* // Struct
* Result.all({ x: Result.succeed(1), y: Result.fail("err") }) // => Result.fail("err")
* ```
*
* @see {@link flatMap} for chaining two Results sequentially
* @see {@link gen} for generator-based composition of multiple Results
*
* @stability stable
* @category sequencing
* @since 2.0.0
*/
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
/**
* Creates an empty iterable that yields no elements.
*
* **When to use**
*
* Use when you need an empty iterable as a typed "no data" value or a base
* case for iterable operations.
*
* **Example** (Creating an empty iterable)
*
* ```ts import.meta.vitest
* import { Iterable } from "effect"
*
* Array.from(Iterable.empty<string>()) // => []
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var empty$3 = () => constEmpty;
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
var fromIterable$1 = (collection) => Array$1.isArray(collection) ? collection : Array$1.from(collection);
Array$1.isArray;
/**
* Checks whether a mutable `Array` is non-empty, narrowing the type to
* `NonEmptyArray`.
*
* **When to use**
*
* Use when you need the narrowed value to remain a mutable `Array` after proving
* it has at least one element.
*
* **Example** (Checking for a non-empty array)
*
* ```ts import.meta.vitest
* import { Array } from "effect"
*
* Array.isArrayNonEmpty([]) // => false
* Array.isArrayNonEmpty([1, 2, 3]) // => true
* ```
*
* @see {@link isReadonlyArrayNonEmpty} — readonly variant
* @see {@link isArrayEmpty} — opposite check
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isArrayNonEmpty = isArrayNonEmpty$1;
/**
* Checks whether a `ReadonlyArray` is non-empty, narrowing the type to
* `NonEmptyReadonlyArray`.
*
* **When to use**
*
* Use when you need to prove a readonly array has at least one element without
* requiring mutable array methods afterward.
*
* **Example** (Checking for a non-empty readonly array)
*
* ```ts import.meta.vitest
* import { Array } from "effect"
*
* Array.isReadonlyArrayNonEmpty([]) // => false
* Array.isReadonlyArrayNonEmpty([1, 2, 3]) // => true
* ```
*
* @see {@link isArrayNonEmpty} — mutable variant
* @see {@link isReadonlyArrayEmpty} — opposite check
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isReadonlyArrayNonEmpty = isArrayNonEmpty$1;
/**
* Checks whether a string represents a JavaScript array index: a non-negative
* integer below `2 ** 32 - 1`, written without leading zeroes, a sign, or
* exponent notation.
*
* @internal
*/
function isCanonicalArrayIndex(key) {
	const index = Number(key);
	return String(index) === key && Number.isInteger(index) && index >= 0 && index < 2 ** 32 - 1;
}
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
var empty$2 = () => [];
/**
* Transforms each element using a function, returning a new array.
*
* **When to use**
*
* Use to transform each element independently while preserving the array shape.
*
* **Details**
*
* The function receives `(element, index)`. The return type preserves
* `NonEmptyArray`.
*
* **Example** (Doubling values)
*
* ```ts import.meta.vitest
* import { Array } from "effect"
*
* Array.map([1, 2, 3], (x) => x * 2) // => [2, 4, 6]
* ```
*
* @see {@link flatMap} — map and flatten
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var map$4 = /*#__PURE__*/ dual(2, (self, f) => self.map(f));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Duration.js
var TypeId$25 = "~effect/Duration";
var bigint0$3 = /*#__PURE__*/ BigInt(0);
var bigint1$2 = /*#__PURE__*/ BigInt(1);
var bigint2 = /*#__PURE__*/ BigInt(2);
var bigint10$1 = /*#__PURE__*/ BigInt(10);
var bigint1e3 = /*#__PURE__*/ BigInt(1e3);
var bigint1e6 = /*#__PURE__*/ BigInt(1e6);
var bigint1e9 = /*#__PURE__*/ BigInt(1e9);
var bigintNanosPerMinute = /*#__PURE__*/ BigInt(6e10);
var bigintNanosPerHour = /*#__PURE__*/ BigInt(36e11);
var bigintNanosPerDay = /*#__PURE__*/ BigInt(864e11);
var bigintNanosPerWeek = /*#__PURE__*/ BigInt(6048e11);
var roundTiesAwayFromZero = (input) => BigInt(Math.sign(input) * Math.round(Math.abs(input)));
var roundMillisToNanos = (millis) => Number.isInteger(millis) ? BigInt(millis) * bigint1e6 : roundTiesAwayFromZero(millis * 1e6);
var fromNanosNumber = (nanos) => make$17(Number.isFinite(nanos) ? roundTiesAwayFromZero(nanos) : nanos);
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
	if (!Number.isFinite(millis)) return make$17(millis);
	const nanos = parseNanos(input, BigInt(scale) * bigint1e6);
	return make$17(Number.isInteger(millis) && BigInt(millis) * bigint1e6 === nanos ? millis : nanos);
};
var DURATION_REGEXP = /^(-?\d+(?:\.\d+)?)\s+(nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?)$/;
/**
* Decodes a `Duration.Input` into a `Duration`.
*
* **When to use**
*
* Use when the input has already been validated or comes from a trusted source
* and throwing is acceptable for invalid duration syntax.
*
* **Gotchas**
*
* If the input is not a valid `Duration.Input`, it throws an error.
*
* **Example** (Decoding duration inputs)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.fromInputUnsafe(1000) // => Duration.millis(1000)
* Duration.fromInputUnsafe("5 seconds") // => Duration.seconds(5)
* Duration.fromInputUnsafe("Infinity") // => Duration.infinity
* Duration.fromInputUnsafe([2, 500_000_000]) // => Duration.nanos(2_500_000_000n)
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
			if (TypeId$25 in input) return input;
			if (Array.isArray(input)) {
				if (input.length !== 2 || !input.every(isNumber)) return invalid$2(input);
				if (Number.isNaN(input[0]) || Number.isNaN(input[1])) return zero$1;
				if (input[0] === -Infinity || input[1] === -Infinity) return negativeInfinity;
				if (input[0] === Infinity || input[1] === Infinity) return infinity;
				const nanos = input[0] * 1e9 + input[1];
				return Number.isFinite(nanos) && Number.isInteger(input[0]) && Number.isInteger(input[1]) ? make$17(BigInt(input[0]) * bigint1e9 + BigInt(input[1])) : fromNanosNumber(nanos);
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
				if (!Number.isFinite(millis)) return make$17(millis);
				const exact = sumObjectNanos(obj);
				return exact === void 0 || BigInt(millis) * bigint1e6 === exact ? make$17(millis) : make$17(exact);
			}
			const nanos = millis * 1e6 + (obj.microseconds ?? 0) * 1e3 + (obj.nanoseconds ?? 0);
			const exact = Number.isFinite(nanos) ? sumObjectNanos(obj) : void 0;
			return exact === void 0 ? fromNanosNumber(nanos) : make$17(exact);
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
	[TypeId$25]: TypeId$25,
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
var make$17 = (input) => {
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
/**
* Checks whether a value is a Duration.
*
* **Example** (Checking for durations)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.isDuration(Duration.seconds(1)) // => true
* Duration.isDuration(1000) // => false
* ```
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isDuration = (u) => hasProperty(u, TypeId$25);
/**
* A Duration representing zero time.
*
* **Example** (Referencing the zero duration)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.toMillis(Duration.zero) // => 0
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var zero$1 = /*#__PURE__*/ make$17(0);
/**
* A Duration representing infinite time.
*
* **Example** (Referencing infinite duration)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.toMillis(Duration.infinity) // => Infinity
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var infinity = /*#__PURE__*/ make$17(Infinity);
/**
* A Duration representing negative infinite time.
*
* **Example** (Referencing negative infinite duration)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.toMillis(Duration.negativeInfinity) // => -Infinity
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var negativeInfinity = /*#__PURE__*/ make$17(-Infinity);
/**
* Creates a Duration from nanoseconds.
*
* **Example** (Creating durations from nanoseconds)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.nanos(500_000_000n) // => Duration.nanos(500_000_000n)
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var nanos = (nanos) => make$17(nanos);
/**
* Creates a Duration from milliseconds.
*
* **Example** (Creating durations from milliseconds)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.toMillis(Duration.millis(1000)) // => 1000
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var millis = (millis) => make$17(millis);
/**
* Converts a Duration to milliseconds.
*
* **Example** (Converting durations to milliseconds)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.toMillis(Duration.seconds(5)) // => 5000
* Duration.toMillis(Duration.minutes(2)) // => 120_000
* ```
*
* @stability stable
* @category getters
* @since 2.0.0
*/
var toMillis = (self) => match$1(fromInputUnsafe$1(self), {
	onMillis: identity,
	onNanos: (nanos) => nanosToUnit(nanos, 1e6),
	onInfinity: () => Infinity,
	onNegativeInfinity: () => -Infinity
});
/**
* Gets the duration in nanoseconds as a bigint.
*
* **When to use**
*
* Use when the duration is known to be finite and you need the nanosecond value
* as a `bigint`.
*
* **Details**
*
* Millisecond-backed fractional durations are rounded to the nearest
* nanosecond, with ties away from zero.
*
* **Gotchas**
*
* If the duration is infinite, it throws an error.
*
* **Example** (Reading nanoseconds unsafely)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.toNanosUnsafe(Duration.seconds(2)) // => 2_000_000_000n
*
* // Duration.toNanosUnsafe(Duration.infinity)
* // throws Error: "Cannot convert infinite duration to nanos"
* ```
*
* @stability stable
* @category getters
* @since 4.0.0
*/
var toNanosUnsafe = (input) => {
	const self = fromInputUnsafe$1(input);
	switch (self.value._tag) {
		case "Infinity":
		case "NegativeInfinity": throw new Error("Cannot convert infinite duration to nanos");
		case "Nanos": return self.value.nanos;
		case "Millis": return roundMillisToNanos(self.value.millis);
	}
};
/**
* Pattern matches on the representation of a `Duration`.
*
* **Details**
*
* Provide handlers for millisecond-backed values, nanosecond-backed values,
* and positive infinity. Use `onNegativeInfinity` to handle negative infinity
* separately; otherwise negative infinity is handled by `onInfinity`.
*
* **Example** (Pattern matching on duration representations)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.match(Duration.seconds(5), {
*   onMillis: (millis) => `${millis} milliseconds`,
*   onNanos: (nanos) => `${nanos} nanoseconds`,
*   onInfinity: () => "infinite"
* }) // => "5000 milliseconds"
* ```
*
* @stability stable
* @category pattern matching
* @since 2.0.0
*/
var match$1 = /*#__PURE__*/ dual(2, (self, options) => {
	switch (self.value._tag) {
		case "Millis": return options.onMillis(self.value.millis);
		case "Nanos": return options.onNanos(self.value.nanos);
		case "Infinity": return options.onInfinity();
		case "NegativeInfinity": return (options.onNegativeInfinity ?? options.onInfinity)();
	}
});
/**
* Pattern matches on two `Duration`s, providing handlers that receive both values.
*
* **Example** (Pattern matching on duration pairs)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.matchPair(Duration.seconds(3), Duration.seconds(2), {
*   onMillis: (a, b) => a + b,
*   onNanos: (a, b) => Number(a + b),
*   onInfinity: () => Infinity
* }) // => 5000
* ```
*
* @stability stable
* @category pattern matching
* @since 4.0.0
*/
var matchPair = /*#__PURE__*/ dual(3, (self, that, options) => {
	if (self.value._tag === "Infinity" || self.value._tag === "NegativeInfinity" || that.value._tag === "Infinity" || that.value._tag === "NegativeInfinity") return options.onInfinity(self, that);
	if (self.value._tag === "Millis") return that.value._tag === "Millis" ? options.onMillis(self.value.millis, that.value.millis) : options.onNanos(toNanosUnsafe(self), that.value.nanos);
	else return options.onNanos(self.value.nanos, toNanosUnsafe(that));
});
/**
* Provides an `Equivalence` instance for comparing `Duration` values.
*
* **Example** (Comparing durations for equivalence)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.Equivalence(Duration.seconds(5), Duration.millis(5000)) // => true
* ```
*
* @stability stable
* @category instances
* @since 2.0.0
*/
var Equivalence$3 = (self, that) => matchPair(self, that, {
	onMillis: (self, that) => self === that,
	onNanos: (self, that) => self === that,
	onInfinity: (self, that) => self.value._tag === that.value._tag
});
/**
* Checks whether two Durations are equal.
*
* **Example** (Checking duration equality)
*
* ```ts import.meta.vitest
* import { Duration } from "effect"
*
* Duration.equals(Duration.seconds(5), Duration.millis(5000)) // => true
* ```
*
* @stability stable
* @category predicates
* @since 2.0.0
*/
var equals = /*#__PURE__*/ dual(2, (self, that) => Equivalence$3(self, that));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Filter.js
/**
* Converts a Filter into a predicate function.
*
* **When to use**
*
* Use to reuse a `Filter` with APIs that accept only boolean predicates when
* the pass and fail payloads are not needed.
*
* @see {@link toOption} for keeping passed values and discarding failure values
* @see {@link toResult} for preserving both pass and failure values
*
* @stability stable
* @category converting
* @since 4.0.0
*/
var toPredicate = (self) => (input) => !isFailure$1(self(input));
/**
* Creates a `Filter` that passes inputs whose `has(key)` method returns
* `true` for the specified key.
*
* **When to use**
*
* Use to keep inputs that expose a `has` method, such as `Set` or `Map`, when
* they contain a required key.
*
* @see {@link fromPredicate} for custom predicate filters or inputs without a
* `has` method
* @see {@link Predicate.hasProperty} for guarding property presence instead of
* calling an input's `has` method
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var has$1 = (key) => (input) => input.has(key) ? succeed$5(input) : fail$7(input);
/**
* Composes two filters sequentially, feeding the output of the first into the second.
*
* **Example** (Composing filters)
*
* ```ts import.meta.vitest
* import { Filter, Result } from "effect"
*
* const stringFilter = Filter.string
* const nonEmptyUpper = Filter.make((s: string) =>
*   s.length > 0 ? Result.succeed(s.toUpperCase()) : Result.fail(s)
* )
*
* const stringToUpper = Filter.compose(stringFilter, nonEmptyUpper)
* stringToUpper("hello") // => Result.succeed("HELLO")
* ```
*
* @stability stable
* @category combinators
* @since 4.0.0
*/
var compose = /*#__PURE__*/ dual(2, (left, right) => (input) => {
	const leftOut = left(input);
	if (isFailure$1(leftOut)) return leftOut;
	return right(leftOut.success);
});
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
/**
* Generates a random lowercase hexadecimal string, optimized for lengths that
* are multiples of 8.
*
* **Details**
*
* `length` is not validated. The function generates `length >>> 3` random
* 8-character words, so non-negative lengths below `2 ** 32` are rounded down
* to a multiple of 8 and other values follow JavaScript's unsigned 32-bit
* coercion rules.
*
* This function uses `Math.random()` and is not cryptographically secure. For
* security-sensitive values, draw bytes with the `randomBytes` method of the
* `SecureRandom` service from `effect/crypto/SecureRandom`, and encode them with
* {@link encode}.
*
* @stability stable
* @category encoding
* @since 4.0.0
*/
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
var hexCharCodes = /*#__PURE__*/ Uint8Array.from("0123456789abcdef", (c) => c.charCodeAt(0));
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
/**
* Defines the low-level tracing model used by Effect.
*
* A span records the lifetime of an operation, including its name, parent,
* attributes, links, annotations, sampling decision, kind, and completion
* status. The module also defines the tracer service, parent-span context,
* external span support, trace propagation settings, and the default in-memory
* span implementation.
*
* @stability stable
* @since 2.0.0
*/
/**
* Creates a `Tracer` value from a tracer implementation object.
*
* **When to use**
*
* Use to create a custom tracing backend value that Effect can use when
* creating spans.
*
* **Details**
*
* `make` returns the supplied implementation object unchanged. The object must
* satisfy the `Tracer` contract, including a `span` method that returns a
* `Span`.
*
* @see {@link Span} for the span values returned by tracer implementations
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var make$16 = (options) => options;
/**
* Context reference for disabling trace propagation.
*
* **When to use**
*
* Use to prevent spans in a scope from propagating tracing context.
*
* **Details**
*
* When enabled on fiber or span annotations, new spans are created as
* non-propagating no-op spans and disabled spans are skipped when deriving a
* parent span.
*
* **Example** (Disabling span propagation)
*
* ```ts import.meta.vitest
* import { Effect, Tracer } from "effect"
*
* // Disable span propagation for a specific effect
* const program = Tracer.DisablePropagation.pipe(
*   Effect.provideService(Tracer.DisablePropagation, true)
* )
*
* await Effect.runPromise(program) // => true
* ```
*
* @stability stable
* @category services
* @since 3.12.0
*/
var DisablePropagation = /*#__PURE__*/ Reference("effect/Tracer/DisablePropagation", { defaultValue: constFalse });
/**
* Context reference for controlling the current trace level for dynamic filtering.
*
* **When to use**
*
* Use to set the default trace level for spans in a scope when span options do
* not provide `level`.
*
* **Details**
*
* The default value is `"Info"`. Span creation uses `options.level ??
* CurrentTraceLevel` before applying `MinimumTraceLevel`.
*
* @see {@link MinimumTraceLevel} for the threshold that decides whether spans at that level are sampled
*
* @stability stable
* @category services
* @since 4.0.0
*/
var CurrentTraceLevel = /*#__PURE__*/ Reference("effect/Tracer/CurrentTraceLevel", { defaultValue: () => "Info" });
/**
* Context reference for setting the minimum trace level threshold. Spans and their
* descendants below this level will have their sampling decision forced to
* false, preventing them from being exported.
*
* **When to use**
*
* Use to set the trace-level threshold that controls whether spans are sampled
* by default.
*
* **Details**
*
* The default value is `"All"`. Span creation compares the span level from
* `options.level ?? CurrentTraceLevel` against this threshold.
*
* **Gotchas**
*
* Explicit `options.sampled` bypasses threshold computation.
*
* @see {@link CurrentTraceLevel} for the default span level used when options do not specify one
*
* @stability stable
* @category services
* @since 4.0.0
*/
var MinimumTraceLevel = /*#__PURE__*/ Reference("effect/Tracer/MinimumTraceLevel", { defaultValue: () => "All" });
/**
* The default `Tracer` implementation backing the `Tracer` reference. It
* creates in-memory `NativeSpan` instances and does not export them anywhere.
*
* **Details**
*
* Runtime code can compare the active tracer against `nativeTracer` to detect
* that no tracing backend is installed and skip work that only a backend could
* observe, such as recording span attributes.
*
* @stability stable
* @category references
* @since 4.0.0
*/
var nativeTracer = /*#__PURE__*/ make$16({ span: (options) => new NativeSpan(options) });
/**
* Default in-memory `Span` implementation used by the native tracer. It
* generates span and trace identifiers, stores attributes, events, and links,
* and records `Started` or `Ended` status.
*
* **Details**
*
* The constructor initializes the span with `Started` status. Trace and span
* identifiers, the attribute map, and the event list are created lazily on
* first access, so spans that are never inspected allocate as little as
* possible. Attributes, events, links, and status are mutated through `Span`
* methods. Once the span has ended, those methods do nothing, so a second `end`
* keeps the original end time and exit.
*
* @see {@link Span} for the interface implemented by native spans
*
* @stability stable
* @category models
* @since 4.0.0
*/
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
		return this._attributes ??= /* @__PURE__ */ new Map();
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
/** @internal */
var TracerTimingEnabled = /*#__PURE__*/ Reference("effect/References/TracerTimingEnabled", { defaultValue: constTrue });
/** @internal */
var TracerSpanAnnotations = /*#__PURE__*/ Reference("effect/References/TracerSpanAnnotations", { defaultValue: () => ({}) });
/** @internal */
var TracerSpanLinks = /*#__PURE__*/ Reference("effect/References/TracerSpanLinks", { defaultValue: () => [] });
/** @internal */
var CurrentLogAnnotations = /*#__PURE__*/ Reference("effect/References/CurrentLogAnnotations", { defaultValue: () => ({}) });
/** @internal */
var CurrentLogSpans = /*#__PURE__*/ Reference("effect/References/CurrentLogSpans", { defaultValue: () => [] });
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
		return string$1(`${this._tag}:${this.fiberId}`);
	}
};
/** @internal */
var causeInterrupt = (fiberId) => new CauseImpl([new Interrupt(fiberId)]);
/** @internal */
var hasFails = (self) => self.reasons.some(isFailReason$1);
/** @internal */
var findError = (self) => {
	for (let i = 0; i < self.reasons.length; i++) {
		const reason = self.reasons[i];
		if (reason._tag === "Fail") return succeed$5(reason.error);
	}
	return fail$7(self);
};
/** @internal */
var hasDies = (self) => self.reasons.some(isDieReason$1);
/**
* Defects take precedence over typed failures when causes are combined: if
* the cause contains a `Die`, every `Fail` becomes a `Die`. `Done` signals
* stay typed so pulls still complete.
*
* @internal
*/
var causeElectDefects = (self) => hasDies(self) && hasFails(self) ? causeFromReasons(self.reasons.map((reason) => reason._tag === "Fail" && !isDone$1(reason.error) ? new Die(reason.error, reason.annotations) : reason)) : self;
/**
* Selects the first typed error unless a defect is present, in which case
* every `Fail` is elected to `Die`. Interrupts do not block typed recovery.
*
* @internal
*/
var findRecoverableError = (self) => hasDies(self) ? fail$7(causeElectDefects(self)) : findError(self);
/** @internal */
var hasInterrupts = (self) => self.reasons.some(isInterruptReason);
/** @internal */
var causeFilterInterruptors = (self) => {
	let interruptors;
	for (let i = 0; i < self.reasons.length; i++) {
		const f = self.reasons[i];
		if (f._tag !== "Interrupt") continue;
		interruptors ??= /* @__PURE__ */ new Set();
		if (f.fiberId !== void 0) interruptors.add(f.fiberId);
	}
	return interruptors ? succeed$5(interruptors) : fail$7(self);
};
/** @internal */
var hasInterruptsOnly$1 = (self) => self.reasons.length > 0 && self.reasons.every(isInterruptReason);
/** @internal */
var reasonAnnotations$1 = (self) => makeUnsafe$5(self.annotations);
/** @internal */
var causeMap = /*#__PURE__*/ dual(2, (self, f) => {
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
/** @internal */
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
/** @internal */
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
			const cause = /* @__PURE__ */ new Error("The fiber was interrupted by:");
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
/** @internal */
var causePrettyError = (original, annotations, options, seen = /* @__PURE__ */ new Set()) => {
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
/** @internal */
var causePretty = (cause) => causePrettyErrors(cause).map(renderPrettyError).join("\n");
var renderPrettyError = (e) => e.cause ? `${e.stack} {\n${renderErrorCause(e.cause, "  ")}\n}` : e.stack;
var renderErrorCause = (cause, prefix) => {
	const lines = cause.stack.split("\n");
	let stack = `${prefix}[cause]: ${lines[0]}`;
	for (let i = 1, len = lines.length; i < len; i++) stack += `\n${prefix}${lines[i]}`;
	if (cause.cause) stack += ` {\n${renderErrorCause(cause.cause, `${prefix}  `)}\n${prefix}}`;
	return stack;
};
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
		this.context = empty$4();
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
	const annotations = /* @__PURE__ */ new Map();
	annotations.set(InterruptorStackTrace.key, fiber.cache.stackFrame);
	return makeUnsafe$5(annotations);
};
var fiberInterruptChildren = (fiber, exit) => {
	if (fiber._children === void 0 || fiber._children.size === 0) return;
	return flatMap$1(fiberInterruptAll(fiber._children), () => exit);
};
/** @internal */
var fiberAwait = (self) => {
	const impl = self;
	if (impl._exit) return succeed$4(impl._exit);
	return callbackNoSignal((resume) => {
		if (impl._exit) return resume(succeed$4(impl._exit));
		return sync$1(self.addObserver((exit) => resume(succeed$4(exit))));
	}, impl);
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
			resume(succeed$4(exits));
		}
		loop();
		return sync$1(() => cancel?.());
	}, fibers);
});
/** @internal */
var fiberInterrupt = (self) => withFiber$1((fiber) => fiberInterruptAs(self, fiber.id));
/** @internal */
var fiberInterruptAs = /*#__PURE__*/ dual((args) => hasProperty$1(args[0], FiberTypeId), (self, fiberId, annotations) => withFiber$1((parent) => {
	let ann = fiberStackAnnotations(parent);
	ann = ann && annotations ? merge(ann, annotations) : ann ?? annotations;
	self.interruptUnsafe(fiberId, ann);
	return asVoid$1(fiberAwait(self));
}));
/** @internal */
var fiberInterruptAll = (fibers) => withFiber$1((parent) => {
	const annotations = fiberStackAnnotations(parent);
	let fiberArr = empty$2();
	for (const fiber of fibers) {
		fiber.interruptUnsafe(parent.id, annotations);
		fiberArr.push(fiber);
	}
	return asVoid$1(fiberAwaitAll(fiberArr));
});
/** @internal */
var succeed$4 = exitSucceed;
/** @internal */
var failCause$2 = exitFailCause;
/** @internal */
var fail$6 = exitFail;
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
var fromResult$1 = /*#__PURE__*/ match$2({
	onFailure: fail$6,
	onSuccess: succeed$4
});
/** @internal */
var yieldNow = /*#__PURE__*/ (/* @__PURE__ */ makePrimitive({
	op: "Yield",
	[evaluate](fiber) {
		return fiber.yieldNow(exitVoid, this["~effect/Effect/args"] ?? 0);
	}
}))(0);
/** @internal */
var succeedNone = /*#__PURE__*/ succeed$4(/*#__PURE__*/ none());
/** @internal */
var failCauseSync$1 = (evaluate) => suspend$1(() => failCause$2(evaluate()));
/** @internal */
var die$2 = (defect) => exitDie(defect);
/** @internal */
var void_$2 = /*#__PURE__*/ succeed$4(void 0);
/** @internal */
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
/** @internal */
var promise$1 = (evaluate) => callbackOptions(function(resume, signal) {
	evaluate(signal).then((a) => resume(succeed$4(a)), (e) => resume(die$2(e)));
}, evaluate.length !== 0);
/** @internal */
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
		return hasInterrupts(cause) ? new ContImpl(combineFinalizerCause(exitFailCause(cause), this[args]), returnPayload, failCause$2(cause)) : failCause$2(cause);
	}
});
/** @internal */
var callback$1 = (register, options) => callbackOptions(register, register.length >= 2, options?.blockedOn);
/**
* `callback` for a register that never reads the AbortSignal. Internal waits
* use it because reading `length` from a fresh closure, as `callback` does to
* decide whether to create a signal, is slow in JavaScriptCore.
*
* @internal
*/
var callbackNoSignal = (register, blockedOn) => callbackOptions(register, false, blockedOn);
/** @internal */
var never = /*#__PURE__*/ (() => {
	const self = /*#__PURE__*/ callback$1(constVoid);
	self.blockedOn = self;
	return self;
})();
/** @internal */
var gen$1 = (...args) => {
	if (args.length === 1) {
		const body = args[0];
		return suspend$1(() => fromIteratorUnsafe(body()));
	}
	const [options, body] = args;
	return suspend$1(() => fromIteratorUnsafe(body.call(options.self)));
};
var fnBody = (bodyOrOptions, pipeables) => typeof bodyOrOptions === "function" ? bodyOrOptions : pipeables.shift().bind(bodyOrOptions.self);
/** @internal */
var fnUntraced$1 = (bodyOrOptions, ...pipeables) => {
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
var as$1 = /*#__PURE__*/ dual(2, (self, value) => new ContImpl(self, returnPayload, succeed$4(value)));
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
var succeedPayload = function(_value, fiber) {
	return fiber.succeedWith(this.payload);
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
var tapCont = function(value) {
	const f = this.payload;
	return new ContImpl(f(value), succeedPayload, value);
};
var tapEffectCont = function(value) {
	return new ContImpl(this.payload, succeedPayload, value);
};
/** @internal */
var asSome = (self) => map$3(self, some);
/** @internal */
var andThen$1 = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, isEffect$1(f) ? returnPayload : andThenCont, f));
/** @internal */
var tap = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, isEffect$1(f) ? tapEffectCont : tapCont, f));
/** @internal */
var asVoid$1 = (self) => new ContImpl(self, returnPayload, exitVoid);
/** @internal */
var raceAllFirst = (all, options) => withFiber$1((parent) => {
	const fibers = /* @__PURE__ */ new Set();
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
/** @internal */
var raceFirst = /*#__PURE__*/ dual((args) => isEffect$1(args[1]), (self, that, options) => raceAllFirst([self, that], options));
/** @internal */
var flatMap$1 = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, andThenCont, f));
/** @internal */
var effectIsExit = (effect) => effect[ExitTypeId] !== void 0;
/** @internal */
var flatMapEager$1 = /*#__PURE__*/ dual(2, (self, f) => {
	if (effectIsExit(self)) return self._tag === "Success" ? f(self.value) : self;
	return flatMap$1(self, f);
});
/** @internal */
var map$3 = /*#__PURE__*/ dual(2, (self, f) => new ContImpl(self, mapCont, f));
/** @internal */
var mapEager$1 = /*#__PURE__*/ dual(2, (self, f) => effectIsExit(self) ? exitMap(self, f) : map$3(self, f));
/** @internal */
var catchEager$1 = /*#__PURE__*/ dual(2, (self, f) => {
	if (effectIsExit(self)) {
		if (self._tag === "Success") return self;
		const error = findRecoverableError(self.cause);
		if (isFailure$1(error)) return exitFailCause(error.failure);
		return f(error.success);
	}
	return catch_$1(self, f);
});
/** @internal */
var exitIsSuccess = (self) => self._tag === "Success";
/** @internal */
var exitIsFailure = (self) => self._tag === "Failure";
/** @internal */
var exitVoid = /*#__PURE__*/ exitSucceed(void 0);
/** @internal */
var exitMap = /*#__PURE__*/ dual(2, (self, f) => self._tag === "Success" ? exitSucceed(f(self.value)) : self);
/** @internal */
var exitAsVoidAll = (exits) => {
	const failures = [];
	for (const exit of exits) if (exit._tag === "Failure") failures.push(...exit.cause.reasons);
	return failures.length === 0 ? exitVoid : exitFailCause(causeFromReasons(failures));
};
/** @internal */
var updateContext$1 = /*#__PURE__*/ dual(2, (self, f) => withFiber$1((fiber) => {
	const prevContext = fiber.context;
	const nextContext = f(prevContext);
	if (prevContext === nextContext) return self;
	fiber.setContext(nextContext);
	onExitUnsafe(fiber, () => {
		fiber.setContext(prevContext);
	});
	return self;
}));
/** @internal */
var context$1 = () => getContext;
var getContext = /*#__PURE__*/ withFiber$1((fiber) => succeed$4(fiber.context));
/** @internal */
var contextWith = (f) => withFiber$1((fiber) => f(fiber.context));
/** @internal */
var provideContext = /*#__PURE__*/ dual(2, (self, context) => {
	if (effectIsExit(self)) return self;
	return updateContext$1(self, merge(context));
});
/** @internal */
var provideService = function(first, second, third) {
	switch (arguments.length) {
		case 1: return dual(2, (self, implementation) => provideServiceImpl(self, first, implementation));
		case 2: return (self) => provideServiceImpl(self, first, second);
	}
	return provideServiceImpl(first, second, third);
};
var provideServiceImpl = (self, service, implementation) => updateContext$1(self, add(service, implementation));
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
/** @internal */
var catchCauseFilter = /*#__PURE__*/ dual(3, (self, filter, f) => catchCauseUnary(self, (cause) => {
	const eb = filter(cause);
	return isFailure$1(eb) ? failCause$2(eb.failure) : f(eb.success, cause);
}));
/** @internal */
var catch_$1 = /*#__PURE__*/ dual(2, (self, f) => catchCauseFilter(self, findRecoverableError, (e) => f(e)));
/** @internal */
var tapCauseFilter = /*#__PURE__*/ dual(3, (self, filter, f) => catchCauseUnary(self, (cause) => {
	const result = filter(cause);
	if (isFailure$1(result)) return failCause$2(cause);
	return andThen$1(f(result.success, cause), failCause$2(cause));
}));
/** @internal */
var tapError$1 = /*#__PURE__*/ dual(2, (self, f) => tapCauseFilter(self, findError, (e) => f(e)));
/** @internal */
var orDie$1 = (self) => catch_$1(self, die$2);
/** @internal */
var orElseSucceed$1 = /*#__PURE__*/ dual(2, (self, f) => catch_$1(self, (error) => sync$1(() => f(error))));
/** @internal */
var option$2 = (self) => match(self, {
	onFailure: none,
	onSuccess: some
});
/** @internal */
var result = (self) => matchEager(self, {
	onFailure: fail$7,
	onSuccess: succeed$5
});
/** @internal */
var matchCauseEffect = /*#__PURE__*/ dual(2, (self, options) => new OnSuccessAndFailureImpl(self, options.onSuccess.length !== 1 ? (a) => options.onSuccess(a) : options.onSuccess, options.onFailure.length !== 1 ? (cause) => options.onFailure(cause) : options.onFailure));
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
var MatchImpl = /*#__PURE__*/ makeMatch("Match", function(cause, fiber) {
	const error = findRecoverableError(cause);
	if (isFailure$1(error)) return failCause$2(error.failure);
	const handlers = this.payload;
	return fiber.succeedWith(continuationMarksStack ? handlers.onFailure(error.success) : internalCall(() => handlers.onFailure(error.success)));
});
/** @internal */
var matchEffect$2 = /*#__PURE__*/ dual(2, (self, options) => matchCauseEffect(self, {
	onFailure: (cause) => {
		const error = findRecoverableError(cause);
		return isFailure$1(error) ? failCause$2(error.failure) : options.onFailure(error.success);
	},
	onSuccess: options.onSuccess
}));
/** @internal */
var match = /*#__PURE__*/ dual(2, (self, options) => new MatchImpl(self, options));
/** @internal */
var matchEager = /*#__PURE__*/ dual(2, (self, options) => {
	if (effectIsExit(self)) {
		if (self._tag === "Success") return exitSucceed(options.onSuccess(self.value));
		const error = findRecoverableError(self.cause);
		if (isFailure$1(error)) return exitFailCause(error.failure);
		return exitSucceed(options.onFailure(error.success));
	}
	return match(self, options);
});
/** @internal */
var exit$1 = (self) => effectIsExit(self) ? exitSucceed(self) : exitPrimitive(self);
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
var timeoutOption$1 = /*#__PURE__*/ dual(2, (self, duration) => raceFirst(asSome(self), as$1(sleep$1(duration), none())));
/** @internal */
var ScopeTypeId = "~effect/Scope";
/** @internal */
var ScopeCloseableTypeId = "~effect/Scope/Closeable";
/** @internal */
var scopeTag = /*#__PURE__*/ Service("effect/Scope");
/** @internal */
var scopeClose = (self, exit_) => withFiber$1((fiber) => {
	fiberEnterUninterruptibleUnsafe(fiber);
	return scopeCloseUnsafe(self, exit_) ?? void_$2;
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
var combineFinalizerCause = (exit_, finalizer) => exitIsSuccess(exit_) ? finalizer : catchCauseUnary(finalizer, (cause) => failCause$2(causeElectDefects(causeCombine(exit_.cause, cause))));
var scopeCloseFinalizers = /*#__PURE__*/ fnUntraced$1(function* (self, finalizers, exit_) {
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
var scopeAddFinalizerExit = (scope, finalizer) => {
	return suspend$1(() => {
		if (scope.state._tag === "Closed") return finalizer(scope.state.exit);
		scopeAddFinalizerUnsafe(scope, {}, finalizer);
		return void_$2;
	});
};
/** @internal */
var scopeAddFinalizer = (scope, finalizer) => scopeAddFinalizerExit(scope, constant(finalizer));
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
/** @internal */
var scopeMakeUnsafe = (finalizerStrategy) => makeScope(finalizerStrategy, void 0);
var makeScope = (finalizerStrategy = "sequential", parent) => ({
	[ScopeCloseableTypeId]: ScopeCloseableTypeId,
	[ScopeTypeId]: ScopeTypeId,
	strategy: finalizerStrategy,
	parent,
	state: constScopeEmpty
});
var constScopeEmpty = { _tag: "Empty" };
/** @internal */
var scope = scopeTag;
/** @internal */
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
/** @internal */
var scopedWith = (f) => suspend$1(() => {
	const scope = scopeMakeUnsafe();
	return onExit(f(scope), (exit) => suspend$1(() => scopeCloseUnsafe(scope, exit) ?? void_$2));
});
/** @internal */
var acquireRelease$1 = (acquire, release, options) => contextWith((context) => uninterruptibleMask((restore) => flatMap$1(scope, (scope) => tap(options?.interruptible ? restore(acquire) : acquire, (a) => scopeAddFinalizerExit(scope, (exit) => provideContext(release(a, exit), context))))));
/** @internal */
var addFinalizer$1 = (finalizer) => flatMap$1(scope, (scope) => contextWith((context) => scopeAddFinalizerExit(scope, (exit) => provideContext(finalizer(exit), context))));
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
/**
* Pushes an exit finalizer for the current `withFiber` evaluation. Only call inside `withFiber`.
* @internal
*/
var onExitUnsafe = (fiber, f) => {
	fiber._stack.push(new OnExitImpl(void 0, f, void 0));
};
/** @internal */
var onExit = /*#__PURE__*/ dual(2, onExitPrimitive);
/** @internal */
var ensuring$1 = /*#__PURE__*/ dual(2, (self, finalizer) => onExit(self, (_) => finalizer));
/** @internal */
var acquireUseRelease$1 = (acquire, use, release) => uninterruptibleMask((restore) => flatMap$1(acquire, (a) => onExitPrimitive(suspend$1(() => restore(use(a))), (exit) => release(a, exit), true)));
/** @internal */
var interrupt$2 = /*#__PURE__*/ withFiber$1((fiber) => failCause$2(causeInterrupt(fiber.id)));
/** @internal */
var uninterruptible = (self) => withFiber$1((fiber) => {
	if (!fiber.interruptible) return self;
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return self;
});
var setInterruptible = /*#__PURE__*/ makePrimitive({
	op: "SetInterruptible",
	[contAll](fiber) {
		fiber.interruptible = this[args];
		if (fiber._interruptedCause && fiber.interruptible) return () => failCause$2(fiber._interruptedCause);
	}
});
var setInterruptibleTrue = /*#__PURE__*/ setInterruptible(true);
var setInterruptibleFalse = /*#__PURE__*/ setInterruptible(false);
var setFiberInterruptible = (fiber) => {
	fiber.interruptible = true;
	fiber._stack.push(setInterruptibleFalse);
	if (fiber._interruptedCause) return failCause$2(fiber._interruptedCause);
};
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
var interruptible = (self) => withFiber$1((fiber) => {
	if (fiber.interruptible) return self;
	return setFiberInterruptible(fiber) ?? self;
});
/** @internal */
var uninterruptibleMask = (f) => withFiber$1((fiber) => {
	if (!fiber.interruptible) return f(identity);
	fiber.interruptible = false;
	fiber._stack.push(setInterruptibleTrue);
	return f(interruptible);
});
/** @internal */
var all$2 = (arg, options) => {
	if (isIterable(arg)) return forEach(arg, options?.mode === "result" ? result : identity, options);
	const fields = arg;
	if (options?.discard) return forEach(ownEnumerableKeys(fields).map((key) => fields[key]), options.mode === "result" ? result : identity, options);
	const f = (effect) => options?.mode === "result" ? result(effect) : effect;
	return suspend$1(() => {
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
	return out ? as$1(loop, out) : loop;
};
/** @internal */
var resolveConcurrency = (concurrency) => concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency ?? 1);
/** @internal */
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
/** @internal */
var iterateConcurrent = () => (options) => iterateConcurrentImpl(options);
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
var forkChild$1 = /*#__PURE__*/ dual((args) => isEffect$1(args[0]), (self, options) => withFiberSucceed((fiber) => {
	interruptChildrenPatch();
	return forkUnsafe$1(fiber, self, options?.startImmediately, false, options?.uninterruptible ?? false);
}));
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
var fiberScopeFinalizer = (fiber) => () => withFiber$1((current) => current === fiber ? void_$2 : fiberInterrupt(fiber));
/** @internal */
var forkIn = /*#__PURE__*/ dual((args) => isEffect$1(args[0]), (self, scope, options) => withFiber$1((parent) => {
	const fiber = scope.state._tag === "Closed" ? new FiberImpl(parent.context, true, parent) : forkUnsafe$1(parent, self, options?.startImmediately, true, options?.uninterruptible);
	if (!fiber._exit) {
		if (scope.state._tag !== "Closed") {
			scopeAddFinalizerUnsafe(scope, fiber, fiberScopeFinalizer(fiber));
			fiber.addObserver(() => scopeRemoveFinalizerUnsafe(scope, fiber));
		} else fiber.interruptUnsafe(parent.id, fiberStackAnnotations(parent));
	}
	return succeed$4(fiber);
}));
/** @internal */
var forkScoped$1 = /*#__PURE__*/ dual((args) => isEffect$1(args[0]), (self, options) => flatMap$1(scope, (scope) => forkIn(self, scope, options)));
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
/** @internal */
var runForkWith$1 = (context) => (effect, options) => runFiber(options?.scheduler ? addUnsafe(context, SchedulerKey, options.scheduler) : context, effect, options);
/** @internal */
var runFork$1 = (effect, options) => runFiber(options?.scheduler ? makeUnsafe$5(/* @__PURE__ */ new Map([[SchedulerKey, options.scheduler]])) : empty$4(), effect, options);
/** @internal */
var runPromiseExitWith = (context) => {
	const runFork = runForkWith$1(context);
	return (effect, options) => {
		const fiber = runFork(effect, options);
		return new Promise((resolve) => {
			fiber.addObserver((exit) => resolve(exit));
		});
	};
};
/** @internal */
var runPromiseWith$1 = (context) => {
	const runPromiseExit = runPromiseExitWith(context);
	return (effect, options) => runPromiseExit(effect, options).then((exit) => {
		if (exit._tag === "Failure") throw causeSquash(exit.cause);
		return exit.value;
	});
};
/** @internal */
var runPromise$1 = /*#__PURE__*/ runPromiseWith$1(/*#__PURE__*/ empty$4());
/** @internal */
var runSyncExitWith = (context) => {
	const runFork = runForkWith$1(context);
	return (effect) => {
		if (effectIsExit(effect)) return effect;
		const scheduler = new MixedScheduler("sync");
		const fiber = runFork(effect, { scheduler });
		fiber._dispatcher?.flush();
		return fiber._exit ?? exitDie(new AsyncFiberError(fiber));
	};
};
/** @internal */
var runSyncExit$1 = /*#__PURE__*/ runSyncExitWith(/*#__PURE__*/ empty$4());
/** @internal */
var runSyncWith = (context) => {
	const runSyncExit = runSyncExitWith(context);
	return (effect) => {
		const exit = runSyncExit(effect);
		if (exit._tag === "Failure") throw causeSquash(exit.cause);
		return exit.value;
	};
};
/** @internal */
var runSync$2 = /*#__PURE__*/ runSyncWith(/*#__PURE__*/ empty$4());
var bigint0$2 = /*#__PURE__*/ BigInt(0);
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
	attributes: /*#__PURE__*/ new Map(),
	links: [],
	kind: "internal",
	attribute() {},
	event() {},
	end() {},
	addLinks() {}
};
/** @internal */
var noopSpan = (options) => Object.assign(Object.create(NoopSpanProto), options);
/** @internal */
var filterDisablePropagation = (span) => {
	if (!span) return none();
	return get$1(span.annotations, DisablePropagation) ? span._tag === "Span" ? filterDisablePropagation(getOrUndefined$1(span.parent)) : none() : some(span);
};
/** @internal */
var makeSpanUnsafe = (fiber, name, options) => {
	const disablePropagation = !fiber.cache.tracerEnabled || options?.annotations && get$1(options.annotations, DisablePropagation);
	const parent = options?.parent !== void 0 ? some(options.parent) : options?.root ? none() : filterDisablePropagation(fiber.cache.span);
	let span;
	if (disablePropagation) span = noopSpan({
		name,
		parent,
		annotations: add(options?.annotations ?? empty$4(), DisablePropagation, true)
	});
	else {
		const tracer = fiber.cache.tracer ?? nativeTracer;
		const clock = fiber.getRef(ClockRef);
		const timingEnabled = fiber.getRef(TracerTimingEnabled);
		const annotationsFromEnv = fiber.getRef(TracerSpanAnnotations);
		const linksFromEnv = fiber.getRef(TracerSpanLinks);
		const level = options?.level ?? fiber.getRef(CurrentTraceLevel);
		const links = options?.links !== void 0 ? [...linksFromEnv, ...options.links] : linksFromEnv.length === 0 ? [] : linksFromEnv.slice();
		span = tracer.span({
			name,
			parent,
			annotations: options?.annotations ?? empty$4(),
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
/** @internal */
var endSpanUnsafe = (span, exit, clock, timingEnabled) => {
	if (span.status._tag === "Ended") return;
	span.end(timingEnabled ? clock.currentTimeNanosUnsafe() : bigint0$2, exit);
};
/** @internal */
var ClockRef = /*#__PURE__*/ Reference("effect/Clock", { defaultValue: () => new ClockImpl() });
var MAX_TIMER_MILLIS = 2 ** 31 - 1;
var ClockImpl = class {
	currentTimeMillisUnsafe() {
		return Date.now();
	}
	currentTimeMillis = /*#__PURE__*/ sync$1(() => this.currentTimeMillisUnsafe());
	currentTimeNanosUnsafe() {
		return wallTimeNanos();
	}
	currentTimeNanos = /*#__PURE__*/ sync$1(() => this.currentTimeNanosUnsafe());
	monotonicTimeNanosUnsafe() {
		return monotonicNowNanos();
	}
	monotonicTimeNanos = /*#__PURE__*/ sync$1(() => this.monotonicTimeNanosUnsafe());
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
var nanosPerMilli = /*#__PURE__*/ BigInt(1e6);
var monotonicNowNanos = /*#__PURE__*/ function() {
	const processHrtime = globalThis.process?.hrtime;
	if (typeof processHrtime?.bigint === "function") return () => processHrtime.bigint();
	if (typeof performance !== "undefined" && typeof performance.now === "function") return () => BigInt(Math.round(performance.now() * 1e6));
	let previous = /*#__PURE__*/ BigInt(0);
	return () => {
		const current = BigInt(Date.now()) * nanosPerMilli;
		if (current > previous) previous = current;
		return previous;
	};
}();
var wallTimeNanos = /*#__PURE__*/ function() {
	const reanchorThresholdNanos = /*#__PURE__*/ BigInt(1e9);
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
/** @internal */
var clockWith = (f) => withFiber$1((fiber) => f(fiber.getRef(ClockRef)));
/** @internal */
var sleep$1 = (duration) => clockWith((clock) => clock.sleep(fromInputUnsafe$1(duration)));
/** @internal */
var currentTimeMillis$1 = /*#__PURE__*/ clockWith((clock) => clock.currentTimeMillis);
/** @internal */
var AsyncFiberErrorTypeId = "~effect/Cause/AsyncFiberError";
/** @internal */
var AsyncFiberError = class extends (/*#__PURE__*/ TaggedError$1("AsyncFiberError")) {
	[AsyncFiberErrorTypeId] = AsyncFiberErrorTypeId;
	constructor(fiber) {
		super({
			message: "An asynchronous Effect was executed with Effect.runSync",
			fiber
		});
	}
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
/** @internal */
var ConsoleRef = /*#__PURE__*/ Reference("effect/Console", { defaultValue: () => globalThis.console });
/** @internal */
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
/** @internal */
var isLogLevelGreaterThan = /*#__PURE__*/ isGreaterThan$1(/* @__PURE__ */ mapInput(Number$4, logLevelToOrder));
/** @internal */
var CurrentLoggers = /*#__PURE__*/ Reference("effect/Logger/CurrentLoggers", { defaultValue: () => /* @__PURE__ */ new Set([defaultLogger, tracerLogger]) });
/** @internal */
var LogToStderr = /*#__PURE__*/ Reference("effect/Logger/LogToStderr", { defaultValue: constFalse });
var LoggerProto = {
	["~effect/Logger"]: {
		_Message: identity,
		_Output: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
/** @internal */
var loggerMake = (log) => {
	const self = Object.create(LoggerProto);
	self.log = log;
	return self;
};
/**
* Sanitize a given string by replacing spaces, equal signs, and double quotes
* with underscores.
*
* @internal
*/
var formatLabel = (key) => key.replace(/[\s="]/g, "_");
/**
* Formats a log span into a `<label>=<value>ms` string.
*
* @internal
*/
var formatLogSpan = (self, now) => {
	return `${formatLabel(self[0])}=${now - self[1]}ms`;
};
/** @internal */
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
/** @internal */
var defaultLogger = /*#__PURE__*/ loggerMake(({ cause, date, fiber, logLevel, message }) => {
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
/** @internal */
var tracerLogger = /*#__PURE__*/ loggerMake(({ cause, fiber, logLevel, message }) => {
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
/** @internal */
function interruptChildrenPatch() {
	fiberMiddleware.interruptChildren ??= fiberInterruptChildren;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Cause.js
/**
* Narrows a `Reason` to `Fail`.
*
* **When to use**
*
* Use as a predicate for `Array.filter` to pick out typed `Fail` reasons when
* iterating over `cause.reasons`.
*
* **Example** (Filtering fail reasons)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* const cause = Cause.fail("error")
* const fails = cause.reasons.filter(Cause.isFailReason)
* fails[0].error // => "error"
* ```
*
* @see {@link isDieReason} — narrow to `Die`
* @see {@link isInterruptReason} — narrow to `Interrupt`
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isFailReason = isFailReason$1;
/**
* Narrows a `Reason` to `Die`.
*
* **When to use**
*
* Use as a predicate for `Array.filter` to pick out `Die` (defect) reasons when
* iterating over `cause.reasons`.
*
* **Example** (Filtering die reasons)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* const cause = Cause.die("defect")
* const dies = cause.reasons.filter(Cause.isDieReason)
* dies[0].defect // => "defect"
* ```
*
* @see {@link isFailReason} — narrow to `Fail`
* @see {@link isInterruptReason} — narrow to `Interrupt`
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isDieReason = isDieReason$1;
/**
* Creates a `Cause` from an array of `Reason` values.
*
* **When to use**
*
* Use when you already have individual reasons (e.g. from filtering or
* transforming another cause's `reasons` array) and need to wrap them back
* into a `Cause`.
*
* **Details**
*
* - Returns a new `Cause`.
* - An empty array produces a cause equivalent to `empty`.
*
* **Gotchas**
*
* The `reasons` array is stored as provided. Treat the array as immutable
* after passing it to this function.
*
* **Example** (Building a cause from reasons)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* const reasons = [
*   Cause.makeFailReason("err1"),
*   Cause.makeFailReason("err2")
* ]
* Cause.fromReasons(reasons) // => Cause.combine(Cause.fail("err1"), Cause.fail("err2"))
* ```
*
* @see {@link combine} — merge two existing causes
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromReasons = causeFromReasons;
/**
* Creates a `Cause` containing a single `Die` reason with the
* given defect.
*
* **When to use**
*
* Use to construct a cause from an untyped defect or unexpected thrown value.
*
* **Example** (Creating a die cause)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* Cause.die("Unexpected") // => Cause.fromReasons([Cause.makeDieReason("Unexpected")])
* ```
*
* @see {@link fail} — for typed errors
* @see {@link interrupt} — for fiber interruptions
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var die$1 = causeDie;
/**
* Creates a standalone `Fail` reason (not wrapped in a `Cause`).
*
* **When to use**
*
* Use when constructing a standalone typed failure reason for
* {@link fromReasons} or direct comparison.
*
* **Example** (Creating a Fail reason)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* Cause.makeFailReason("error") // => Cause.fail("error").reasons[0]
* ```
*
* @see {@link makeDieReason} — create a `Die` reason
* @see {@link makeInterruptReason} — create an `Interrupt` reason
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var makeFailReason = (error) => new Fail(error);
/**
* Creates a standalone `Die` reason (not wrapped in a `Cause`).
*
* **When to use**
*
* Use when constructing a standalone defect reason for {@link fromReasons} or
* direct comparison.
*
* **Example** (Creating a Die reason)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* Cause.makeDieReason("bug") // => Cause.die("bug").reasons[0]
* ```
*
* @see {@link makeFailReason} — create a `Fail` reason
* @see {@link makeInterruptReason} — create an `Interrupt` reason
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var makeDieReason = (defect) => new Die(defect);
/**
* Returns `true` if every reason in the cause is an `Interrupt` (and
* there is at least one reason).
*
* **When to use**
*
* Use when you need to detect failures caused only by interruption.
*
* **Example** (Checking interrupt-only causes)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* Cause.hasInterruptsOnly(Cause.interrupt(123)) // => true
* Cause.hasInterruptsOnly(Cause.fail("error")) // => false
* Cause.hasInterruptsOnly(Cause.empty) // => false
* ```
*
* @see {@link hasInterrupts} — `true` if the cause contains *any* interrupts
*
* @stability stable
* @category predicates
* @since 4.0.0
*/
var hasInterruptsOnly = hasInterruptsOnly$1;
/**
* Transforms the typed error values inside a `Cause` using the
* provided function. Only `Fail` reasons are affected; `Die` and `Interrupt`
* reasons pass through unchanged.
*
* **When to use**
*
* Use to transform expected typed failures while preserving defects and
* interruptions unchanged.
*
* **Details**
*
* If at least one `Fail` reason exists, this returns a new `Cause`
* containing the mapped failures. If the cause has no `Fail` reasons, the
* original cause is returned unchanged.
*
* **Example** (Mapping errors to uppercase)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* const cause = Cause.fail("error")
* const mapped = Cause.map(cause, (e) => e.toUpperCase())
* const reason = mapped.reasons[0]
* if (Cause.isFailReason(reason)) {
*   reason.error // => "ERROR"
* }
* ```
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var map$2 = causeMap;
/**
* Returns a `Result` whose success value is the set of defined fiber IDs from
* the cause's `Interrupt` reasons. If the cause has no `Interrupt`
* reason, the failure value is the original cause.
*
* **When to use**
*
* Use when you need absence of interrupt reasons to fail with the original
* cause.
*
* **Gotchas**
*
* Interrupt reasons without a `fiberId` still count as interrupts, so the
* function succeeds with an empty `Set` when every interrupt reason has an
* undefined fiber ID.
*
* **Example** (Extracting interruptors with Result)
*
* ```ts import.meta.vitest
* import { Cause, Result } from "effect"
*
* Cause.filterInterruptors(Cause.interrupt(1)) // => Result.succeed(new Set([1]))
* ```
*
* @see {@link interruptors} — always-succeeding variant
*
* @stability stable
* @category filtering
* @since 4.0.0
*/
var filterInterruptors = causeFilterInterruptors;
/**
* Checks whether an arbitrary value is a `Done` signal.
*
* **Example** (Checking the runtime type)
*
* ```ts import.meta.vitest
* import { Cause } from "effect"
*
* Cause.isDone(Cause.Done()) // => true
* Cause.isDone("not done") // => false
* ```
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isDone = isDone$1;
/**
* Creates an Effect that fails with a `Done` error. Shorthand for
* `Effect.fail(Cause.Done(value))`.
*
* **When to use**
*
* Use when you model stream or queue completion through the error channel.
*
* **Example** (Failing with Done)
*
* ```ts import.meta.vitest
* import { Cause, Effect, Exit } from "effect"
*
* const program = Cause.done("finished")
*
* await Effect.runPromiseExit(program) // => Exit.fail(Cause.Done("finished"))
* ```
*
* @see {@link Done} — create the signal value without an Effect
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var done$1 = done$2;
/**
* Reads the annotations from a single `Reason` as a `Context`.
*
* **When to use**
*
* Use when you need tracing metadata (e.g. `StackTrace`) from
* a specific reason rather than the whole cause.
*
* **Example** (Reading reason annotations)
*
* ```ts import.meta.vitest
* import { Cause, Context } from "effect"
*
* class RequestId extends Context.Service<RequestId, string>()("RequestId") {}
*
* const reason = Cause.makeFailReason("error")
* const annotated = reason.annotate(Context.make(RequestId, "req-1"))
*
* Context.getOrUndefined(Cause.reasonAnnotations(annotated), RequestId) // => "req-1"
* ```
*
* @see {@link annotations} — merged annotations from all reasons in a cause
*
* @stability stable
* @category annotations
* @since 4.0.0
*/
var reasonAnnotations = reasonAnnotations$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Exit.js
/**
* Creates a successful Exit containing the given value.
*
* **When to use**
*
* Use when you need an Exit that contains a known success value.
*
* **Details**
*
* Returns a `Success<A>` with the provided value. Does not perform any
* computation.
*
* **Example** (Creating a successful Exit)
*
* ```ts import.meta.vitest
* import { Exit } from "effect"
*
* Exit.succeed(42) // => Exit.succeed(42)
* ```
*
* @see {@link fail} to create a failed Exit
* @see {@link void_ void} for a pre-allocated success with no value
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var succeed$3 = exitSucceed;
/**
* Creates a failed Exit from a Cause.
*
* **When to use**
*
* Use when you already have a `Cause<E>` and want to wrap it in an Exit
* for advanced error handling where you need full control over the Cause
* structure.
*
* **Details**
*
* Returns a `Failure<never, E>`. If you only have an error value, use
* {@link fail} instead.
*
* **Example** (Creating a failed Exit from a Cause)
*
* ```ts import.meta.vitest
* import { Cause, Exit } from "effect"
*
* Exit.failCause(Cause.fail("Something went wrong")) // => Exit.fail("Something went wrong")
* ```
*
* @see {@link fail} to create a Failure from a plain error value
* @see {@link die} to create a Failure from a defect
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var failCause$1 = exitFailCause;
/**
* Creates a failed Exit from a typed error value.
*
* **When to use**
*
* Use when you need to represent an expected typed failure as an `Exit`.
*
* **Details**
*
* The error is wrapped in a `Cause.Fail` internally.
*
* Returns a `Failure<never, E>`.
*
* **Example** (Creating a failed Exit)
*
* ```ts import.meta.vitest
* import { Exit } from "effect"
*
* Exit.fail("Something went wrong") // => Exit.fail("Something went wrong")
* ```
*
* @see {@link succeed} to create a successful Exit
* @see {@link die} to create a Failure from an unexpected defect
* @see {@link failCause} to create a Failure from a full Cause
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var fail$5 = exitFail;
var void_$1 = exitVoid;
/**
* Checks whether an Exit is a Success.
*
* **When to use**
*
* Use as a type guard to narrow `Exit<A, E>` to `Success<A, E>` and access the
* `value` property.
*
* **Example** (Narrowing to success)
*
* ```ts import.meta.vitest
* import { Exit } from "effect"
*
* const exit = Exit.succeed(42)
*
* if (Exit.isSuccess(exit)) {
*   exit.value // => 42
* }
* ```
*
* @see {@link isFailure} for the opposite check
* @see {@link match} for exhaustive pattern matching
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isSuccess = exitIsSuccess;
/**
* Checks whether an Exit is a Failure.
*
* **When to use**
*
* Use as a type guard to narrow `Exit<A, E>` to `Failure<A, E>` and access the
* `cause` property.
*
* **Example** (Narrowing to failure)
*
* ```ts import.meta.vitest
* import { Cause, Exit } from "effect"
*
* const exit = Exit.fail("error")
*
* if (Exit.isFailure(exit)) {
*   exit.cause // => Cause.fail("error")
* }
* ```
*
* @see {@link isSuccess} for the opposite check
* @see {@link match} for exhaustive pattern matching
*
* @stability stable
* @category guards
* @since 2.0.0
*/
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
/**
* Creates an empty `Deferred` synchronously outside the `Effect` runtime.
*
* **When to use**
*
* Use to allocate a `Deferred` synchronously when direct allocation outside
* `Effect` is required.
*
* **Example** (Creating a Deferred unsafely)
*
* ```ts import.meta.vitest
* import { Deferred } from "effect"
*
* const deferred = Deferred.makeUnsafe<number>()
* Deferred.isDoneUnsafe(deferred) // => false
* ```
*
* @stability stable
* @category unsafe
* @since 4.0.0
*/
var makeUnsafe$4 = () => new DeferredImpl();
/**
* Creates a new `Deferred`.
*
* **When to use**
*
* Use to allocate an empty `Deferred` inside an `Effect` workflow.
*
* **Example** (Creating a Deferred)
*
* ```ts import.meta.vitest
* import { Deferred, Effect } from "effect"
*
* const program = Effect.gen(function*() {
*   const deferred = yield* Deferred.make<number>()
*   yield* Deferred.succeed(deferred, 42)
*   return yield* Deferred.await(deferred)
* })
*
* await Effect.runPromise(program) // => 42
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var make$15 = () => sync$1(() => makeUnsafe$4());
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
/**
* Completes the `Deferred` with the specified `Exit` value, which will be
* propagated to all fibers waiting on the value of the `Deferred`.
*
* **When to use**
*
* Use to complete a `Deferred` from an already computed `Exit`.
*
* **Details**
*
* The returned effect succeeds with `true` when this call completed the
* `Deferred`, or `false` if it was already completed.
*
* **Example** (Completing a Deferred with an Exit)
*
* ```ts import.meta.vitest
* import { Deferred, Effect, Exit } from "effect"
*
* const program = Effect.gen(function*() {
*   const deferred = yield* Deferred.make<number>()
*   yield* Deferred.done(deferred, Exit.succeed(42))
*   return yield* Effect.exit(Deferred.await(deferred))
* })
*
* await Effect.runPromise(program) // => Exit.succeed(42)
* ```
*
* @see {@link complete} for completing from an effect and memoizing its result
* @see {@link completeWith} for storing an effect directly
* @see {@link succeed} for completing with a success value
* @see {@link failCause} for completing with a failure cause
*
* @stability stable
* @category completion
* @since 2.0.0
*/
var done = /* @__PURE__ */ dual(2, (self, effect) => sync$1(() => doneUnsafe(self, effect)));
/**
* Attempts to complete the `Deferred` synchronously with the specified
* completion effect.
*
* **When to use**
*
* Use to complete a `Deferred` synchronously in low-level code that already has
* the completion effect.
*
* **Details**
*
* This mutates the `Deferred` directly and should be reserved for low-level
* code; prefer the effectful completion APIs when possible. Returns `true` if
* this call completed the `Deferred`, or `false` if it was already completed.
*
* **Example** (Completing a Deferred unsafely)
*
* ```ts import.meta.vitest
* import { Deferred, Effect } from "effect"
*
* const deferred = Deferred.makeUnsafe<number>()
* Deferred.doneUnsafe(deferred, Effect.succeed(42)) // => true
* ```
*
* @stability stable
* @category unsafe
* @since 4.0.0
*/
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
/**
* Runs an `Effect` and attempts to complete a `Deferred` with the effect's
* result.
*
* **When to use**
*
* Use to pipe an effect result into a `Deferred` while preserving success,
* failure, defects, and interruption.
*
* **Details**
*
* If the effect succeeds, fails, dies, or is interrupted, that result is used
* as the attempted completion. The returned effect cannot fail; it succeeds
* with `true` if it completed the `Deferred`, or `false` if the `Deferred` was
* already completed.
*
* **Example** (Completing a Deferred from an effect result)
*
* ```ts import.meta.vitest
* import { Deferred, Effect } from "effect"
*
* const successEffect = Effect.succeed(42)
*
* const program = Effect.gen(function*() {
*   const deferred = yield* Deferred.make<number, string>()
*   const isCompleted = yield* Deferred.into(successEffect, deferred)
*   const value = yield* Deferred.await(deferred)
*   return [isCompleted, value]
* })
*
* await Effect.runPromise(program) // => [true, 42]
* ```
*
* @stability stable
* @category completion
* @since 4.0.0
*/
var into = /*#__PURE__*/ dual(2, (self, deferred) => uninterruptibleMask((restore) => flatMap$1(exit$1(restore(self)), (exit) => done(deferred, exit))));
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
* Creates a new `Scope` synchronously without wrapping it in an `Effect`.
* The finalizer strategy defaults to `"sequential"`.
*
* **When to use**
*
* Use when a scope must be allocated synchronously and the caller will close it
* manually.
*
* **Example** (Creating a scope synchronously)
*
* ```ts import.meta.vitest
* import { Effect, Exit, Scope } from "effect"
*
* const scope = Scope.makeUnsafe("sequential")
* const cleanups: Array<string> = []
* const program = Effect.gen(function*() {
*   yield* Scope.addFinalizer(scope, Effect.sync(() => cleanups.push("Cleanup")))
*   yield* Scope.close(scope, Exit.void)
* })
*
* Effect.runSync(program)
* cleanups // => ["Cleanup"]
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var makeUnsafe$3 = scopeMakeUnsafe;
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
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Layer.js
var TypeId$23 = "~effect/Layer";
var MemoMapTypeId = "~effect/Layer/MemoMap";
var makeMemoMapEntry = (memoMap, layer) => {
	const entry = {
		observers: 0,
		deferred: makeUnsafe$4(),
		scope: makeUnsafe$3(),
		finalizer: (exit) => suspend$1(() => {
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
	[TypeId$23]: {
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
	return onExit(build(memoMap, layerScope), (exit) => exit._tag === "Failure" ? close(layerScope, exit) : void_$2);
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
	map = /*#__PURE__*/ new Map();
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
		return suspend$1(() => {
			let deferred;
			return onExitPrimitive(suspend$1(() => {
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
/**
* Constructs a `MemoMap` synchronously so it can be used to build additional layers.
*
* **Example** (Creating a memo map unsafely)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* // Create a memo map for manual layer building
* const program = Effect.gen(function*() {
*   const memoMap = Layer.makeMemoMapUnsafe()
*   const scope = yield* Effect.scope
*
*   const dbLayer = Layer.succeed(Database, {
*     query: Effect.fn("Database.query")((sql: string) => Effect.succeed("result"))
*   })
*   const context = yield* Layer.buildWithMemoMap(dbLayer, memoMap, scope)
*
*   return Context.get(context, Database)
* })
*
* const database = Effect.runSync(Effect.scoped(program))
* Effect.runSync(database.query("SELECT 1")) // => "result"
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var makeMemoMapUnsafe = () => new MemoMapImpl();
/**
* Constructs a child `MemoMap` synchronously, allowing it to reuse layers
* already memoized in the parent while isolating any new layer allocations to
* the child map.
*
* **When to use**
*
* Use to synchronously fork a memo map for manual layer building when child
* builds should see parent memoized layers without writing newly built layers
* back to the parent.
*
* **Details**
*
* Layers listed in the `fresh` option (since 4.2.0) are never looked up in the
* parent. Each is built again the first time the child uses it, then memoized
* in the child.
*
* @see {@link forkMemoMap} for allocating the child memo map inside `Effect`
* @see {@link makeMemoMapUnsafe} for creating a root memo map without a parent
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var forkMemoMapUnsafe = (parent, options) => new MemoMapImpl(parent, options?.fresh ? new Set(options.fresh) : void 0);
/**
* Context service for the current `MemoMap` used in layer construction.
*
* **When to use**
*
* Use when building custom layer operations that need to access the current
* memoization map from the fiber context.
*
* **Details**
*
* This service wraps a `MemoMap` as a `Context.Service`, making it available
* for dependency injection during layer construction.
*
* @see {@link MemoMap} the memoization map type wrapped by this service
*
* @stability stable
* @category services
* @since 3.13.0
*/
var CurrentMemoMap = class CurrentMemoMap extends (/*#__PURE__*/ Service()("effect/Layer/CurrentMemoMap")) {
	static forkOrCreate(self, options) {
		const current = getOrUndefined(self, CurrentMemoMap);
		return current ? forkMemoMapUnsafe(current, options) : makeMemoMapUnsafe();
	}
};
/**
* Builds a layer into an `Effect` value, using the specified `MemoMap` to memoize
* the layer construction.
*
* **Example** (Building layers with an explicit memo map)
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
*
* // Build layers with explicit memoization control
* const program = Effect.gen(function*() {
*   const memoMap = yield* Layer.makeMemoMap
*   const scope = yield* Effect.scope
*
*   // Build database layer with memoization
*   const dbLayer = Layer.succeed(Database, {
*     query: Effect.fn("Database.query")((sql: string) => Effect.succeed("result"))
*   })
*   const dbContext = yield* Layer.buildWithMemoMap(dbLayer, memoMap, scope)
*
*   // Build logger layer with same memoization (reuses memo if same layer)
*   const loggerLayer = Layer.succeed(Logger, {
*     log: Effect.fn("Logger.log")((msg: string) => Effect.sync(() => logs.push(msg)))
*   })
*   const loggerContext = yield* Layer.buildWithMemoMap(
*     loggerLayer,
*     memoMap,
*     scope
*   )
*
*   return {
*     database: Context.get(dbContext, Database),
*     logger: Context.get(loggerContext, Logger)
*   }
* })
*
* const services = Effect.runSync(Effect.scoped(program))
* Effect.runSync(services.logger.log("ready"))
* logs // => ["ready"]
* ```
*
* @stability stable
* @category destructors
* @since 2.0.0
*/
var buildWithMemoMap = /*#__PURE__*/ dual(3, (self, memoMap, scope) => provideService(map$3(suspend$1(() => self.build(memoMap, scope)), add(CurrentMemoMap, memoMap)), CurrentMemoMap, memoMap));
/**
* Builds a layer using an explicit scope.
*
* **When to use**
*
* Use to control the lifetime of layer resources with a scope supplied by the
* caller.
*
* **Details**
*
* Resources created by the layer are released when the supplied scope is
* closed, unless a resource extends its own scope.
*
* **Example** (Building a layer with an explicit scope)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer, Scope } from "effect"
*
* class Database extends Context.Service<Database, {
*   readonly query: (sql: string) => Effect.Effect<string>
* }>()("Database") {}
*
* const logs: Array<string> = []
*
* // Build a layer with explicit scope control
* const program = Effect.gen(function*() {
*   const scope = yield* Effect.scope
*
*   const dbLayer = Layer.effect(Database, Effect.gen(function*() {
*     logs.push("Initializing database...")
*     yield* Scope.addFinalizer(
*       scope,
*       Effect.sync(() => logs.push("Database closed"))
*     )
*     return { query: Effect.fn("Database.query")((sql: string) => Effect.succeed(`Result: ${sql}`)) }
*   }))
*
*   // Build with specific scope - resources tied to this scope
*   const context = yield* Layer.buildWithScope(dbLayer, scope)
*   const database = Context.get(context, Database)
*
*   return yield* database.query("SELECT * FROM users")
*   // Database will be closed when scope is closed
* })
*
* Effect.runSync(Effect.scoped(program)) // => "Result: SELECT * FROM users"
* logs // => ["Initializing database...", "Database closed"]
* ```
*
* @stability stable
* @category destructors
* @since 2.0.0
*/
var buildWithScope = /*#__PURE__*/ dual(2, (self, scope) => withFiber$1((fiber) => buildWithMemoMap(self, CurrentMemoMap.forkOrCreate(fiber.context), scope)));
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
var succeed$2 = function() {
	if (arguments.length === 1) return (resource) => succeedContext(make$18(arguments[0], resource));
	return succeedContext(make$18(arguments[0], arguments[1]));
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
var succeedContext = (context) => fromBuildUnsafe(constant(succeed$4(context)));
var mergeAllEffect = (layers, memoMap, scope) => {
	const parentScope = forkUnsafe(scope, "parallel");
	return forEach(layers, (layer) => layer.build(memoMap, forkUnsafe(parentScope, "sequential")), { concurrency: layers.length }).pipe(map$3((context) => mergeAll$1(...context)));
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
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Clock.js
/**
* Returns an Effect that succeeds with the current Unix time in milliseconds.
*
* **When to use**
*
* Use to create wall-clock timestamps from the active `Clock` service with
* millisecond precision.
*
* **Gotchas**
*
* The value can move backward or forward when the system wall clock is
* corrected, so it is not suitable for measuring elapsed time.
*
* **Example** (Reading milliseconds)
*
* ```ts import.meta.vitest
* import { Clock, Effect } from "effect"
*
* const testClock: Clock.Clock = {
*   currentTimeMillisUnsafe: () => 1_000,
*   currentTimeMillis: Effect.succeed(1_000),
*   monotonicTimeNanosUnsafe: () => 1_000_000_000n,
*   monotonicTimeNanos: Effect.succeed(1_000_000_000n),
*   currentTimeNanosUnsafe: () => 1_000_000_000n,
*   currentTimeNanos: Effect.succeed(1_000_000_000n),
*   sleep: () => Effect.void
* }
*
* await Effect.runPromise(Effect.provideService(Clock.currentTimeMillis, Clock.Clock, testClock)) // => 1_000
* ```
*
* @see {@link currentTimeNanos} for nanosecond precision
* @see {@link monotonicTimeNanos} for measuring elapsed time
* @see {@link clockWith} for accessing the full Clock service
*
* @stability stable
* @category accessors
* @since 2.0.0
*/
var currentTimeMillis = currentTimeMillis$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/dateTime.js
/** @internal */
var TypeId$22 = "~effect/DateTime";
/** @internal */
var TimeZoneTypeId = "~effect/DateTime/TimeZone";
var Proto$7 = {
	[TypeId$22]: TypeId$22,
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
	...Proto$7,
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
	...Proto$7,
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
var sealedCaches = /*#__PURE__*/ new WeakMap();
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
/** @internal */
var isDateTime$1 = (u) => hasProperty(u, TypeId$22);
/** @internal */
var toDateUtc$1 = (self) => new Date(self.epochMilliseconds);
/** @internal */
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
	const date = /* @__PURE__ */ new Date(0);
	date.setUTCFullYear(bc ? 1 - year : year, Number(parts[0].value) - 1, Number(parts[1].value));
	date.setUTCHours(Number(parts[3].value), Number(parts[4].value), Number(parts[5].value), parts[6]?.type === "fractionalSecond" ? Number(parts[6].value) : (self.epochMilliseconds % 1e3 + 1e3) % 1e3);
	self.adjustedEpochMilliseconds = date.getTime();
	return date;
};
/** @internal */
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
/** @internal */
var zonedOffsetIso = (self) => offsetToString(zonedOffset(self));
/** @internal */
var toEpochMillis$1 = (self) => self.epochMilliseconds;
/** @internal */
var formatIsoOffset = (self) => {
	const date = toDate(self);
	return self._tag === "Utc" ? date.toISOString() : `${date.toISOString().slice(0, -1)}${zonedOffsetIso(self)}`;
};
/** @internal */
var formatIsoZoned = (self) => self.zone._tag === "Offset" ? formatIsoOffset(self) : `${formatIsoOffset(self)}[${self.zone.id}]`;
globalThis.String;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Pull.js
/**
* Models one low-level pull step for stream-like consumers.
*
* A `Pull<A, E, Done, R>` is an `Effect` that can produce one `A`, fail with an
* ordinary error `E`, or signal end-of-input with `Cause.Done<Done>`. The
* separate done signal lets low-level consumers distinguish normal completion
* from failure. This module includes type extractors and helpers for detecting,
* filtering, catching, converting, and matching done signals separately from
* ordinary failures.
*
* @stability stable
* @since 4.0.0
*/
/**
* Checks whether a `Cause.Reason` is a `Fail` reason whose error is a
* `Cause.Done` signal.
*
* **When to use**
*
* Use when you need to identify done completion reasons while traversing
* `cause.reasons`, before handling ordinary failures.
*
* @see {@link isDoneCause} for checking an entire `Cause` for any done reason
* @see {@link filterDone} for extracting the `Cause.Done` value from a `Cause`
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isDoneFailure = (failure) => failure._tag === "Fail" && isDone(failure.error);
/**
* Finds a `Cause.Done` failure in a `Cause`.
*
* **When to use**
*
* Use to separate `Cause.Done` completion from ordinary causes while preserving
* the typed done value.
*
* **Details**
*
* Returns a successful `Result` with the `Cause.Done` value when the cause
* contains a done signal and no other failures besides interruptions. When the
* done signal was merged with a real failure (for example a failing
* finalizer), the `Result` fails with the remaining cause, stripped of the
* done signal. Without a done signal the `Result` fails with the original
* cause.
*
* @stability stable
* @category filtering
* @since 4.0.0
*/
var filterDone = (cause) => {
	let done;
	let hasFailure = false;
	for (const reason of cause.reasons) if (isDoneFailure(reason)) done ??= reason.error;
	else if (reason._tag !== "Interrupt") hasFailure = true;
	if (done === void 0) return fail$7(cause);
	return hasFailure ? fail$7(fromReasons(cause.reasons.filter((reason) => !isDoneFailure(reason)))) : succeed$5(done);
};
/**
* Pattern matches on a Pull, handling success, failure, and done cases.
*
* **When to use**
*
* Use to handle all three `Pull` outcomes with effectful handlers.
*
* **Example** (Matching Pull outcomes)
*
* ```ts import.meta.vitest
* import { Cause, Effect, Pull } from "effect"
*
* const pull = Cause.done("stream ended")
*
* const result = Pull.matchEffect(pull, {
*   onSuccess: (value) => Effect.succeed(`Got value: ${value}`),
*   onFailure: (cause) => Effect.succeed(`Got error: ${cause}`),
*   onDone: (leftover) => Effect.succeed(`Stream halted with: ${leftover}`)
* })
*
* await Effect.runPromise(result) // => "Stream halted with: stream ended"
* ```
*
* @stability stable
* @category pattern matching
* @since 4.0.0
*/
var matchEffect$1 = /*#__PURE__*/ dual(2, (self, options) => matchCauseEffect(self, {
	onSuccess: options.onSuccess,
	onFailure: (cause) => {
		const halt = filterDone(cause);
		return !isFailure$1(halt) ? options.onDone(halt.success.value) : options.onFailure(halt.failure);
	}
}));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Schedule.js
var TypeId$21 = "~effect/Schedule";
/**
* Context reference containing metadata for the currently running schedule step.
*
* **Details**
*
* Repeat, retry, stream, and channel scheduling operations provide this service
* to effects run between schedule steps. The default value contains undefined
* input and output values, zero duration, and zeroed timing fields before any
* schedule step has produced metadata.
*
* @stability stable
* @category services
* @since 4.0.0
*/
var CurrentMetadata = /*#__PURE__*/ Reference("effect/Schedule/CurrentMetadata", { defaultValue: /*#__PURE__*/ constant({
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
	[TypeId$21]: {
		_Out: identity,
		_In: identity,
		_Env: identity
	},
	pipe() {
		return pipeArguments(this, arguments);
	}
};
/**
* Type guard that checks if a value is a Schedule.
*
* **Example** (Checking for schedules)
*
* ```ts import.meta.vitest
* import { Schedule } from "effect"
*
* const schedule = Schedule.exponential("100 millis")
* const notSchedule = { foo: "bar" }
*
* Schedule.isSchedule(schedule) // => true
* Schedule.isSchedule(notSchedule) // => false
* Schedule.isSchedule(null) // => false
* Schedule.isSchedule(undefined) // => false
* ```
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isSchedule = (u) => hasProperty(u, TypeId$21);
/**
* Creates a Schedule from a step function that returns a Pull.
*
* **Example** (Creating a custom schedule from a step function)
*
* ```ts import.meta.vitest
* import { Cause, Duration, Effect, Schedule } from "effect"
*
* const schedule = Schedule.fromStep(Effect.sync(() => {
*   let count = 0
*
*   return (_now: number, _input: string) => {
*     if (count >= 3) {
*       return Cause.done(count)
*     }
*     return Effect.succeed([count++, Duration.millis(100)] as [number, Duration.Duration])
*   }
* }))
*
* const program = Effect.gen(function*() {
*   const step = yield* Schedule.toStep(schedule)
*   const [output] = yield* step(0, "input")
*   return output
* })
*
* await Effect.runPromise(program) // => 0
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
/**
* Creates a Schedule from a step function that receives metadata about the schedule's execution.
*
* **Example** (Creating a metadata-aware schedule)
*
* ```ts import.meta.vitest
* import { Cause, Duration, Effect, Schedule } from "effect"
*
* const firstThreeInputs = Schedule.fromStepWithMetadata(Effect.succeed((metadata: Schedule.InputMetadata<string>) => {
*   if (metadata.attempt > 3) {
*     return Cause.done("finished")
*   }
*
*   return Effect.succeed([
*     `attempt ${metadata.attempt}: ${metadata.input}`,
*     Duration.millis(250)
*   ] as [string, Duration.Duration])
* }))
*
* const program = Effect.gen(function*() {
*   const step = yield* Schedule.toStep(firstThreeInputs)
*   const [output] = yield* step(0, "input")
*   return output
* })
*
* await Effect.runPromise(program) // => "attempt 1: input"
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var fromStepWithMetadata = (step) => fromStep(map$3(step, (f) => {
	const meta = metadataFn();
	return (now, input) => f(meta(now, input));
}));
/**
* Extracts the step function from a Schedule.
*
* **Example** (Extracting a schedule step function)
*
* ```ts import.meta.vitest
* import { Duration, Effect, Schedule } from "effect"
*
* // Extract step function from an existing schedule
* const schedule = Schedule.exponential("100 millis").pipe(Schedule.upTo({ times: 3 }))
*
* const program = Effect.gen(function*() {
*   const stepFn = yield* Schedule.toStep(schedule)
*
*   // Use the step function directly for custom logic. The timestamp is
*   // supplied by the caller, so tests can pass a deterministic value.
*   const now = 0
*   return yield* stepFn(now, "input")
* })
*
* await Effect.runPromise(program) // => [Duration.millis(100), Duration.millis(100)]
* ```
*
* @stability stable
* @category destructors
* @since 4.0.0
*/
var toStep = (schedule) => catchCause$1(schedule.step, (cause) => succeed$4(() => failCause$2(cause)));
/**
* Extracts a step function from a `Schedule` that sleeps for each computed
* delay and returns metadata for the completed step.
*
* **When to use**
*
* Use to drive a schedule manually while preserving the computed output,
* delay, input, attempt, and elapsed timing metadata for each step.
*
* **Details**
*
* The returned step reads the current time from `Clock` when invoked, calls the
* schedule step with that timestamp and input, sleeps for the returned
* duration, and then yields `Metadata`.
*
* @see {@link toStep} for manually supplying the timestamp and handling the returned delay yourself
* @see {@link toStepWithSleep} for the same automatic sleeping behavior when only the schedule output is needed
*
* @stability stable
* @category destructors
* @since 4.0.0
*/
var toStepWithMetadata = (schedule) => clockWith((clock) => map$3(toStep(schedule), (step) => {
	const metaFn = metadataFn();
	return (input) => suspend$1(() => {
		const now = clock.currentTimeMillisUnsafe();
		return flatMap$1(step(now, input), ([output, duration]) => {
			const meta = metaFn(now, input);
			meta.output = output;
			meta.duration = duration;
			return as$1(sleep$1(duration), meta);
		});
	});
}));
/**
* Returns a new `Schedule` that outputs the inputs of the specified schedule.
*
* **Example** (Passing inputs through as outputs)
*
* ```ts import.meta.vitest
* import { Effect, Schedule } from "effect"
*
* const inputSchedule = Schedule.passthrough(
*   Schedule.exponential("100 millis").pipe(Schedule.upTo({ times: 3 }))
* )
* const program = Effect.gen(function*() {
*   const step = yield* Schedule.toStep(inputSchedule)
*   const [output] = yield* step(0, "input")
*   return output
* })
*
* await Effect.runPromise(program) // => "input"
* ```
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var passthrough$2 = (self) => fromStep(map$3(toStep(self), (step) => (now, input) => matchEffect$1(step(now, input), {
	onSuccess: (result) => succeed$4([input, result[1]]),
	onFailure: failCause$2,
	onDone: () => done$1(input)
})));
/**
* Returns a schedule that recurs continuously, each repetition spaced the
* specified duration from the last run.
*
* **When to use**
*
* Use when each delay should start after the previous action completes.
*
* **Example** (Repeating with fixed spacing)
*
* ```ts import.meta.vitest
* import { Duration, Effect, Schedule } from "effect"
*
* const program = Effect.gen(function*() {
*   const step = yield* Schedule.toStep(Schedule.spaced("2 seconds"))
*   return yield* step(0, undefined)
* })
*
* await Effect.runPromise(program) // => [0, Duration.seconds(2)]
* ```
*
* @see {@link fixed} for recurrence aligned to a regular cadence
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var spaced = (duration) => {
	const decoded = fromInputUnsafe$1(duration);
	return fromStepWithMetadata(succeed$4((meta) => succeed$4([meta.attempt - 1, decoded])));
};
var while_ = /*#__PURE__*/ dual(2, (self, predicate) => fromStep(map$3(toStep(self), (step) => {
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
/**
* Returns a new `Schedule` that will recur forever.
*
* **Details**
*
* The output of the schedule is the current count of its repetitions thus far
* (i.e. `0, 1, 2, ...`).
*
* **Example** (Repeating forever)
*
* ```ts import.meta.vitest
* import { Effect, Schedule } from "effect"
* import { TestClock } from "effect/testing"
*
* const executions: Array<number> = []
* const schedule = Schedule.forever.pipe(Schedule.upTo({ times: 2 }))
* const program = Effect.sync(() => executions.push(executions.length + 1)).pipe(
*   Effect.repeat(schedule),
*   Effect.as(executions)
* )
*
* await Effect.runPromise(Effect.provide(program, TestClock.layer())) // => [1, 2, 3]
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var forever = /*#__PURE__*/ spaced(zero$1);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/layer.js
var provideLayer = (self, layer, options) => scopedWith((scope) => flatMap$1(options?.local ? buildWithMemoMap(layer, makeMemoMapUnsafe(), scope) : buildWithScope(layer, scope), (context) => provideContext(self, context)));
/** @internal */
var provide$1 = /*#__PURE__*/ dual((args) => isEffect$1(args[0]), (self, source, options) => isContext(source) ? provideContext(self, source) : provideLayer(self, Array.isArray(source) ? mergeAll(...source) : source, options));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schedule.js
/** @internal */
var repeatOrElse = /*#__PURE__*/ dual(3, (self, schedule, orElse) => flatMap$1(toStepWithMetadata(schedule), (step) => {
	let meta = CurrentMetadata.defaultValue();
	const loop = (input) => matchEffect$1(step(input), {
		onSuccess(meta_) {
			meta = meta_;
			return flatMap$1(provideService(self, CurrentMetadata, meta), loop);
		},
		onFailure: failCause$2,
		onDone: succeed$4
	});
	return catchCauseFilter(flatMap$1(provideService(self, CurrentMetadata, meta), loop), findRecoverableError, (error) => orElse(error, meta.attempt === 0 ? none() : some(meta)));
}));
/** @internal */
var repeat$1 = /*#__PURE__*/ dual(2, (self, options) => {
	return repeatOrElse(self, typeof options === "function" ? options(identity) : isSchedule(options) ? options : buildFromOptions(options), fail$6);
});
var passthroughForever = /*#__PURE__*/ passthrough$2(forever);
/** @internal */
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
var TypeId$20 = "~effect/MutableHashMap";
var MutableHashMapProto = {
	[TypeId$20]: TypeId$20,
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
/**
* Creates an empty MutableHashMap.
*
* **When to use**
*
* Use to create a fresh mutable map before adding entries over time.
*
* **Details**
*
* Each call returns a new empty map instance.
*
* **Example** (Creating an empty map)
*
* ```ts import.meta.vitest
* import { MutableHashMap } from "effect"
*
* const map = MutableHashMap.empty<string, number>()
*
* // Add some entries
* MutableHashMap.set(map, "key1", 42)
* MutableHashMap.set(map, "key2", 100)
*
* MutableHashMap.size(map) // => 2
* ```
*
* @see {@link make} for creating a map from explicit entries
* @see {@link fromIterable} for creating a map from an iterable of entries
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var empty$1 = () => {
	const self = Object.create(MutableHashMapProto);
	self.backing = /* @__PURE__ */ new Map();
	self.buckets = /* @__PURE__ */ new Map();
	return self;
};
/**
* Looks up a key in the `MutableHashMap` safely.
*
* **When to use**
*
* Use to safely read a `MutableHashMap` value for a key as an `Option`.
*
* **Details**
*
* Returns `Some(value)` when an equal key is present and `None` when the key is
* absent.
*
* **Example** (Getting a value)
*
* ```ts import.meta.vitest
* import { MutableHashMap, Option } from "effect"
*
* const map = MutableHashMap.make(["key1", 42], ["key2", 100])
*
* MutableHashMap.get(map, "key1") // => Option.some(42)
* MutableHashMap.get(map, "key3") // => Option.none()
*
* // Pipe-able version
* MutableHashMap.get("key1")(map) // => Option.some(42)
* ```
*
* @see {@link has} for checking only whether a key is present
* @see {@link set} for inserting or replacing a value by key
*
* @stability stable
* @category getters
* @since 2.0.0
*/
var get = /*#__PURE__*/ dual(2, (self, key) => {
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
/**
* Checks whether the MutableHashMap contains the specified key.
*
* **When to use**
*
* Use to test whether a key is present in a `MutableHashMap` without reading
* its value.
*
* **Example** (Checking for a key)
*
* ```ts import.meta.vitest
* import { MutableHashMap } from "effect"
*
* const map = MutableHashMap.make(["key1", 42], ["key2", 100])
*
* MutableHashMap.has(map, "key1") // => true
* MutableHashMap.has(map, "key3") // => false
*
* // Pipe-able version
* MutableHashMap.has("key1")(map) // => true
* ```
*
* @see {@link get} for reading the value as an `Option`
*
* @stability stable
* @category predicates
* @since 2.0.0
*/
var has = /*#__PURE__*/ dual(2, (self, key) => isSome(get(self, key)));
/**
* Sets a key-value pair in the MutableHashMap, mutating the map in place.
* If the key already exists, its value is updated.
*
* **When to use**
*
* Use to insert a new `MutableHashMap` entry or replace an existing entry in
* place.
*
* **Example** (Setting key-value pairs)
*
* ```ts import.meta.vitest
* import { MutableHashMap, Option } from "effect"
*
* const map = MutableHashMap.empty<string, number>()
*
* // Add new entries
* MutableHashMap.set(map, "key1", 42)
* MutableHashMap.set(map, "key2", 100)
*
* MutableHashMap.get(map, "key1") // => Option.some(42)
* MutableHashMap.size(map) // => 2
*
* // Update existing entry
* MutableHashMap.set(map, "key1", 999)
* MutableHashMap.get(map, "key1") // => Option.some(999)
*
* // Pipe-able version
* MutableHashMap.set("key3", 300)(map)
* MutableHashMap.size(map) // => 3
* ```
*
* @see {@link modify} for updating an existing value with a function
* @see {@link modifyAt} for setting or removing based on the current optional value
* @see {@link remove} for deleting an entry by key
*
* @stability stable
* @category mutations
* @since 2.0.0
*/
var set = /*#__PURE__*/ dual(3, (self, key, value) => {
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
/**
* Removes the specified key from the MutableHashMap, mutating the map in place.
* If the key doesn't exist, the map remains unchanged.
*
* **When to use**
*
* Use to delete one key from a mutable hash map in place.
*
* **Example** (Removing a key)
*
* ```ts import.meta.vitest
* import { MutableHashMap } from "effect"
*
* const map = MutableHashMap.make(
*   ["key1", 42],
*   ["key2", 100],
*   ["key3", 200]
* )
*
* MutableHashMap.size(map) // => 3
*
* // Remove existing key
* MutableHashMap.remove(map, "key2")
* MutableHashMap.size(map) // => 2
* MutableHashMap.has(map, "key2") // => false
*
* // Remove non-existent key (no effect)
* MutableHashMap.remove(map, "nonexistent")
* MutableHashMap.size(map) // => 2
*
* // Pipe-able version
* MutableHashMap.remove("key1")(map)
* MutableHashMap.size(map) // => 1
* ```
*
* @see {@link clear} for removing all entries
* @see {@link modifyAt} for conditionally removing based on the current value
*
* @stability stable
* @category mutations
* @since 2.0.0
*/
var remove = /*#__PURE__*/ dual(2, (self, key_) => {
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
/**
* Checks whether a value is an `Effect`.
*
* **Example** (Checking whether a value is an Effect)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* Effect.isEffect(Effect.succeed(1)) // => true
* Effect.isEffect("hello") // => false
* ```
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isEffect = isEffect$1;
/**
* Combines an iterable or record of effects into one effect whose success shape
* follows the input.
*
* **When to use**
*
* Use to run a known collection of effects and collect results in the same
* tuple, iterable, or record shape.
*
* **Details**
*
* Tuple and iterable inputs collect results in order. Record inputs collect
* results under the same keys. By default, the combined effect fails on the
* first failure; with concurrent execution, effects that have already started
* may be interrupted, while effects not yet started are skipped.
* Record inputs use own enumerable string and symbol properties.
* Non-enumerable and inherited properties are ignored.
*
* Options:
*
* Use `concurrency` to control sequential or concurrent execution. Use
* `mode: "result"` to run every effect and collect each success or failure as a
* `Result` in the same output shape. Use `discard: true` to ignore successful
* values and return `void`.
*
* With concurrent execution, a failure requests interruption of other effects
* that have already started. The returned effect waits for those fibers to finish,
* including their finalizers. Uninterruptible regions can delay completion.
* This fail-fast behavior does not apply to `mode: "result"`. Concurrent
* effects inherit the surrounding region's interruptibility.
*
* **Gotchas**
*
* Waiting for fiber cleanup does not ensure external work stops: a Promise
* can keep running unless the operation honors cancellation. Fibers started
* with `forkDetach` are not awaited.
*
* **Example** (Collecting tuple results in order)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const tupleOfEffects = [
*   Effect.succeed(42),
*   Effect.succeed("Hello")
* ] as const
*
* //      ┌─── Effect<[number, string], never, never>
* //      ▼
* const resultsAsTuple = Effect.all(tupleOfEffects)
*
* await Effect.runPromise(resultsAsTuple) // => [42, "Hello"]
* ```
*
* **Example** (Collecting iterable results in order)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const iterableOfEffects: Iterable<Effect.Effect<number>> = [1, 2, 3].map(
*   Effect.succeed
* )
*
* //      ┌─── Effect<number[], never, never>
* //      ▼
* const resultsAsArray = Effect.all(iterableOfEffects)
*
* await Effect.runPromise(resultsAsArray) // => [1, 2, 3]
* ```
*
* **Example** (Collecting struct results by key)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const structOfEffects = {
*   a: Effect.succeed(42),
*   b: Effect.succeed("Hello")
* }
*
* //      ┌─── Effect<{ a: number; b: string; }, never, never>
* //      ▼
* const resultsAsStruct = Effect.all(structOfEffects)
*
* await Effect.runPromise(resultsAsStruct) // => { a: 42, b: "Hello" }
* ```
*
* **Example** (Collecting record results by key)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const recordOfEffects: Record<string, Effect.Effect<number>> = {
*   key1: Effect.succeed(1),
*   key2: Effect.succeed(2)
* }
*
* //      ┌─── Effect<{ [x: string]: number; }, never, never>
* //      ▼
* const resultsAsRecord = Effect.all(recordOfEffects)
*
* await Effect.runPromise(resultsAsRecord) // => { key1: 1, key2: 2 }
* ```
*
* **Example** (Stopping on the first failure)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
* const output: Array<unknown> = []
* const record = (value: unknown) => Effect.sync(() => { output.push(value) })
*
* const program = Effect.all([
*   Effect.succeed("Task1").pipe(Effect.tap(record)),
*   Effect.fail("Task2: Oh no!").pipe(Effect.tap(record)),
*   // Won't execute due to earlier failure
*   Effect.succeed("Task3").pipe(Effect.tap(record))
* ])
*
* const outcome = await Effect.runPromiseExit(program)
* const observation = [output, outcome] // => [["Task1"], Exit.fail("Task2: Oh no!")]
* ```
*
* @see {@link forEach} for iterating over elements and applying an effect.
* @stability stable
* @category collecting
* @since 2.0.0
*/
var all$1 = all$2;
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
var succeed$1 = succeed$4;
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
var void_ = void_$2;
/**
* Creates an `Effect` from a callback-based asynchronous API.
*
* **When to use**
*
* Use when you need to integrate APIs that complete through callbacks instead
* of returning a `Promise`.
*
* **Details**
*
* The registration function receives a `resume` callback and, if it declares
* a second parameter, an `AbortSignal` that is aborted if the fiber is
* interrupted. Call `resume` at most once with the effect that should complete
* the fiber; later calls are ignored. Return an optional cleanup effect from
* the registration function to run if the fiber is interrupted.
*
* Pass `blockedOn` when only the program itself can complete the wait, as in
* a custom synchronization primitive. A `Supervisor` receives it in
* `onBlock` while the fiber waits; without it, `onBlock` receives
* `undefined`.
*
* **Gotchas**
*
* The parameter check reads the registration function's `length` property,
* which must be at least `2` and does not count a rest parameter or any
* parameter from the first default value onward. `(...args) => ...` and
* `(resume, signal = fallback) => ...` therefore receive `undefined` instead
* of a signal, as do wrappers that forward arguments through rest parameters.
* Declare both as ordinary parameters: `(resume, signal) => ...`.
*
* **Example** (Integrating callback APIs)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* const fromCallback = (message: string) =>
*   Effect.callback<void>((resume) => {
*     queueMicrotask(() => {
*       void output.push(message)
*       resume(Effect.void)
*     })
*   })
*
* await Effect.runPromise(fromCallback("callback completed"))
* output // => ["callback completed"]
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var callback = callback$1;
/**
* Provides a way to write effectful code using generator functions, simplifying
* control flow and error handling.
*
* **When to use**
*
* Use when you want to write effectful code that looks and behaves like
* synchronous code, while still handling asynchronous tasks, errors, and complex
* control flow such as loops and conditions.
*
* Generator functions work similarly to `async/await` but keep errors,
* requirements, and interruption in the Effect type. You can `yield*` values
* from effects and return the final result at the end.
*
* **Example** (Sequencing effects with generators)
*
* ```ts import.meta.vitest
* import { Data, Effect } from "effect"
*
* class DiscountRateError extends Data.TaggedError("DiscountRateError")<{}> {}
*
* const addServiceCharge = (amount: number) => amount + 1
*
* const applyDiscount = (
*   total: number,
*   discountRate: number
* ): Effect.Effect<number, DiscountRateError> =>
*   discountRate === 0
*     ? Effect.fail(new DiscountRateError())
*     : Effect.succeed(total - (total * discountRate) / 100)
*
* const fetchTransactionAmount = Effect.promise(() => Promise.resolve(100))
*
* const fetchDiscountRate = Effect.promise(() => Promise.resolve(5))
*
* export const program = Effect.gen(function*() {
*   const transactionAmount = yield* fetchTransactionAmount
*   const discountRate = yield* fetchDiscountRate
*   const discountedAmount = yield* applyDiscount(
*     transactionAmount,
*     discountRate
*   )
*   const finalAmount = addServiceCharge(discountedAmount)
*   return `Final amount to charge: ${finalAmount}`
* })
*
* await Effect.runPromise(program) // => "Final amount to charge: 96"
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var gen = gen$1;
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
var fail$4 = fail$6;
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
var failCause = failCause$2;
/**
* Creates an `Effect` that represents a failure with a `Cause` computed lazily.
*
* **When to use**
*
* Use to defer computing a full `Cause` until the effect is run.
*
* **Details**
*
* The cause-producing function is evaluated each time the effect is executed.
*
* **Example** (Lazily creating a Cause)
*
* ```ts import.meta.vitest
* import { Cause, Effect } from "effect"
*
* const program = Effect.failCauseSync(() =>
*   Cause.fail("Error computed at runtime")
* )
*
* Effect.runSync(Effect.flip(program)) // => "Error computed at runtime"
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var failCauseSync = failCauseSync$1;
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
var die = die$2;
var try_ = try_$1;
/**
* Provides access to the current fiber within an effect computation.
*
* **Example** (Reading the current fiber)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const program = Effect.withFiber((fiber) => Effect.succeed(typeof fiber.id))
*
* Effect.runSync(program) // => "number"
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var withFiber = withFiber$1;
/**
* Converts a `Result` to an `Effect`.
*
* **Example** (Converting a Result into an Effect)
*
* ```ts import.meta.vitest
* import { Effect, Result } from "effect"
* const output: Array<unknown> = []
*
* const success = Result.succeed(42)
* const failure = Result.fail("Something went wrong")
*
* const effect1 = Effect.fromResult(success)
* const effect2 = Effect.fromResult(failure)
*
* void output.push(Effect.runSync(effect1))
* void output.push(Effect.runSync(Effect.flip(effect2)))
* output // => [42, "Something went wrong"]
* ```
*
* @stability stable
* @category converting
* @since 4.0.0
*/
var fromResult = fromResult$1;
/**
* Chains effects to produce new `Effect` instances, useful for combining
* operations that depend on previous results.
*
* **When to use**
*
* Use when you need to chain multiple effects, ensuring that each
* step produces a new `Effect` while flattening any nested effects that may
* occur.
*
* **Details**
*
* `flatMap` lets you sequence effects so that the result of one effect can be
* used in the next step. It is similar to `flatMap` used with arrays but works
* specifically with `Effect` instances, allowing you to avoid deeply nested
* effect structures.
*
* Since effects are immutable, `flatMap` always returns a new effect instead of
* changing the original one.
*
* **Example** (Choosing flatMap syntax variants)
*
* ```ts import.meta.vitest
* import { Effect, pipe } from "effect"
* const output: Array<unknown> = []
*
* const myEffect = Effect.succeed(1)
* const transformation = (n: number) => Effect.succeed(n + 1)
*
* const flatMappedWithPipe = pipe(myEffect, Effect.flatMap(transformation))
* const flatMappedWithDataFirst = Effect.flatMap(myEffect, transformation)
* const flatMappedWithMethod = myEffect.pipe(Effect.flatMap(transformation))
*
* void output.push(Effect.runSync(Effect.all([
*   flatMappedWithPipe,
*   flatMappedWithDataFirst,
*   flatMappedWithMethod
* ])))
* output // => [[2, 2, 2]]
* ```
*
* **Example** (Sequencing dependent effects)
*
* ```ts import.meta.vitest
* import { Data, Effect, pipe } from "effect"
*
* class DiscountRateError extends Data.TaggedError("DiscountRateError")<{}> {}
*
* // Function to apply a discount safely to a transaction amount
* const applyDiscount = (
*   total: number,
*   discountRate: number
* ): Effect.Effect<number, DiscountRateError> =>
*   discountRate === 0
*     ? Effect.fail(new DiscountRateError())
*     : Effect.succeed(total - (total * discountRate) / 100)
*
* // Simulated asynchronous task to fetch a transaction amount from database
* const fetchTransactionAmount = Effect.promise(() => Promise.resolve(100))
*
* // Chaining the fetch and discount application using `flatMap`
* const finalAmount = pipe(
*   fetchTransactionAmount,
*   Effect.flatMap((amount) => applyDiscount(amount, 5))
* )
*
* await Effect.runPromise(finalAmount) // => 95
* ```
*
* @see {@link tap} for a version that ignores the result of the effect.
* @stability stable
* @category sequencing
* @since 2.0.0
*/
var flatMap = flatMap$1;
/**
* Runs this effect and then runs another effect, optionally using the first
* effect's success value to choose the next effect.
*
* **When to use**
*
* Use when you need one effect to run after another and the second effect may
* depend on the first effect's success value.
*
* **Details**
*
* When the second argument is an `Effect`, the first success value is discarded
* and the returned effect produces the second effect's value. When the second
* argument is a function, it receives the first success value and must return
* the next `Effect`.
*
* Failures or requirements from either effect are preserved in the returned
* effect.
*
* **Example** (Choosing andThen syntax variants)
*
* ```ts import.meta.vitest
* import { Effect, pipe } from "effect"
* const output: Array<unknown> = []
*
* const myEffect = Effect.succeed(1)
* const anotherEffect = Effect.succeed("done")
*
* const transformedWithPipe = pipe(myEffect, Effect.andThen(anotherEffect))
* const transformedWithDataFirst = Effect.andThen(myEffect, anotherEffect)
* const transformedWithMethod = myEffect.pipe(Effect.andThen(anotherEffect))
*
* void output.push(Effect.runSync(Effect.all([
*   transformedWithPipe,
*   transformedWithDataFirst,
*   transformedWithMethod
* ])))
* output // => [['done', 'done', 'done']]
* ```
*
* **Example** (Sequencing a discount calculation after fetching a total)
*
* ```ts import.meta.vitest
* import { Data, Effect, pipe } from "effect"
*
* class DiscountRateError extends Data.TaggedError("DiscountRateError")<{}> {}
*
* // Function to apply a discount safely to a transaction amount
* const applyDiscount = (
*   total: number,
*   discountRate: number
* ): Effect.Effect<number, DiscountRateError> =>
*   discountRate === 0
*     ? Effect.fail(new DiscountRateError())
*     : Effect.succeed(total - (total * discountRate) / 100)
*
* // Simulated asynchronous task to fetch a transaction amount from database
* const fetchTransactionAmount = Effect.promise(() => Promise.resolve(100))
*
* // Using Effect.map and Effect.flatMap
* const result1 = pipe(
*   fetchTransactionAmount,
*   Effect.map((amount) => amount * 2),
*   Effect.flatMap((amount) => applyDiscount(amount, 5))
* )
*
* await Effect.runPromise(result1) // => 190
*
* // Using Effect.andThen
* const result2 = pipe(
*   fetchTransactionAmount,
*   Effect.andThen((amount) => Effect.succeed(amount * 2)),
*   Effect.andThen((amount) => applyDiscount(amount, 5))
* )
*
* await Effect.runPromise(result2) // => 190
* ```
*
* @stability stable
* @category sequencing
* @since 2.0.0
*/
var andThen = andThen$1;
/**
* Converts success to `Option.some` and failure to `Option.none`.
*
* **When to use**
*
* Use when you only care whether an effect succeeds and want recoverable
* failures represented as `Option.none`.
*
* **Details**
*
* Success values become `Option.some`, recoverable failures become
* `Option.none`, and defects still fail the effect.
*
* **Gotchas**
*
* `option` only captures typed, recoverable failures as `Option.none`. If the
* cause contains a defect, nothing is captured and every typed error is
* converted to a defect, preserving reason order and interrupts. A cause with
* only interruptions still fails the effect, but an interruption alongside a
* typed error does not prevent capture. The effect succeeds with
* `Option.none()` and the interruption is discarded.
*
* `option` also discards typed failure values. Use `result` if the failure
* value matters.
*
* **Example** (Capturing success or failure as Option)
*
* ```ts import.meta.vitest
* import { Effect, Option } from "effect"
*
* const program = Effect.all([
*   Effect.option(Effect.succeed(1)),
*   Effect.option(Effect.fail("missing"))
* ])
*
* Effect.runSync(program) // => [Option.some(1), Option.none()]
* ```
*
* @see {@link result} for a version that uses `Result` instead.
* @see {@link exit} for a version that encapsulates both recoverable errors and defects in an `Exit`.
*
* @stability stable
* @category error handling
* @since 2.0.0
*/
var option$1 = option$2;
/**
* Transforms the value inside an effect by applying a function to it.
*
* **When to use**
*
* Use to transform an effect's success value with a function that returns a
* plain value, producing a new effect without changing the original effect's
* typed error or context requirements.
*
* **Details**
*
* `map` takes a function and applies it to the value contained within an
* effect, creating a new effect with the transformed value.
*
* It's important to note that effects are immutable, meaning that the original
* effect is not modified. Instead, a new effect is returned with the updated
* value.
*
* **Example** (Choosing map syntax variants)
*
* ```ts import.meta.vitest
* import { Effect, pipe } from "effect"
* const output: Array<unknown> = []
*
* const myEffect = Effect.succeed(1)
* const transformation = (n: number) => n + 1
*
* const mappedWithPipe = pipe(myEffect, Effect.map(transformation))
* const mappedWithDataFirst = Effect.map(myEffect, transformation)
* const mappedWithMethod = myEffect.pipe(Effect.map(transformation))
*
* void output.push(Effect.runSync(Effect.all([
*   mappedWithPipe,
*   mappedWithDataFirst,
*   mappedWithMethod
* ])))
* output // => [[2, 2, 2]]
* ```
*
* **Example** (Adding a service charge)
*
* ```ts import.meta.vitest
* import { Effect, pipe } from "effect"
*
* const addServiceCharge = (amount: number) => amount + 1
*
* const fetchTransactionAmount = Effect.promise(() => Promise.resolve(100))
*
* const finalAmount = pipe(
*   fetchTransactionAmount,
*   Effect.map(addServiceCharge)
* )
*
* await Effect.runPromise(finalAmount) // => 101
* ```
*
* @see {@link mapError} for a version that operates on the error channel.
* @see {@link mapBoth} for a version that operates on both channels.
* @see {@link flatMap} or {@link andThen} for a version that can return a new effect.
* @stability stable
* @category mapping
* @since 2.0.0
*/
var map$1 = map$3;
/**
* Replaces the value inside an effect with a constant value.
*
* **When to use**
*
* Use to replace a successful value with a constant while preserving failures
* and requirements.
*
* **Details**
*
* `as` allows you to ignore the original value inside an effect and
* replace it with a new constant value.
*
* **Example** (Replacing a success value)
*
* ```ts import.meta.vitest
* import { Effect, pipe } from "effect"
*
* // Replaces the value 5 with the constant "new value"
* const program = pipe(Effect.succeed(5), Effect.as("new value"))
*
* Effect.runSync(program) // => "new value"
* ```
*
* @see {@link map} for deriving the replacement value from the success value
* @see {@link asVoid} for replacing the success value with `void`
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var as = as$1;
/**
* Maps the success value of an `Effect` to `void`, preserving failures.
*
* **Example** (Discarding success values)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const program = Effect.asVoid(Effect.succeed(42))
*
* Effect.runSync(program) // => undefined
* ```
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var asVoid = asVoid$1;
var catch_ = catch_$1;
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
/**
* Converts typed failures from the error channel into defects, removing the
* error type from the returned effect.
*
* **When to use**
*
* Use when you need to turn an `Effect` typed failure that represents an
* unrecoverable bug or invalid state into a defect.
*
* **Example** (Converting typed failures into defects)
*
* ```ts import.meta.vitest
* import { Data, Effect, Exit } from "effect"
*
* class DivideByZeroError extends Data.TaggedError("DivideByZeroError")<{}> {}
*
* const divide = (a: number, b: number) =>
*   b === 0
*     ? Effect.fail(new DivideByZeroError())
*     : Effect.succeed(a / b)
*
* //      ┌─── Effect<number, never, never>
* //      ▼
* const program = Effect.orDie(divide(1, 0))
*
* Effect.runSyncExit(program) // => Exit.die(new DivideByZeroError())
* ```
*
* @stability stable
* @category error handling
* @since 2.0.0
*/
var orDie = orDie$1;
/**
* Runs an effectful operation when the source effect fails, while preserving
* the original failure when the operation succeeds.
*
* **Details**
*
* Use this for logging, metrics, or other failure-side observations. If the
* operation passed to `tapError` fails, that error is also represented in the
* returned effect's error channel.
*
* **Example** (Running effects on failure)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
* const output: Array<unknown> = []
*
* // Simulate a task that fails with an error
* const task: Effect.Effect<number, string> = Effect.fail("NetworkError")
*
* // Use tapError to log the error message when the task fails
* const tapping = Effect.tapError(
*   task,
*   (error) => Effect.sync(() => { output.push(`expected error: ${error}`) })
* )
*
* void output.push(Effect.runSyncExit(tapping))
* output // => ["expected error: NetworkError", Exit.fail("NetworkError")]
* ```
*
* @stability stable
* @category error handling
* @since 2.0.0
*/
var tapError = tapError$1;
/**
* Recovers from a typed failure by producing a fallback success value.
*
* **Details**
*
* If the source effect succeeds, its value is preserved. If it fails in the
* error channel, `orElseSucceed` evaluates the fallback with that error and
* succeeds with the returned value, removing the typed error from the returned
* effect.
*
* Defects and interruptions are not recovered by this operator.
*
* **Gotchas**
*
* If the cause contains a defect, the handler is skipped and every typed error
* is converted to a defect, preserving reason order and interrupts. An
* interruption alongside a typed error does not prevent recovery.
*
* **Example** (Replacing failures with a value)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
*
* const validate = (age: number): Effect.Effect<number, string> => {
*   if (age < 0) {
*     return Effect.fail("NegativeAgeError")
*   } else if (age < 18) {
*     return Effect.fail("IllegalAgeError")
*   } else {
*     return Effect.succeed(age)
*   }
* }
*
* const program = Effect.orElseSucceed(validate(-1), (error) => error === "IllegalAgeError" ? 18 : 0)
*
* Effect.runSyncExit(program) // => Exit.succeed(0)
* ```
*
* @stability stable
* @category error handling
* @since 2.0.0
*/
var orElseSucceed = orElseSucceed$1;
/**
* Runs an effect with a time limit and represents only the timeout case as
* `Option.none`.
*
* **When to use**
*
* Use when a timeout of an `Effect` should be handled as `Option.none`.
*
* **Details**
*
* If the source effect succeeds before the timeout, the returned effect
* succeeds with `Option.some(value)`. If the timeout wins, the source effect is
* interrupted and the returned effect succeeds with `Option.none`. If the
* source effect fails before the timeout, that failure is preserved.
*
* Any contender the timeout starts (source or timer) is initially
* interruptible, even when the timeout runs in an uninterruptible region. The
* timer uses the context's `Clock`.
*
* **Gotchas**
*
* If the timeout wins, the source is interrupted and the returned effect waits
* for the source fiber to finish, including its finalizers. The duration
* determines when interruption is requested, not a deadline for completion.
* If the source enters its own uninterruptible region, completion can be
* delayed until that region finishes. The eventual source result is
* discarded and the timeout still produces `Option.none`.
*
* Waiting for fiber cleanup does not ensure external work stops: a Promise
* can keep running unless the operation honors cancellation. Fibers started
* with `forkDetach` are not awaited.
*
* **Example** (Returning None on timeout)
*
* ```ts import.meta.vitest
* import { Effect, Option } from "effect"
*
* const timedOutEffect = Effect.never.pipe(Effect.timeoutOption(0))
* await Effect.runPromise(timedOutEffect) // => Option.none()
* ```
*
* @see {@link timeout} for a version that raises a `TimeoutError`.
* @see {@link timeoutOrElse} for a version that allows specifying both success and timeout handlers.
*
* @stability stable
* @category delays & timeouts
* @since 3.1.0
*/
var timeoutOption = timeoutOption$1;
/**
* Returns an effect that suspends the current fiber for the specified duration
* using the context's `Clock`, without blocking a JavaScript thread.
*
* **Example** (Pausing without blocking)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.gen(function*() {
*   yield* Effect.sync(() => { output.push("Start") })
*   yield* Effect.sleep(0)
*   yield* Effect.sync(() => { output.push("End") })
* })
*
* await Effect.runPromise(program)
* output // => ["Start", "End"]
* ```
*
* @stability stable
* @category delays & timeouts
* @since 2.0.0
*/
var sleep = sleep$1;
/**
* Handles both success and failure by running effectful handlers.
*
* **When to use**
*
* Use when you need to handle an `Effect`'s failure or success with handlers
* that return effects.
*
* **Details**
*
* Use `matchEffect` when either branch needs to return an `Effect`, such as
* performing logging, recovery, notification, or other effectful work. The
* returned effect succeeds or fails according to the handler that is run.
*
* **Gotchas**
*
* If the cause contains a defect, the handler is skipped and every typed error
* is converted to a defect, preserving reason order and interrupts. An
* interruption alongside a typed error does not prevent recovery.
*
* **Example** (Matching success and failure with effectful handlers)
*
* ```ts import.meta.vitest
* import { Data, Effect } from "effect"
*
* class ExampleError extends Data.TaggedError("ExampleError")<{ readonly message: string }> {}
*
* const success: Effect.Effect<number, ExampleError> = Effect.succeed(42)
* const failure: Effect.Effect<number, ExampleError> = Effect.fail(
*   new ExampleError({ message: "Uh oh!" })
* )
*
* const program1 = Effect.matchEffect(success, {
*   onFailure: (error) =>
*     Effect.succeed(`failure: ${error.message}`),
*   onSuccess: (value) =>
*     Effect.succeed(`success: ${value}`)
* })
*
* Effect.runSync(program1) // => "success: 42"
*
* const program2 = Effect.matchEffect(failure, {
*   onFailure: (error) =>
*     Effect.succeed(`failure: ${error.message}`),
*   onSuccess: (value) =>
*     Effect.succeed(`success: ${value}`)
* })
*
* Effect.runSync(program2) // => "failure: Uh oh!"
* ```
*
* @see {@link match} if you don't need side effects and only want to handle the
* result or failure.
* @stability stable
* @category pattern matching
* @since 2.0.0
*/
var matchEffect = matchEffect$2;
/**
* Returns the complete context.
*
* **When to use**
*
* Use to read the complete `Context` available to the current effect.
*
* **Details**
*
* This function allows you to access all services that are currently available
* in the effect's environment. This can be useful for debugging, introspection,
* or when you need to pass the entire context to another function.
*
* **Example** (Reading the full context)
*
* ```ts import.meta.vitest
* import { Context, Effect, Option } from "effect"
* const output: Array<unknown> = []
*
* const Logger = Context.Service<{
*   log: (msg: string) => void
* }>("Logger")
* const Database = Context.Service<{
*   query: (sql: string) => string
* }>("Database")
*
* const program = Effect.gen(function*() {
*   const allServices = yield* Effect.context()
*
*   // Check if specific services are available
*   const loggerOption = Context.getOption(allServices, Logger)
*   const databaseOption = Context.getOption(allServices, Database)
*
*   yield* Effect.sync(() => { output.push(`Logger available: ${Option.isSome(loggerOption)}`) })
*   yield* Effect.sync(() => { output.push(`Database available: ${Option.isSome(databaseOption)}`) })
* })
*
* const context = Context.make(Logger, { log: () => {} })
*   .pipe(Context.add(Database, { query: () => "result" }))
*
* const provided = Effect.provideContext(program, context)
* Effect.runSync(provided)
* output // => ["Logger available: true", "Database available: true"]
* ```
*
* @see {@link contextWith} for deriving an effect from the complete context
* @see {@link service} for reading one service from the context
*
* @stability stable
* @category accessors
* @since 2.0.0
*/
var context = context$1;
/**
* Provides dependencies to an effect using layers or a context. A layer already
* built by an enclosing `provide` or runtime is reused. Sibling `provide` calls
* build their own copies. Use `options.local` to build a fresh layer subtree.
*
* **Example** (Providing dependencies with a layer)
*
* ```ts import.meta.vitest
* import { Context, Effect, Layer } from "effect"
*
* interface Database {
*   readonly query: (sql: string) => Effect.Effect<string>
* }
*
* const Database = Context.Service<Database>("Database")
*
* const DatabaseLayer = Layer.succeed(Database)({
*   query: Effect.fn("Database.query")((sql: string) => Effect.succeed(`Result for: ${sql}`))
* })
*
* const program = Effect.gen(function*() {
*   const db = yield* Database
*   return yield* db.query("SELECT * FROM users")
* })
*
* const provided = Effect.provide(program, DatabaseLayer)
*
* await Effect.runPromise(provided) // => "Result for: SELECT * FROM users"
* ```
*
* @stability stable
* @category providing services
* @since 2.0.0
*/
var provide = provide$1;
/**
* Runs an effect with a scope that closes when the effect completes.
*
* **When to use**
*
* Use to acquire scoped resources for the duration of a single workflow.
*
* **Details**
*
* Finalizers for resources acquired inside the workflow run as soon as the
* workflow completes, whether by success, failure, or interruption.
*
* **Example** (Running a scoped acquisition)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* const resource = Effect.acquireRelease(
*   Effect.sync(() => { output.push("Acquiring resource") }).pipe(Effect.as("resource")),
*   () => Effect.sync(() => { output.push("Releasing resource") })
* )
*
* const program = Effect.scoped(
*   Effect.gen(function*() {
*     const res = yield* resource
*     yield* Effect.sync(() => { output.push(`Using ${res}`) })
*     return res
*   })
* )
*
* Effect.runSync(program)
* output // => ["Acquiring resource", "Using resource", "Releasing resource"]
* ```
*
* @stability stable
* @category resource management
* @since 2.0.0
*/
var scoped = scoped$1;
/**
* Constructs a scoped resource from an acquisition effect and a release
* finalizer.
*
* **When to use**
*
* Use to acquire a scoped resource with an explicit release finalizer.
*
* **Details**
*
* After successful acquisition, release is registered on the scope. If the
* scope is open, `Scope.close` runs it according to the scope's finalizer
* strategy and passes it the closing `Exit`. If the scope is already closed,
* release runs immediately with that `Exit`.
*
* By default, acquisition is protected by an uninterruptible region. Pass
* `{ interruptible: true }` to allow the acquisition effect to be interrupted.
*
* **Example** (Acquiring and releasing a resource)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
* const output: Array<unknown> = []
*
* // Simulate a resource that needs cleanup
* interface FileHandle {
*   readonly path: string
*   readonly content: string
* }
*
* // Acquire a file handle
* const acquire = Effect.gen(function*() {
*   yield* Effect.sync(() => { output.push("Opening file") })
*   return { path: "/tmp/file.txt", content: "file content" }
* })
*
* // Release the file handle
* const release = (handle: FileHandle, exit: Exit.Exit<unknown, unknown>) =>
*   Effect.sync(() => { output.push(
*     `Closing file ${handle.path} with exit: ${
*       Exit.isSuccess(exit) ? "success" : "failure"
*     }`
*   ) })
*
* // Create a scoped resource
* const resource = Effect.acquireRelease(acquire, release)
*
* // Use the resource within a scope
* const program = Effect.scoped(
*   Effect.gen(function*() {
*     const handle = yield* resource
*     yield* Effect.sync(() => { output.push(`Using file: ${handle.path}`) })
*     return handle.content
*   })
* )
*
* void output.push(Effect.runSync(program))
* output // => ["Opening file", "Using file: /tmp/file.txt", "Closing file /tmp/file.txt with exit: success", "file content"]
* ```
*
* @see {@link acquireDisposable} for resources that implement JavaScript disposal protocols
* @see {@link acquireUseRelease} for bracketing acquire, use, and release in one effect
*
* @stability stable
* @category resource management
* @since 2.0.0
*/
var acquireRelease = acquireRelease$1;
/**
* Runs resource acquisition, usage, and release as one bracketed effect.
*
* **When to use**
*
* Use to bracket acquire, use, and release logic in one effect.
*
* **Details**
*
* `acquireUseRelease` does the following:
*
*   1. Ensures that the `Effect` value that acquires the resource will not be
*      interrupted. Note that acquisition may still fail due to internal
*      reasons (such as an uncaught exception).
*   2. Ensures that the `release` `Effect` value will not be interrupted,
*      and will be executed as long as the acquisition `Effect` value
*      successfully acquires the resource.
*
* `use` runs with the interruptibility of the surrounding region. In an
* interruptible region, it can be interrupted, and `release` receives an `Exit`
* whose cause contains the interruption. In an uninterruptible region, `use`
* runs to completion unless it explicitly restores interruptibility.
*
* The returned effect waits for release to finish, including when interrupted.
*
* If the `release` `Effect` value fails, then the entire `Effect` value will
* fail, even if the `use` `Effect` value succeeds. If this fail-fast behavior
* is not desired, errors produced by the `release` `Effect` value can be caught
* and ignored.
*
* **Example** (Acquiring resources with cleanup)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
* const output: Array<unknown> = []
*
* interface Database {
*   readonly connection: string
*   readonly query: (sql: string) => Effect.Effect<string>
* }
*
* const program = Effect.acquireUseRelease(
*   // Acquire - connect to database
*   Effect.gen(function*() {
*     yield* Effect.sync(() => { output.push("Connecting to database...") })
*     return {
*       connection: "db://localhost:5432",
*       query: (sql: string) => Effect.succeed(`Result for: ${sql}`)
*     }
*   }),
*   // Use - perform database operations
*   (db) =>
*     Effect.gen(function*() {
*       yield* Effect.sync(() => { output.push(`Connected to ${db.connection}`) })
*       const result = yield* db.query("SELECT * FROM users")
*       yield* Effect.sync(() => { output.push(`Query result: ${result}`) })
*       return result
*     }),
*   // Release - close database connection
*   (db, exit) =>
*     Effect.gen(function*() {
*       if (Exit.isSuccess(exit)) {
*         yield* Effect.sync(() => { output.push(`Closing connection to ${db.connection} (success)`) })
*       } else {
*         yield* Effect.sync(() => { output.push(`Closing connection to ${db.connection} (failure)`) })
*       }
*     })
* )
*
* await Effect.runPromise(program)
* output // => ["Connecting to database...", "Connected to db://localhost:5432", "Query result: Result for: SELECT * FROM users", "Closing connection to db://localhost:5432 (success)"]
* ```
*
* @see {@link acquireRelease} for scoped resources whose use happens later
*
* @stability stable
* @category resource management
* @since 2.0.0
*/
var acquireUseRelease = acquireUseRelease$1;
/**
* Adds a finalizer to the current scope.
*
* **When to use**
*
* Use to register low-level cleanup in the current scope.
*
* **Details**
*
* If the scope is open, `Scope.close` runs the finalizer according to the
* scope's finalizer strategy and passes it the closing `Exit`. If the scope is
* already closed, the finalizer runs immediately with that `Exit`.
*
* **Example** (Registering scope finalizers)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.scoped(
*   Effect.gen(function*() {
*     // Add a finalizer that runs when the scope closes
*     yield* Effect.addFinalizer((exit) =>
*       Effect.sync(() => { output.push(
*         Exit.isSuccess(exit)
*           ? "Cleanup: Operation completed successfully"
*           : "Cleanup: Operation failed, cleaning up resources"
*       ) })
*     )
*
*     yield* Effect.sync(() => { output.push("Performing main operation...") })
*
*     // This could succeed or fail
*     return "operation result"
*   })
* )
*
* void output.push(Effect.runSync(program))
* output // => ["Performing main operation...", "Cleanup: Operation completed successfully", "operation result"]
* ```
*
* @see {@link acquireRelease} for resource acquisition with a release finalizer
* @see {@link ensuring} for attaching a finalizer to one effect
*
* @stability stable
* @category resource management
* @since 2.0.0
*/
var addFinalizer = addFinalizer$1;
/**
* Returns an effect that, if this effect _starts_ execution, then the
* specified `finalizer` is guaranteed to be executed, whether this effect
* succeeds, fails, or is interrupted.
*
* **Details**
*
* Finalizers offer very powerful guarantees, but they are low-level, and
* should generally not be used for releasing resources. For higher-level
* logic built on `ensuring`, see the `acquireRelease` family of methods.
*
* Like {@link onExit} cleanup, the finalizer runs in an uninterruptible region.
*
* **Example** (Always running cleanup)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* const task = Effect.gen(function*() {
*   yield* Effect.sync(() => { output.push("Task started") })
*   yield* Effect.sync(() => { output.push("Task completed") })
*   return 42
* })
*
* // Ensure cleanup always runs, regardless of success or failure
* const program = Effect.ensuring(
*   task,
*   Effect.sync(() => { output.push("Cleanup: This always runs!") })
* )
*
* void output.push(Effect.runSync(program))
* output // => ["Task started", "Task completed", "Cleanup: This always runs!", 42]
* ```
*
* @stability stable
* @category resource management
* @since 2.0.0
*/
var ensuring = ensuring$1;
/**
* Fails with an `Interrupt` reason that names the current fiber. This does not
* request interruption of the fiber itself, so a cause handler can recover.
*
* **Example** (Creating an interrupted effect)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const program = Effect.gen(function*() {
*   return yield* Effect.interrupt
*   yield* Effect.succeed("This won't execute and is unreachable")
* })
*
* Effect.runSyncExit(program)._tag // => "Failure"
* ```
*
* @see {@link catchCause} for recovering from an interruption in the cause
*
* @stability stable
* @category interruption
* @since 2.0.0
*/
var interrupt$1 = interrupt$2;
/**
* Repeats an effect based on a specified schedule or until the first failure.
*
* **When to use**
*
* Use to rerun an effect after successful executions.
*
* **Details**
*
* This function executes an effect repeatedly according to the given schedule.
* Each repetition occurs after the initial execution of the effect, meaning
* that the schedule determines the number of additional repetitions. For
* example, using `Schedule.once` will result in the effect being executed twice
* (once initially and once as part of the repetition).
*
* If the effect succeeds, it is repeated according to the schedule. If it
* fails, the repetition stops immediately, and the failure is returned.
*
* Delays between repetitions use the context's `Clock`.
*
* You can combine schedules for more advanced repetition logic, such as adding
* delays, limiting recursions, or dynamically adjusting based on the outcome of
* each execution.
*
* **Gotchas**
*
* The source effect is always evaluated once before the schedule is stepped.
* The schedule controls additional repetitions, not the initial execution.
*
* If the effect or policy fails with a cause that contains a defect, the
* failure is propagated with every typed error converted to a defect.
* An interruption alongside a typed error does not block the typed error path.
*
* **Example** (Repeating successful effects with a schedule)
*
* ```ts import.meta.vitest
* // Success Example
* import { Effect, Schedule } from "effect"
* const output: Array<unknown> = []
*
* const action = Effect.sync(() => { output.push("success") })
* const policy = Schedule.recurs(2)
* const program = Effect.repeat(action, policy)
*
* void output.push(Effect.runSync(program))
* output // => ["success", "success", "success", 2]
* ```
*
* **Example** (Stopping repetition on failure)
*
* ```ts import.meta.vitest
* // Failure Example
* import { Effect, Schedule } from "effect"
* const output: Array<unknown> = []
*
* let count = 0
*
* // Define a callback effect that simulates an action with possible failures
* const action = Effect.callback<string, string>((resume) => {
*   if (count > 1) {
*     void output.push("failure")
*     resume(Effect.fail("Uh oh!"))
*   } else {
*     count++
*     void output.push("success")
*     resume(Effect.succeed("yay!"))
*   }
* })
*
* const policy = Schedule.recurs(2)
* const program = Effect.repeat(action, policy)
*
* void output.push((await Effect.runPromiseExit(program))._tag)
* output // => ["success", "success", "failure", "Failure"]
* ```
*
* @see {@link retry} for failure-based repetition
* @see {@link repeatOrElse} for fallback handling when repetition fails
*
* @stability stable
* @category repetition
* @since 2.0.0
*/
var repeat = repeat$1;
/**
* Forks this effect into a child fiber and returns its handle.
*
* **Details**
*
* You can use the `forkChild` method whenever you want to execute an effect in a
* new fiber, concurrently and without "blocking" the fiber executing other
* effects. Using fibers can be tricky, so instead of using this method
* directly, consider higher-level methods such as `Effect.race`,
* `Effect.raceFirst`, or `Effect.all` with a concurrency option.
*
* The fiber returned by this method has methods to interrupt the fiber and to
* wait for it to finish executing the effect. See `Fiber` for more
* information.
*
* Whenever you use this method to launch a new fiber, the new fiber is
* attached to the parent fiber's scope. This means when the parent fiber
* terminates, the child fiber will be terminated as well, ensuring that no
* fibers leak. This behavior is called "auto supervision", and if this
* behavior is not desired, you may use the `forkDetach` or `forkIn` methods.
*
* Fork options:
*
* - `startImmediately` defaults to `false`: the fork returns before the new
*   fiber runs, without promising a scheduler turn. With `true`, the fiber
*   runs synchronously until it suspends, yields, or completes before the fork
*   returns.
* - `uninterruptible` defaults to `false`, even in an uninterruptible caller.
*   With `true`, the fiber starts uninterruptible: `Fiber.interrupt` waits for
*   completion without replacing its result. Explicit `Effect.interruptible`
*   regions can still be interrupted. `"inherit"` copies the caller's
*   interruptibility at the fork.
*
* **Example** (Forking a child fiber)
*
* ```ts import.meta.vitest
* import { Effect, Fiber } from "effect"
*
* const task = Effect.succeed("result")
*
* const program = Effect.gen(function*() {
*   const fiber = yield* task.pipe(Effect.forkChild)
*   const result = yield* Fiber.join(fiber)
*   return result
* })
*
* await Effect.runPromise(program) // => "result"
* ```
*
* @stability stable
* @category forking
* @since 4.0.0
*/
var forkChild = forkChild$1;
/**
* Forks the fiber in a `Scope`, interrupting it when the scope is closed.
*
* **Details**
*
* The scope owns the fiber, not the forker: it can outlive the forker's
* completion or interruption. Closing the scope from another fiber interrupts
* it and waits for completion, including finalizers.
*
* Forking and registration are interruption-safe: interrupting the forker
* cannot leave the new fiber outside the scope. If the scope is already
* closed, the effect is not started and the returned fiber is interrupted.
*
* Fork options:
*
* - `startImmediately` defaults to `false`: the fork returns before the new
*   fiber runs, without promising a scheduler turn. With `true`, the fiber
*   runs synchronously until it suspends, yields, or completes before the fork
*   returns.
* - `uninterruptible` defaults to `false`, even in an uninterruptible caller.
*   With `true`, the fiber starts uninterruptible: `Fiber.interrupt` waits for
*   completion without replacing its result. Explicit `Effect.interruptible`
*   regions can still be interrupted. `"inherit"` copies the caller's
*   interruptibility at the fork.
*
* **Gotchas**
*
* A fiber that closes its own scope is not interrupted or awaited by that
* close. An uninterruptible fiber can delay scope closure.
*
* **Example** (Forking into the current scope)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const backgroundTask = Effect.never
*
* const program = Effect.scoped(
*   Effect.gen(function*() {
*     yield* backgroundTask.pipe(Effect.forkScoped)
*
*     // Fiber will be interrupted when scope closes
*     return "scope completed"
*   })
* )
*
* await Effect.runPromise(program) // => "scope completed"
* ```
*
* @stability stable
* @category forking
* @since 2.0.0
*/
var forkScoped = forkScoped$1;
/**
* Runs an effect in the background, returning a fiber that can
* be observed or interrupted.
*
* **When to use**
*
* Use when you need to start an effect in the background and receive a fiber.
*
* **Details**
*
* The fiber starts immediately and runs synchronously until it suspends,
* yields, or completes. It starts interruptible unless `uninterruptible: true`
* is set.
*
* **Example** (Running an effect in the background)
*
* ```ts import.meta.vitest
* import { Effect, Fiber } from "effect"
* const output: Array<unknown> = []
*
* //      ┌─── Effect<string, never, never>
* //      ▼
* const program = Effect.sync(() => { output.push("running...") }).pipe(Effect.as("done"))
*
* //      ┌─── Fiber<string, never>
* //      ▼
* const fiber = Effect.runFork(program)
*
* void output.push(await Effect.runPromise(Fiber.join(fiber)))
* output // => ["running...", "done"]
* ```
*
* @see {@link RunOptions} for configuring the fiber
* @see {@link forkChild} for starting a child of the current fiber
* @stability stable
* @category running
* @since 2.0.0
*/
var runFork = runFork$1;
/**
* Runs an effect in the background with the provided services.
*
* **When to use**
*
* Use when an effect still requires services, you already have a `Context`, and
* you want a background fiber.
*
* **Details**
*
* The fiber starts immediately and runs synchronously until it suspends,
* yields, or completes. It starts interruptible unless `uninterruptible: true`
* is set.
*
* **Example** (Running with services in the background)
*
* ```ts import.meta.vitest
* import { Context, Effect, Fiber } from "effect"
* const output: Array<unknown> = []
*
* interface Logger {
*   log: (message: string) => void
* }
*
* const Logger = Context.Service<Logger>("Logger")
*
* const services = Context.make(Logger, {
*   log: (message) => void output.push(message)
* })
*
* const program = Effect.gen(function*() {
*   const logger = yield* Logger
*   logger.log("Hello from service!")
*   return "done"
* })
*
* const fiber = Effect.runForkWith(services)(program)
* void output.push(await Effect.runPromise(Fiber.join(fiber)))
* output // => ["Hello from service!", "done"]
* ```
*
* @see {@link RunOptions} for configuring the fiber
* @see {@link forkChild} for starting a child of the current fiber
* @stability stable
* @category running
* @since 4.0.0
*/
var runForkWith = runForkWith$1;
/**
* Executes an effect and returns the result as a `Promise`.
*
* **When to use**
*
* Use when you need to execute an effect and work with the
* result using `Promise` syntax, typically for compatibility with other
* promise-based code.
*
* If the effect succeeds, the promise will resolve with the result. If the
* effect fails, the promise will reject with an error.
*
* **Example** (Running a successful effect as a Promise)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* await Effect.runPromise(Effect.succeed(1)) // => 1
* ```
*
* **Example** (Running effects as promises)
*
* ```ts import.meta.vitest
* //Example: Handling a Failing Effect as a Rejected Promise
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* await Effect.runPromise(Effect.fail("my error")).catch(() => {
*   void output.push("rejected")
* })
* output // => ["rejected"]
* ```
*
* @see {@link runPromiseExit} for a version that returns an `Exit` type instead of rejecting.
* @stability stable
* @category running
* @since 2.0.0
*/
var runPromise = runPromise$1;
/**
* Executes an effect as a Promise with the provided services.
*
* **When to use**
*
* Use when you already have a `Context` and need Promise interop that rejects on
* effect failure.
*
* **Example** (Running with services as a promise)
*
* ```ts import.meta.vitest
* import { Context, Effect } from "effect"
*
* interface Config {
*   apiUrl: string
* }
*
* const Config = Context.Service<Config>("Config")
*
* const context = Context.make(Config, {
*   apiUrl: "https://api.example.com"
* })
*
* const program = Effect.gen(function*() {
*   const config = yield* Config
*   return `Connecting to ${config.apiUrl}`
* })
*
* await Effect.runPromiseWith(context)(program) // => "Connecting to https://api.example.com"
* ```
*
* @stability stable
* @category running
* @since 4.0.0
*/
var runPromiseWith = runPromiseWith$1;
/**
* Executes an effect synchronously and returns its success value.
*
* **When to use**
*
* Use when you need to execute an effect that is guaranteed to complete
* synchronously.
*
* **Details**
*
* If the effect fails, dies, or is interrupted, `runSync` throws the squashed
* cause instead of returning a value. Typed errors can be thrown directly,
* including non-Error values. Asynchronous work throws `Cause.AsyncFiberError`.
* Use `runSyncExit` when you want the failure captured as an `Exit`.
*
* **Example** (Running a synchronous effect)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.sync(() => {
*   void output.push("Hello, World!")
*   return 1
* })
*
* const result = Effect.runSync(program)
* void output.push(result)
* output // => ["Hello, World!", 1]
* ```
*
* **Example** (Throwing for failed or async effects)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* try {
*   // Attempt to run an effect that fails
*   Effect.runSync(Effect.fail("my error"))
* } catch (e) {
*   void output.push("failed effect")
* }
* try {
*   // Attempt to run an effect that involves async work
*   Effect.runSync(Effect.promise(() => Promise.resolve(1)))
* } catch (e) {
*   void output.push("async effect")
* }
* output // => ["failed effect", "async effect"]
* ```
*
* @see {@link runSyncExit} for a version that returns an `Exit` type instead of
* throwing an error.
* @stability stable
* @category running
* @since 2.0.0
*/
var runSync$1 = runSync$2;
/**
* Runs an effect synchronously and captures the outcome safely as an `Exit` type, which
* represents the outcome (success or failure) of the effect.
*
* **When to use**
*
* Use to find out whether an effect succeeded or failed,
* including any defects, without dealing with asynchronous operations.
*
* **Details**
*
* The `Exit` type represents the result of the effect. Successful effects are
* wrapped in `Success`, and failed effects are wrapped in `Failure` with a
* `Cause`.
*
* If the effect contains asynchronous operations, `runSyncExit` will
* return an `Failure` with a `Die` cause, indicating that the effect cannot be
* resolved synchronously.
*
* **Example** (Observing synchronous results as Exit)
*
* ```ts import.meta.vitest
* import { Effect, Exit } from "effect"
*
* Effect.runSyncExit(Effect.succeed(1)) // => Exit.succeed(1)
*
* Effect.runSyncExit(Effect.fail("my error")) // => Exit.fail("my error")
* ```
*
* **Example** (Capturing async work as a Die cause)
*
* ```ts import.meta.vitest
* import { Cause, Effect, Exit } from "effect"
*
* const exit = Effect.runSyncExit(Effect.promise(() => Promise.resolve(1)))
* const isAsyncDie = Exit.isFailure(exit) && Exit.hasDies(exit) && exit.cause.reasons.some(
*   (reason) => Cause.isDieReason(reason) && Cause.isAsyncFiberError(reason.defect)
* )
*
* isAsyncDie // => true
* ```
*
* @see {@link runSync} for a version that throws on failure.
*
* @stability stable
* @category running
* @since 2.0.0
*/
var runSyncExit = runSyncExit$1;
/**
* Creates an Effect-returning function without tracing.
*
* **When to use**
*
* Use when you are defining a reusable Effect function whose implementation
* would otherwise be a normal function returning {@link gen}, especially when
* tracing spans or stack-frame capture are not needed.
*
* **Details**
*
* Compared to a plain function that returns {@link gen}, `Effect.fnUntraced`
* reuses the generator body instead of allocating a fresh generator closure
* around the arguments on every call. It does not record an Effect stack-frame
* boundary and does not create tracing spans. Use {@link fn} when you need
* those stack frames or spans. Additional arguments after the generator body
* act like `pipe` transforms: each transform receives the previous result and
* the original function arguments. Generator bodies may declare a `this`
* parameter; pass `{ self }` before the body to bind `this` when the function
* is created. Annotate the generator return type with
* `Effect.fn.Return<A, E, R>` when the produced `Effect` type needs to be
* stated explicitly.
*
* **Example** (Defining untraced effect functions)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const f = Effect.fnUntraced(function*(
*   value: string
* ) {
*   return yield* Effect.succeed(value.length)
* })
*
* //      ┌─── Effect.Effect<number>
* //      ▼
* const program = f("hello")
* Effect.runSync(program) // => 5
* ```
*
* **Example** (Transforming the returned Effect)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const f = Effect.fnUntraced(
*   function*(value: string) {
*     return yield* Effect.succeed(value.length)
*   },
*   (effect, value) =>
*     effect.pipe(Effect.map((length) => `${value}: ${length}`))
* )
*
* //      ┌─── Effect.Effect<string>
* //      ▼
* const program = f("hello")
* Effect.runSync(program) // => "hello: 5"
* ```
*
* **Example** (Annotating an untraced non-parametric function)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const f = Effect.fnUntraced(function*(
*   value: string
* ): Effect.fn.Return<number> {
*   return yield* Effect.succeed(value.length)
* })
*
* //      ┌─── Effect.Effect<number>
* //      ▼
* const program = f("hello")
* Effect.runSync(program) // => 5
* ```
*
* **Example** (Annotating an untraced parametric function)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* const f = Effect.fnUntraced(function*<A>(
*   value: A
* ): Effect.fn.Return<A> {
*   return yield* Effect.succeed(value)
* })
*
* //      ┌─── Effect.Effect<string>
* //      ▼
* const program = f("hello")
* Effect.runSync(program) // => "hello"
* ```
*
* @stability stable
* @category constructors
* @since 3.12.0
*/
var fnUntraced = fnUntraced$1;
/**
* Logs one or more messages at the WARNING level.
*
* **Example** (Logging warnings)
*
* ```ts import.meta.vitest
* import { Effect, Logger } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.gen(function*() {
*   yield* Effect.logWarning("API rate limit approaching")
* })
*
* const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
*   void output.push(`${logLevel}: ${Array.isArray(message) ? message.map(String).join(" ") : String(message)}`)
* })
* Effect.runSync(Effect.provide(program, Logger.layer([logger])))
* output // => ["Warn: API rate limit approaching"]
* ```
*
* @stability stable
* @category logging
* @since 2.0.0
*/
var logWarning = /*#__PURE__*/ logWithLevel("Warn");
/**
* Logs one or more messages at the ERROR level.
*
* **Example** (Logging errors)
*
* ```ts import.meta.vitest
* import { Effect, Logger } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.gen(function*() {
*   yield* Effect.logError("Database connection failed")
* })
*
* const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
*   void output.push(`${logLevel}: ${Array.isArray(message) ? message.map(String).join(" ") : String(message)}`)
* })
* Effect.runSync(Effect.provide(program, Logger.layer([logger])))
* output // => ["Error: Database connection failed"]
* ```
*
* @stability stable
* @category logging
* @since 2.0.0
*/
var logError = /*#__PURE__*/ logWithLevel("Error");
/**
* Logs one or more messages at the INFO level.
*
* **Example** (Logging information)
*
* ```ts import.meta.vitest
* import { Effect, Logger } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.gen(function*() {
*   yield* Effect.logInfo("Application starting up")
* })
*
* const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
*   void output.push(`${logLevel}: ${Array.isArray(message) ? message.map(String).join(" ") : String(message)}`)
* })
* Effect.runSync(Effect.provide(program, Logger.layer([logger])))
* output // => ["Info: Application starting up"]
* ```
*
* @stability stable
* @category logging
* @since 2.0.0
*/
var logInfo = /*#__PURE__*/ logWithLevel("Info");
/**
* Logs one or more messages at the DEBUG level.
*
* **Example** (Logging debug messages)
*
* ```ts import.meta.vitest
* import { Effect, Logger, References } from "effect"
* const output: Array<unknown> = []
*
* const program = Effect.gen(function*() {
*   yield* Effect.logDebug("Debug mode enabled")
* })
*
* const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
*   void output.push(`${logLevel}: ${Array.isArray(message) ? message.map(String).join(" ") : String(message)}`)
* })
* const runnable = program.pipe(
*   Effect.provideService(References.MinimumLogLevel, "Debug"),
*   Effect.provide(Logger.layer([logger]))
* )
* Effect.runSync(runnable)
* output // => ["Debug: Debug mode enabled"]
* ```
*
* @stability stable
* @category logging
* @since 2.0.0
*/
var logDebug = /*#__PURE__*/ logWithLevel("Debug");
/**
* Applies `map` eagerly when an effect is already resolved.
*
* **When to use**
*
* Use when an already-resolved effect should apply a success transformation
* immediately while pending effects still use regular mapping.
*
* **Details**
*
* Success effects apply the mapping function immediately. Failure effects pass
* through unchanged, and pending effects fall back to regular `map` behavior.
*
* **Example** (Mapping already completed effects)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* // For resolved effects, the mapping is applied immediately
* const resolved = Effect.succeed(5)
* const mapped = Effect.mapEager(resolved, (n) => n * 2) // Applied eagerly
*
* // For pending effects, behaves like regular map
* const pending = Effect.delay(Effect.succeed(5), 0)
* const mappedPending = Effect.mapEager(pending, (n) => n * 2) // Uses regular map
*
* await Effect.runPromise(Effect.all([mapped, mappedPending])) // => [10, 10]
* ```
*
* @stability stable
* @category mapping
* @since 4.0.0
*/
var mapEager = mapEager$1;
/**
* Applies `flatMap` eagerly when an effect is already resolved.
*
* **When to use**
*
* Use when an already-resolved successful effect should bind immediately to the
* next effect while pending effects still use regular flat mapping.
*
* **Details**
*
* Success effects apply the flatMap function immediately. Failure effects pass
* through unchanged, and pending effects fall back to regular `flatMap`
* behavior.
*
* **Example** (Flat mapping eagerly when possible)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
*
* // For resolved effects, the flatMap is applied immediately
* const resolved = Effect.succeed(5)
* const flatMapped = Effect.flatMapEager(resolved, (n) => Effect.succeed(n * 2)) // Applied eagerly
*
* // For pending effects, behaves like regular flatMap
* const pending = Effect.delay(Effect.succeed(5), 0)
* const flatMappedPending = Effect.flatMapEager(
*   pending,
*   (n) => Effect.succeed(n * 2)
* ) // Uses regular flatMap
*
* await Effect.runPromise(Effect.all([flatMapped, flatMappedPending])) // => [10, 10]
* ```
*
* @stability stable
* @category sequencing
* @since 4.0.0
*/
var flatMapEager = flatMapEager$1;
/**
* Applies `catch` eagerly when an effect is already resolved.
*
* **When to use**
*
* Use when an already-resolved failed effect should recover immediately while
* pending effects still use regular error recovery.
*
* **Details**
*
* Success effects pass through unchanged because there is no error to catch.
* Failure effects apply the catch function immediately, and pending effects
* fall back to regular `catch` behavior.
*
* **Gotchas**
*
* If the cause contains a defect, the handler is skipped and every typed error
* is converted to a defect, preserving reason order and interrupts. An
* interruption alongside a typed error does not prevent recovery.
*
* **Example** (Catching failures eagerly when possible)
*
* ```ts import.meta.vitest
* import { Effect } from "effect"
* const output: Array<unknown> = []
*
* // For resolved failure effects, the catch function is applied immediately
* const failed = Effect.fail("original error")
* const recovered = Effect.catchEager(
*   failed,
*   (err: string) => Effect.succeed(`recovered from: ${err}`)
* ) // Applied eagerly
*
* // For success effects, returns success as-is
* const success = Effect.succeed(42)
* const unchanged = Effect.catchEager(
*   success,
*   (err: string) => Effect.succeed(`recovered from: ${err}`)
* ) // Returns success as-is
*
* // For pending effects, behaves like regular catch
* const pending = Effect.delay(Effect.fail("error"), 0)
* const recoveredPending = Effect.catchEager(
*   pending,
*   (err: string) => Effect.succeed(`recovered from: ${err}`)
* ) // Uses regular catch
*
* void output.push(await Effect.runPromise(Effect.all([
*   recovered,
*   unchanged,
*   recoveredPending
* ])))
* output // => [['recovered from: original error', 42, 'recovered from: error']]
* ```
*
* @stability stable
* @category error handling
* @since 4.0.0
*/
var catchEager = catchEager$1;
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Fiber.js
/**
* Interrupts a fiber, causing it to stop executing and clean up any
* acquired resources.
*
* **When to use**
*
* Use when you need to cancel a forked fiber and wait for its cleanup to
* complete.
*
* **Details**
*
* The returned Effect completes only after the interrupted fiber has completed.
*
* **Gotchas**
*
* Interruption is cooperative. A fiber can continue running while it is inside
* uninterruptible work or finalizers.
*
* **Example** (Interrupting a fiber)
*
* ```ts import.meta.vitest
* import { Effect, Fiber } from "effect"
*
* const program = Effect.gen(function*() {
*   const fiber = yield* Effect.forkChild(
*     Effect.delay("1 second")(Effect.succeed(42))
*   )
*   yield* Fiber.interrupt(fiber)
* })
*
* await Effect.runPromise(program)
* ```
*
* @see {@link interruptAs} for specifying the interrupting fiber ID
* @see {@link await_ await} for observing the interrupted fiber's Exit
*
* @stability stable
* @category interruption
* @since 2.0.0
*/
var interrupt = fiberInterrupt;
/**
* Interrupts all fibers in the provided iterable, causing them to stop executing
* and clean up any acquired resources.
*
* **When to use**
*
* Use when you need to cancel several forked fibers and wait for their cleanup
* to complete.
*
* **Details**
*
* The current fiber is recorded as the interruptor. The returned Effect
* completes only after all interrupted fibers have completed.
*
* **Gotchas**
*
* Interruption is cooperative for each fiber. The returned Effect can wait for
* uninterruptible work and finalizers in any interrupted fiber.
*
* **Example** (Interrupting multiple fibers)
*
* ```ts import.meta.vitest
* import { Effect, Fiber } from "effect"
*
* const program = Effect.gen(function*() {
*   const fiber1 = yield* Effect.forkChild(Effect.never)
*   const fiber2 = yield* Effect.forkChild(Effect.never)
*   const fiber3 = yield* Effect.forkChild(Effect.never)
*   yield* Fiber.interruptAll([fiber1, fiber2, fiber3])
* })
*
* await Effect.runPromise(program)
* ```
*
* @see {@link interruptAllAs} for specifying the interrupting fiber ID
*
* @stability stable
* @category interruption
* @since 2.0.0
*/
var interruptAll = fiberInterruptAll;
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
			if (self.waiters.size === 0) self.waiterPermitsLowerBound = Infinity;
			self.releaseUnsafe(fiber, 0);
			if (span) endSpanUnsafe(span, exit, fiber.getRef(ClockRef), fiber.getRef(TracerTimingEnabled));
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
var TypeId$19 = "~effect/Semaphore";
var withPermitsImpl = (self, n, spanName, options) => (effect) => uninterruptibleMask((restore) => takePermits(self, n, (fiber) => {
	onExitUnsafe(fiber, () => {
		self.releaseUnsafe(fiber, n);
	});
	return restore(effect);
}, restore, spanName, options));
var SemaphoreImpl = class {
	[TypeId$19] = TypeId$19;
	waiters = /*#__PURE__*/ new Set();
	waiterPermitsLowerBound = Infinity;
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
		return uninterruptibleMask((restore) => flatMap$1(scope, (scope) => takePermits(this, n, () => scopeAddFinalizer(scope, this.release(n)), restore)));
	}
	takeIfAvailable(n) {
		return suspend$1(() => {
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
	withPermit = /*#__PURE__*/ this.withPermits(1);
	withPermitsIfAvailable(n) {
		return (self) => uninterruptibleMask((restore) => {
			if (this.free < n) return succeedNone;
			this.taken += n;
			return onExitPrimitive(restore(asSome(self)), () => {
				this.releaseUnsafe(getCurrentFiber(), n);
			}, true);
		});
	}
};
/**
* Creates a `Semaphore` initialized with the specified total number of permits.
*
* **When to use**
*
* Use to create a semaphore inside Effect code for bounding concurrency with
* automatic or manual permit management.
*
* **Example** (Creating a semaphore)
*
* ```ts import.meta.vitest
* import { Effect, Semaphore } from "effect"
*
* const program = Effect.gen(function*() {
*   const semaphore = yield* Semaphore.make(2)
*
*   const task = (id: number) =>
*     semaphore.withPermits(1)(
*       Effect.gen(function*() {
*         yield* Effect.yieldNow
*         return id
*       })
*     )
*
*   // Run 4 tasks, but only 2 can run concurrently
*   return yield* Effect.all([task(1), task(2), task(3), task(4)])
* })
*
* await Effect.runPromise(program) // => [1, 2, 3, 4]
* ```
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var make$13 = (permits) => sync$1(() => new SemaphoreImpl(permits));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/BigDecimal.js
/**
* Decimal numbers and arithmetic for cases where JavaScript `number` rounding
* is not precise enough. A `BigDecimal` stores digits as a `bigint` plus a
* decimal scale, which lets the module parse, compare, add, subtract, multiply,
* divide, round, and format decimal values such as money, quantities, and
* measurements.
*
* Parsed scales are limited to ±10,000, and operations that align scales throw
* a `RangeError` when the scales differ by more than 20,000.
*
* @stability stable
* @since 2.0.0
*/
var TypeId$18 = "~effect/BigDecimal";
var BigDecimalProto = {
	[TypeId$18]: TypeId$18,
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
/**
* Checks whether a given value is a `BigDecimal`.
*
* **When to use**
*
* Use to validate unknown input and narrow it to `BigDecimal`.
*
* **Example** (Checking BigDecimal values)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* const decimal = BigDecimal.fromNumber(123.45)
* BigDecimal.isBigDecimal(decimal) // => false
* BigDecimal.isBigDecimal(BigDecimal.fromStringUnsafe("123.45")) // => true
* BigDecimal.isBigDecimal(123.45) // => false
* BigDecimal.isBigDecimal("123.45") // => false
* ```
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isBigDecimal = (u) => hasProperty(u, TypeId$18);
/**
* Creates a `BigDecimal` from a `bigint` value and a safe integer scale.
*
* **When to use**
*
* Use to construct a decimal directly from its unscaled integer value and
* decimal scale.
*
* **Gotchas**
*
* Throws a `RangeError` if `scale` is not a safe integer.
*
* **Example** (Creating decimals from bigint and scale)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* // Create 123.45 (12345 with scale 2)
* const decimal = BigDecimal.make(12345n, 2)
* decimal // => BigDecimal.fromStringUnsafe("123.45")
*
* // Create 42 (42 with scale 0)
* const integer = BigDecimal.make(42n, 0)
* integer // => BigDecimal.fromBigInt(42n)
* ```
*
* @see {@link fromBigInt} for constructing an integer decimal from a `bigint`
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var make$12 = (value, scale) => {
	if (!Number.isSafeInteger(scale)) throw new RangeError(`Scale must be a safe integer, got ${scale}`);
	const o = Object.create(BigDecimalProto);
	o.value = value;
	o.scale = scale;
	return o;
};
var makeNormalized = (value, scale) => {
	const o = make$12(value, scale);
	o.normalized = o;
	return o;
};
var bigint0$1 = /*#__PURE__*/ BigInt(0);
var bigint1$1 = /*#__PURE__*/ BigInt(1);
var bigint10 = /*#__PURE__*/ BigInt(10);
var zero = /*#__PURE__*/ makeNormalized(bigint0$1, 0);
/**
* Normalizes a given `BigDecimal` by removing trailing zeros.
*
* **When to use**
*
* Use to canonicalize decimals that have equivalent values but different
* internal scales.
*
* **Example** (Normalizing trailing zeros)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* const decimal = BigDecimal.normalize(BigDecimal.fromStringUnsafe("123.00000"))
* const decimalStorage = [decimal.value, decimal.scale] // => [123n, 0]
*
* const largeDecimal = BigDecimal.normalize(BigDecimal.fromStringUnsafe("12300000"))
* const largeDecimalStorage = [largeDecimal.value, largeDecimal.scale] // => [123n, -5]
* ```
*
* @see {@link format} for rendering normalized decimals as strings
*
* @stability stable
* @category scaling
* @since 2.0.0
*/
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
/**
* Determines the sign of a given `BigDecimal`.
*
* **When to use**
*
* Use to classify a `BigDecimal` as negative, zero, or positive.
*
* **Example** (Reading decimal signs)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* BigDecimal.sign(BigDecimal.fromStringUnsafe("-5")) // => -1
* BigDecimal.sign(BigDecimal.fromStringUnsafe("0")) // => 0
* BigDecimal.sign(BigDecimal.fromStringUnsafe("5")) // => 1
* ```
*
* @stability stable
* @category math
* @since 2.0.0
*/
var sign = (n) => n.value === bigint0$1 ? 0 : n.value < bigint0$1 ? -1 : 1;
/**
* Formats a `BigDecimal` as a string.
*
* **When to use**
*
* Use to render a `BigDecimal` as plain decimal text when possible.
*
* **Details**
*
* The value is normalized before formatting. Scientific notation is used when
* the absolute value of the normalized scale is at least `16`; otherwise plain
* decimal notation is used.
*
* **Example** (Formatting decimals)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* BigDecimal.format(BigDecimal.fromStringUnsafe("-5")) // => "-5"
* BigDecimal.format(BigDecimal.fromStringUnsafe("123.456")) // => "123.456"
* BigDecimal.format(BigDecimal.fromStringUnsafe("-0.00000123")) // => "-0.00000123"
* ```
*
* @see {@link toExponential} for always rendering scientific notation
*
* @stability stable
* @category converting
* @since 2.0.0
*/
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
/**
* Formats a given `BigDecimal` as a `string` in scientific notation.
*
* **When to use**
*
* Use to render a `BigDecimal` in scientific notation.
*
* **Example** (Formatting decimals exponentially)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* BigDecimal.toExponential(BigDecimal.make(123456n, -5)) // => "1.23456e+10"
* ```
*
* @see {@link format} for plain decimal formatting when possible
*
* @stability stable
* @category converting
* @since 3.11.0
*/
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
/**
* Checks whether a given `BigDecimal` is `0`.
*
* **When to use**
*
* Use to test whether a `BigDecimal` is exactly zero.
*
* **Example** (Checking zero decimals)
*
* ```ts import.meta.vitest
* import { BigDecimal } from "effect"
*
* BigDecimal.isZero(BigDecimal.fromStringUnsafe("0")) // => true
* BigDecimal.isZero(BigDecimal.fromStringUnsafe("1")) // => false
* ```
*
* @stability stable
* @category predicates
* @since 2.0.0
*/
var isZero = (n) => n.value === bigint0$1;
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
var make$11 = (value) => value;
var invalid$1 = (message) => {
	throw new Error(`Invalid ByteSize: ${message}`);
};
var fromNumber = (input) => {
	if (!Number.isSafeInteger(input) || input < 0) return invalid$1(`expected a non-negative safe integer, received ${input}`);
	return make$11(BigInt(input));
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
	if (match === null) return invalid$1(`unsupported syntax ${JSON.stringify(input)}`);
	const unit = unitsByName.get(match[2]);
	if (unit === void 0) return invalid$1(`unsupported unit ${JSON.stringify(match[2])}`);
	const value = scaleDecimal(match[1], unit.factor);
	if (value === void 0) return invalid$1(`${JSON.stringify(input)} does not represent an integral number of bytes`);
	return make$11(value);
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
			if (input < bigint0) return invalid$1(`expected a non-negative bigint, received ${input}`);
			return make$11(input);
		case "number": return fromNumber(input);
		case "string": return fromStringUnsafe(input);
	}
	return invalid$1(`unsupported input ${input}`);
};
/**
* Creates a byte size from a non-negative byte count.
*
* @stability unstable
* @category constructors
* @since 4.0.0
*/
var bytes = (value) => typeof value === "bigint" ? fromInputUnsafe(value) : fromNumber(value);
var typedArrayPrototype = /*#__PURE__*/ Object.getPrototypeOf(Uint8Array.prototype);
(/*#__PURE__*/ Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")).get;
(/*#__PURE__*/ Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")).get;
(/*#__PURE__*/ Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")).get;
var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var codes = /*#__PURE__*/ (/* @__PURE__ */ new Uint8Array(123)).fill(255);
for (let i = 0; i < 64; i++) codes[/*#__PURE__*/ alphabet.charCodeAt(i)] = i;
codes[/*#__PURE__*/ "=".charCodeAt(0)] = 0;
({ ...BaseProto });
({ ...BaseProto });
({ ...PipeInspectableProto });
BaseProto.toString, BaseProto[NodeInspectSymbol];
({ ...PipeInspectableProto });
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/annotations.js
/** @internal */
function resolve$2(ast) {
	return ast.checks ? ast.checks[ast.checks.length - 1].annotations : ast.annotations;
}
/** @internal */
var SENTINELS_ANNOTATION_KEY = "~sentinels";
/** @internal */
var CONSTRUCTOR_ANNOTATION_KEY = "~constructor";
/** @internal */
var getExpected = /*#__PURE__*/ memoize((ast) => {
	const identifier = resolve$2(ast)?.identifier;
	if (typeof identifier === "string") return identifier;
	return ast.getExpected(getExpected);
});
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/internal/schema/parser.js
/** @internal */
var missing = /*#__PURE__*/ Symbol.for("effect/schema/parser/missing");
/** @internal */
var succeed = succeed$3;
/** @internal */
var missingExit = /*#__PURE__*/ succeed(missing);
/** @internal */
var sameExit = /*#__PURE__*/ Object.assign(/*#__PURE__*/ succeed(missing), { [missing]: true });
/** @internal */
var isSameExit = (result) => result[missing] === true;
/** @internal */
var toOption = (value) => value === missing ? none() : some(value);
/** @internal */
var fromOptionExit = (option) => option._tag === "None" ? missingExit : succeed(option.value);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaIssue.js
/**
* Describes problems found while decoding, encoding, or checking data with
* schemas.
*
* An `Issue` records what failed and, for nested data, where the failure
* happened. The Schema system uses these values for missing keys, unexpected
* keys, invalid types, invalid values, failed filters, failed transformations,
* and alternatives that did not match. This module also formats issues.
*
* @stability stable
* @since 4.0.0
*/
var TypeId$13 = "~effect/SchemaIssue/Issue";
/**
* Returns `true` if the given value is an {@link Issue}.
*
* **When to use**
*
* Use when you need to narrow an `unknown` value to `Issue` in error-handling
* code, such as distinguishing an `Issue` from other error types in a catch-all
* handler.
*
* **Details**
*
* - Checks for the internal `TypeId` brand on the value.
*
* **Example** (Type-guarding an unknown error)
*
* ```ts import.meta.vitest
* import { SchemaIssue } from "effect"
*
* const issue = new SchemaIssue.MissingKey(undefined)
* SchemaIssue.isIssue(issue) // => true
* SchemaIssue.isIssue("not an issue") // => false
* ```
*
* @see {@link Issue}
*
* @stability stable
* @category guards
* @since 4.0.0
*/
function isIssue(u) {
	return hasProperty(u, TypeId$13) && u[TypeId$13] === TypeId$13;
}
/**
* Returns `true` when an issue contains an input reported by the schema parser.
*
* **When to use**
*
* Use when reading `Issue.input`, especially when `undefined` is a valid input
* value.
*
* **Details**
*
* Reported input is stored as an own property. This guard checks for that
* property and narrows `input` from optional to required.
*
* **Example** (Reading a reported input)
*
* ```ts import.meta.vitest
* import { Result, Schema, SchemaIssue } from "effect"
*
* const result = Schema.decodeUnknownResult(Schema.String)(1, { reportInput: true })
* if (Result.isFailure(result) && SchemaIssue.hasInput(result.failure.issue)) {
*   result.failure.issue.input // => 1
* }
* ```
*
* @see {@link Issue} for the complete issue model
*
* @stability stable
* @category guards
* @since 4.0.0
*/
function hasInput(issue) {
	return Object.hasOwn(issue, "input");
}
var IssueNodeImpl = class {
	[TypeId$13] = TypeId$13;
	constructor(input, options) {
		if (options?.reportInput === true && input !== missing) this.input = input;
	}
};
/**
* Constructs a schema issue for a failed refinement check.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Filter$1 = class extends IssueNodeImpl {
	_tag = "Filter";
	/**
	* The filter that failed.
	*/
	filter;
	/**
	* The issue that occurred.
	*/
	issue;
	constructor(filter, issue, input, options) {
		super(input, options);
		this.filter = filter;
		this.issue = issue;
	}
};
/**
* Constructs a schema issue for a failed transformation.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Encoding = class extends IssueNodeImpl {
	_tag = "Encoding";
	/**
	* The schema that caused the issue.
	*/
	ast;
	/**
	* The issue that occurred.
	*/
	issue;
	constructor(ast, issue, input, options) {
		super(input, options);
		this.ast = ast;
		this.issue = issue;
	}
};
/**
* Constructs a schema issue that points to a nested location.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Pointer = class extends IssueNodeImpl {
	_tag = "Pointer";
	/**
	* The path to the location in the input that caused the issue.
	*/
	path;
	/**
	* The issue that occurred.
	*/
	issue;
	constructor(path, issue) {
		super();
		this.path = path;
		this.issue = issue;
	}
};
/**
* Constructs a schema issue for a missing key or tuple index.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var MissingKey = class extends IssueNodeImpl {
	_tag = "MissingKey";
	/**
	* The metadata for the issue.
	*/
	annotations;
	constructor(annotations) {
		super();
		this.annotations = annotations;
	}
};
/**
* Constructs a schema issue for an unexpected key or tuple index.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var UnexpectedKey = class extends IssueNodeImpl {
	_tag = "UnexpectedKey";
	/**
	* The schema that caused the issue.
	*/
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
/**
* Constructs a schema issue that groups multiple child issues.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Composite = class extends IssueNodeImpl {
	_tag = "Composite";
	/**
	* The schema that caused the issue.
	*/
	ast;
	/**
	* The issues that occurred.
	*/
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
/**
* Constructs a schema issue for an input with an invalid runtime type.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var InvalidType = class extends IssueNodeImpl {
	_tag = "InvalidType";
	/**
	* The schema that caused the issue.
	*/
	ast;
	constructor(ast, input, options) {
		super(input, options);
		this.ast = ast;
	}
};
/**
* Constructs a schema issue for a value that violates a constraint.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var InvalidValue = class extends IssueNodeImpl {
	_tag = "InvalidValue";
	/**
	* The metadata for the issue.
	*/
	annotations;
	constructor(annotations, input, options) {
		super(input, options);
		this.annotations = annotations;
	}
};
/**
* Constructs a schema issue for a value that matches no union member.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var AnyOf = class extends IssueNodeImpl {
	_tag = "AnyOf";
	/**
	* The schema that caused the issue.
	*/
	ast;
	/**
	* The issues that occurred.
	*/
	issues;
	constructor(ast, issues, input, options) {
		super(input, options);
		this.ast = ast;
		this.issues = issues;
	}
};
/**
* Constructs a schema issue for a value that matches multiple union members.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var OneOf = class extends IssueNodeImpl {
	_tag = "OneOf";
	/**
	* The schema that caused the issue.
	*/
	ast;
	/**
	* The schemas that were successful.
	*/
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
/** @internal */
function makeSingle(out, input, options) {
	if (out === void 0) return;
	if (typeof out === "boolean") return out ? void 0 : new InvalidValue(void 0, input, options);
	return makeFilterIssue(out, input, options);
}
/** @internal */
function normalizeFilterOutput(ast, out, input, options) {
	if (Array.isArray(out)) {
		if (!isReadonlyArrayNonEmpty(out)) return;
		return out.length === 1 ? makeFilterIssue(out[0], input, options) : new Composite(ast, map$4(out, (entry) => makeFilterIssue(entry, input, options)), input, options);
	}
	return makeSingle(out, input, options);
}
/**
* Returns the built-in {@link LeafHook} used by default formatters.
*
* **When to use**
*
* Use as the default leaf renderer when customizing only the {@link CheckHook}.
*
* **Details**
*
* - Checks for a `message` annotation first; returns it if present.
* - For `InvalidValue`, an `expected` annotation uses the standard expected
*   value message and includes reported input when available.
* - Otherwise generates a default message per `_tag`. When the issue reports
*   input, the message includes its formatted value where applicable:
*   - `InvalidType` → `"Expected <type>"` or `"Expected <type>, got <input>"`
*   - `InvalidValue` → `"Expected a valid value"` or `"Invalid data <input>"`
*   - `MissingKey` → `"Missing key"`
*   - `UnexpectedKey` → `"Expected no excess property"` or
*     `"Unexpected key with value <input>"`
*   - `Forbidden` → `"Forbidden operation"`
*   - `OneOf` → `"Expected exactly one member to match"` or
*     `"Expected exactly one member to match the input <input>"`
*
* **Example** (Formatting Standard Schema issues with defaultLeafHook)
*
* ```ts import.meta.vitest
* import { SchemaIssue } from "effect"
*
* const formatter = SchemaIssue.makeFormatterStandardSchemaV1({
*   leafHook: SchemaIssue.defaultLeafHook
* })
* formatter(new SchemaIssue.MissingKey(undefined)) // => { issues: [{ path: [], message: "Missing key" }] }
* ```
*
* @see {@link LeafHook}
* @see {@link makeFormatterStandardSchemaV1}
*
* @stability stable
* @category formatting
* @since 4.0.0
*/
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
/**
* Returns the built-in {@link CheckHook} used by default formatters.
*
* **When to use**
*
* Use as the default filter renderer when customizing only the {@link LeafHook}.
*
* **Details**
*
* - Looks for a `message` annotation on the filter first, then on the inner
*   issue.
* - Returns `undefined` when no annotation is found, causing the formatter to
*   fall back to `"Expected <filter>"` or, when the filter reports input,
*   `"Expected <filter>, got <input>"`.
*
* @see {@link CheckHook}
* @see {@link makeFormatterStandardSchemaV1}
*
* @stability stable
* @category formatting
* @since 4.0.0
*/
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
/**
* Creates a {@link Formatter} that converts an {@link Issue} into a
* human-readable multi-line string.
*
* **When to use**
*
* Use when you need to format a `SchemaIssue.Issue` as error messages for
* logging, CLI output, or developer-facing diagnostics.
*
* **Details**
*
* - Flattens the issue tree into `{ message, path }` entries using
*   {@link defaultLeafHook} and {@link defaultCheckHook}.
* - Includes reported input in default messages when the node producing the
*   message has an `input` field.
* - Each entry is rendered as `"<message>"` or `"<message>\n  at <path>"`.
* - Multiple entries are joined with newlines.
*
* **Gotchas**
*
* Formatting an issue can disclose input retained with `reportInput: true`.
* Wrapper inputs are not inherited by child messages, and custom messages are
* returned unchanged.
*
* **Example** (Formatting an issue as a string)
*
* ```ts import.meta.vitest
* import { SchemaIssue } from "effect"
*
* const formatter = SchemaIssue.makeFormatterDefault()
* formatter(new SchemaIssue.MissingKey(undefined)) // => "Missing key"
* ```
*
* @see {@link makeFormatterStandardSchemaV1} — produces Standard Schema V1 format instead
* @see {@link Formatter}
*
* @stability stable
* @category formatting
* @since 4.0.0
*/
function makeFormatterDefault() {
	return (issue) => formatIssue(issue, "");
}
/** @internal */
var defaultFormatter = /*#__PURE__*/ makeFormatterDefault();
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
/** @internal */
function getSchemaIssue(cause) {
	let issue;
	for (const reason of cause.reasons) {
		if (!isFailReason(reason) || !isIssue(reason.error)) return;
		issue ??= reason.error;
	}
	return issue;
}
/** @internal */
function getSchemaIssueOrThrow(cause, message) {
	const issue = getSchemaIssue(cause);
	if (issue === void 0) throw new Error(message, { cause });
	return issue;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaGetter.js
var makeGetter = (fields) => Object.assign(Object.create(Prototype$1), fields);
var passthrough_$1 = /*#__PURE__*/ makeGetter({ _tag: "Passthrough" });
function passthrough$1() {
	return passthrough_$1;
}
/**
* Creates a getter that applies a pure function to present values.
*
* **When to use**
*
* Use when you need a schema getter for a pure, infallible transformation
* between types.
* - Building encode/decode pairs for `Schema.decodeTo`.
*
* **Details**
*
* - This is the most commonly used constructor.
* - Transforms `Some(e)` to `Some(f(e))` and leaves `None` unchanged.
* - Skips `None` inputs — only called when a value is present.
* - Never fails.
*
* **Example** (Transforming strings to numbers)
*
* ```ts import.meta.vitest
* import { Schema, SchemaGetter } from "effect"
*
* const NumberFromString = Schema.String.pipe(
*   Schema.decodeTo(Schema.Number, {
*     decode: SchemaGetter.transform((s) => Number(s)),
*     encode: SchemaGetter.transform((n) => String(n))
*   })
* )
* Schema.decodeSync(NumberFromString)("42") // => 42
* ```
*
* @see {@link transformEffect} when the transformation returns an `Effect`
* @see {@link transformOptional} when you need to handle `None` inputs
* @see {@link passthrough} when no transformation is needed
*
* @stability stable
* @category transforming
* @since 4.0.0
*/
function transform$1(f) {
	return makeGetter({
		_tag: "Transform",
		transform: f
	});
}
/**
* Creates a getter that applies an effectful transformation to present values.
*
* **When to use**
*
* Use when you need a schema getter for a transformation that may fail, require
* Effect services, or run asynchronously.
*
* **Details**
*
* - Skips `None` inputs — only called when a value is present.
* - On success, wraps the result in `Some`.
* - On failure, propagates the `Issue`.
*
* **Example** (Parsing with failure)
*
* ```ts import.meta.vitest
* import { Effect, Option, SchemaGetter, SchemaIssue } from "effect"
*
* const safeParseInt = SchemaGetter.transformEffect<number, string>(
*   (s, options) => {
*     const n = parseInt(s, 10)
*     return isNaN(n)
*       ? Effect.fail(new SchemaIssue.InvalidValue({ message: "not an integer" }, s, options))
*       : Effect.succeed(n)
*   }
* )
* await Effect.runPromise(SchemaGetter.run(safeParseInt, Option.some("42"), {})) // => Option.some(42)
* ```
*
* @see {@link transform} when transformation cannot fail
* @see {@link transformOptionalEffect} when you need full `Option` control over the output
*
* @stability stable
* @category transforming
* @since 4.0.0
*/
function transformEffect$1(f) {
	return makeGetter({
		_tag: "TransformEffect",
		transform: f
	});
}
/**
* Coerces any value to a `string` using the global `String()` constructor.
*
* **When to use**
*
* Use when you need a schema getter to coerce a present encoded value to a
* string with `String()`.
*
* **Details**
*
* The getter is pure, never fails, and delegates to `globalThis.String`.
*
* **Example** (Coercing to a string)
*
* ```ts import.meta.vitest
* import { Effect, Option, SchemaGetter } from "effect"
*
* const toString = SchemaGetter.String<number>()
* Effect.runSync(SchemaGetter.run(toString, Option.some(42), {})) // => Option.some("42")
* ```
*
* @see {@link transform} for custom string conversions
*
* @stability stable
* @category converting
* @since 4.0.0
*/
function String$4() {
	return transform$1(globalThis.String);
}
/**
* Coerces any value to a `number` using the global `Number()` constructor.
*
* **When to use**
*
* Use when you need a schema getter to coerce a present encoded value to a
* number with `Number()`.
*
* **Details**
*
* The getter is pure, never fails, and delegates to `globalThis.Number`. It may
* produce `NaN` for non-numeric inputs.
*
* **Example** (Coercing to a number)
*
* ```ts import.meta.vitest
* import { Effect, Option, SchemaGetter } from "effect"
*
* const toNumber = SchemaGetter.Number<string>()
* Effect.runSync(SchemaGetter.run(toNumber, Option.some("42"), {})) // => Option.some(42)
* ```
*
* @see {@link transformEffect} for effectful or validated number parsing
*
* @stability stable
* @category converting
* @since 4.0.0
*/
function Number$3() {
	return transform$1(globalThis.Number);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaTransformation.js
/**
* Constructs schema middleware from its decode and encode functions.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
var TypeId$12 = "~effect/SchemaTransformation/Transformation";
/**
* Constructs a bidirectional schema transformation from its decode and encode getters.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Transformation = class extends Class$1 {
	[TypeId$12] = TypeId$12;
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
var passthrough_ = /*#__PURE__*/ new Transformation(/*#__PURE__*/ passthrough$1(), /*#__PURE__*/ passthrough$1());
function passthrough() {
	return passthrough_;
}
/**
* Decodes a `string` into a `number` and encodes a `number` back to a
* `string`.
*
* **When to use**
*
* Use when you need a schema transformation to parse numeric strings from APIs,
* form data, or URL parameters.
*
* **Details**
*
* Decoding coerces the string to a number like `Number(s)`. Encoding coerces
* the number to a string like `String(n)`, except that negative zero is
* preserved as `"-0"`. This does not validate that the result is finite;
* combine with `Schema.Finite` or `Schema.Int` for stricter checks.
*
* **Example** (Converting a string to a number)
*
* ```ts import.meta.vitest
* import { Schema, SchemaTransformation } from "effect"
*
* const schema = Schema.String.pipe(
*   Schema.decodeTo(Schema.Number, SchemaTransformation.numberFromString)
* )
* Schema.decodeSync(schema)("42") // => 42
* ```
*
* @see {@link bigintFromString}
* @see {@link transform}
*
* @stability stable
* @category converting
* @since 4.0.0
*/
var numberFromString = /*#__PURE__*/ new Transformation(/*#__PURE__*/ Number$3(), /*#__PURE__*/ transform$1((n) => Object.is(n, -0) ? "-0" : globalThis.String(n)));
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaAST.js
/**
* Represents Effect schemas as runtime trees.
*
* Every `Schema` has an AST made from nodes for declarations, primitives,
* literals, arrays, objects, unions, suspended schemas, checks, annotations,
* encoding links, and parsing context. Most users work with the higher-level
* `Schema` module. Use `SchemaAST` when you need to inspect schema nodes, build
* ASTs programmatically, change encoded or decoded views, collect issues, or
* run low-level schema checks.
*
* @stability stable
* @since 4.0.0
*/
function makeGuard(tag) {
	return (ast) => ast._tag === tag;
}
/**
* Narrows an {@link AST} to {@link Declaration}.
*
* **When to use**
*
* Use to recognize declaration AST nodes before running declaration-specific
* handling.
*
* @see {@link Declaration} for the AST node type narrowed by this guard
*
* @stability stable
* @category guards
* @since 3.10.0
*/
var isDeclaration = /*#__PURE__*/ makeGuard("Declaration");
/**
* Narrows an {@link AST} to {@link Never}.
*
* **When to use**
*
* Use to detect the AST node for a schema that can never match before handling
* other schema variants.
*
* @see {@link Never} for the AST node type narrowed by this guard
* @see {@link never} for the singleton `Never` AST instance
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isNever = /*#__PURE__*/ makeGuard("Never");
/**
* Narrows an {@link AST} to {@link Literal}.
*
* **When to use**
*
* Use to recognize exact string, number, boolean, or bigint literal AST nodes.
*
* @see {@link Literal} for the AST node type narrowed by this guard
* @see {@link LiteralValue} for the values stored by literal nodes
*
* @stability stable
* @category guards
* @since 3.10.0
*/
var isLiteral = /*#__PURE__*/ makeGuard("Literal");
/**
* Narrows an {@link AST} to {@link UniqueSymbol}.
*
* @stability stable
* @category guards
* @since 3.10.0
*/
var isUniqueSymbol = /*#__PURE__*/ makeGuard("UniqueSymbol");
/**
* Narrows an {@link AST} to {@link Arrays}.
*
* **When to use**
*
* Use to recognize array-like AST nodes before reading their element, rest, or
* mutability metadata.
*
* @see {@link Arrays} for the AST node type narrowed by this guard
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isArrays = /*#__PURE__*/ makeGuard("Arrays");
/**
* Narrows an {@link AST} to {@link Objects}.
*
* @stability stable
* @category guards
* @since 4.0.0
*/
var isObjects = /*#__PURE__*/ makeGuard("Objects");
/**
* Narrows an {@link AST} to {@link Suspend}.
*
* @stability stable
* @category guards
* @since 3.10.0
*/
var isSuspend = /*#__PURE__*/ makeGuard("Suspend");
/**
* Constructs a {@link Link}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Link = class {
	to;
	transformation;
	constructor(to, transformation) {
		this.to = to;
		this.transformation = transformation;
	}
};
/** @internal */
var defaultParseOptions = {};
/**
* Constructs a {@link Context}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Context = class {
	isOptional;
	isMutable;
	/** Used for constructor default values (e.g. `withConstructorDefault` API) */
	constructorDefault;
	annotations;
	constructor(isOptional, isMutable, constructorDefault = void 0, annotations = void 0) {
		this.isOptional = isOptional;
		this.isMutable = isMutable;
		this.constructorDefault = constructorDefault;
		this.annotations = annotations;
	}
};
var TypeId$11 = "~effect/Schema";
var ASTNodeImpl = class {
	[TypeId$11] = TypeId$11;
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
/**
* Constructs a {@link Declaration}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Declaration = class extends ASTNodeImpl {
	_tag = "Declaration";
	typeParameters;
	run;
	encodingChecks;
	/**
	* Parser factory {@link flip} swaps in, so a declaration can behave
	* differently when encoding. `undefined` reuses `run`.
	*/
	encodingRun;
	constructor(typeParameters, run, annotations, checks, encoding, context, encodingChecks, encodingRun) {
		super(annotations, checks, encoding, context);
		this.typeParameters = typeParameters;
		this.run = run;
		this.encodingChecks = encodingChecks;
		this.encodingRun = encodingRun;
	}
	/** @internal */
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
	/** @internal */
	recur(recur) {
		const typeParameters = mapOrSame(this.typeParameters, recur);
		return typeParameters === this.typeParameters ? this : copy(this, {
			typeParameters,
			encoding: void 0
		});
	}
	/** @internal */
	flip(recur) {
		const out = flipChecks(this.recur(recur));
		return this.run === this.encodingRun ? out : copy(out, {
			run: this.encodingRun ?? this.run,
			encodingRun: this.run,
			encoding: void 0
		});
	}
	/** @internal */
	getExpected() {
		const expected = this.annotations?.expected;
		if (typeof expected === "string") return expected;
		return "<Declaration>";
	}
};
/**
* Constructs a {@link Unknown}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Unknown = class extends ASTNodeImpl {
	_tag = "Unknown";
	/** @internal */
	getParser() {
		return fromRefinement(this, isUnknown);
	}
	/** @internal */
	getExpected() {
		return "unknown";
	}
};
/**
* Provides the singleton {@link Unknown} AST instance.
*
* **When to use**
*
* Use when you need the reusable AST singleton for a schema node that accepts
* every value while keeping parsed values opaque.
*
* @see {@link any} for the singleton that accepts every value as `any`
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var unknown = /*#__PURE__*/ new Unknown();
/**
* Constructs a {@link Literal}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Literal$1 = class extends ASTNodeImpl {
	_tag = "Literal";
	literal;
	constructor(literal, annotations, checks, encoding, context) {
		super(annotations, checks, encoding, context);
		if (typeof literal === "number" && !globalThis.Number.isFinite(literal)) throw new Error(`A numeric literal must be finite, got ${format$1(literal)}`);
		this.literal = literal;
	}
	/** @internal */
	getParser() {
		return fromConst(this, this.literal);
	}
	/** @internal */
	matchPart(s, _options) {
		return s === globalThis.String(this.literal) ? this.literal : void 0;
	}
	/** @internal */
	toCodecJson() {
		return typeof this.literal === "bigint" ? literalToString(this) : this;
	}
	/** @internal */
	toCodecStringTree() {
		return typeof this.literal === "string" ? this : literalToString(this);
	}
	/** @internal */
	getExpected() {
		return typeof this.literal === "string" ? JSON.stringify(this.literal) : globalThis.String(this.literal);
	}
};
function literalToString(ast) {
	const literalAsString = globalThis.String(ast.literal);
	return replaceEncoding(ast, [new Link(new Literal$1(literalAsString), new Transformation(transform$1(() => ast.literal), transform$1(() => literalAsString)))]);
}
/**
* Constructs a {@link String}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var String$3 = class extends ASTNodeImpl {
	_tag = "String";
	/** @internal */
	getParser() {
		return fromRefinement(this, isString$1);
	}
	/** @internal */
	matchPart(s, options) {
		const checks = this.checks;
		return checks && !options.disableChecks && collectIssues(checks, s, void 0, this, options) ? void 0 : s;
	}
	/** @internal */
	getExpected() {
		return "string";
	}
};
/**
* Provides the singleton {@link String} AST instance.
*
* **When to use**
*
* Use as the shared `SchemaAST` node for unconstrained JavaScript strings.
*
* @see {@link String} for the AST node class
* @see {@link isString} for narrowing an AST to a string node
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var string = /*#__PURE__*/ new String$3();
/**
* Constructs a {@link Number}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Number$2 = class extends ASTNodeImpl {
	_tag = "Number";
	/** @internal */
	getParser() {
		return fromRefinement(this, isNumber);
	}
	/** @internal */
	matchKey(s, options) {
		return this._match(isStringNumberRegExp, s, options);
	}
	/** @internal */
	matchPart(s, options) {
		return this._match(isStringFiniteRegExp, s, options);
	}
	_match(regexp, s, options) {
		if (!regexp.test(s)) return void 0;
		const value = globalThis.Number(s);
		if (options.disableChecks || !this.checks) return value;
		return collectIssues(this.checks, value, void 0, this, options) ? void 0 : value;
	}
	/** @internal */
	toCodecJson() {
		if (this.checks && (hasCheck(this.checks, "effect/schema/isFinite") || hasCheck(this.checks, "effect/schema/isInt"))) return this;
		return replaceEncoding(this, [numberToJson]);
	}
	/** @internal */
	toCodecStringTree() {
		if (this.toCodecJson() === this) return replaceEncoding(this, [finiteToString]);
		return replaceEncoding(this, [numberToString]);
	}
	/** @internal */
	getExpected() {
		return "number";
	}
};
function hasCheck(checks, id) {
	return checks.some((check) => check.annotations?.representation?.id === id || check._tag === "FilterGroup" && hasCheck(check.checks, id));
}
/**
* Provides the singleton {@link Number} AST instance.
*
* **When to use**
*
* Use when you need the canonical `SchemaAST` node for schemas that accept any
* JavaScript number value.
*
* @see {@link Number} for the AST node class and serialization behavior
* @see {@link Literal} for exact finite numeric literal AST nodes
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var number = /*#__PURE__*/ new Number$2();
/**
* Constructs a {@link Arrays}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
	/** @internal */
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
	/** @internal */
	recur(recur) {
		const elements = mapOrSame(this.elements, recur);
		const rest = mapOrSame(this.rest, recur);
		return elements === this.elements && rest === this.rest ? this : new Arrays(this.isMutable, elements, rest, this.annotations, this.checks, void 0, this.context, this.encodingChecks);
	}
	/** @internal */
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	/** @internal */
	getExpected() {
		return "array";
	}
};
/** @internal */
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
/** @internal */
var parseArray = /*#__PURE__*/ iterateEager()(parseArrayOptions);
var parseArrayConcurrent = /*#__PURE__*/ iterateConcurrent()(parseArrayOptions);
var wrapPropertyKeyIssue = (s, ast, key, exit) => {
	if (exit.cause.reasons.length === 0) return exit;
	const issue = getSchemaIssue(exit.cause);
	if (issue === void 0) return failCause$1(map$2(exit.cause, (issue) => new Composite(ast, [new Pointer([key], issue)], s.input, s.options)));
	return addIssue(s, ast, new Pointer([key], issue));
};
var addIssue = (s, ast, issue) => {
	if (s.options.errors !== "all") return fail$5(new Composite(ast, [issue], s.input, s.options));
	if (s.issues) s.issues.push(issue);
	else s.issues = [issue];
};
/**
* floating point or integer, with optional exponent
*
* The mantissa alternation keeps rejection linear: `\d*\.?\d+` retries
* every split of a long digit run.
* @internal
*/
var FINITE_PATTERN = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[Ee][+-]?\\d+)?";
/**
* Returns the object keys that match the index signature parameter schema.
* @internal
*/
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
function combineChecks(a, b) {
	if (!a) return b;
	if (!b) return a;
	return [...a, ...b];
}
/** @internal */
var toCandidate = /*#__PURE__*/ memoizeIdempotent((ast) => {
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
/** @internal */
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
var candidateIndexCache = /*#__PURE__*/ new WeakMap();
var emptyCandidates = /*#__PURE__*/ Object.freeze([]);
var getRuntimeType = (input) => input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
var objectPrototypeKeys = /*#__PURE__*/ new Set(Reflect.ownKeys(Object.prototype)).add("__proto__");
/**
* Fields named after `Object.prototype` members must be own properties.
*
* @internal
*/
var requiresOwnProperty = (key) => objectPrototypeKeys.has(typeof key === "number" ? globalThis.String(key) : key);
var hasPropertySignature = (input, key) => Object.hasOwn(input, key) || key in input && !requiresOwnProperty(key);
/** @internal */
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
			literalCandidates ??= /* @__PURE__ */ new Map();
			const literal = isLiteral(encoded) ? encoded.literal : encoded.symbol;
			literalOf[i] = literal;
			let arr = literalCandidates.get(literal);
			if (!arr) literalCandidates.set(literal, arr = []);
			arr.push(i);
		} else onlyLiterals = false;
		const sentinels = collectSentinels(encoded);
		if (sentinels.length) {
			bySentinel ??= /* @__PURE__ */ new Map();
			sentinelCandidateCount++;
			for (const { key, literal } of sentinels) {
				let entry = bySentinel.get(key);
				if (!entry) bySentinel.set(key, entry = [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Set()]);
				entry[1].add(i);
				let indexes = entry[0].get(literal);
				if (!indexes) entry[0].set(literal, indexes = /* @__PURE__ */ new Set());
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
		const candidates = /* @__PURE__ */ new Map();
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
/**
* Constructs a {@link Union}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
	/** @internal */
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
	/** @internal */
	recur(recur) {
		const types = mapOrSame(this.types, recur);
		return types === this.types ? this : copy(this, {
			types,
			encoding: void 0
		});
	}
	/** @internal */
	flip(recur) {
		return flipChecks(this.recur(recur));
	}
	/** @internal */
	matchPart(s, options) {
		for (const type of this.types) {
			const out = type.matchPart(s, options);
			if (out !== void 0) return out;
		}
	}
	/** @internal */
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
var parseUnion = /*#__PURE__*/ iterateEager()({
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
var nonFiniteLiterals = /*#__PURE__*/ new Union$1([
	/*#__PURE__*/ new Literal$1("Infinity"),
	/*#__PURE__*/ new Literal$1("-Infinity"),
	/*#__PURE__*/ new Literal$1("NaN")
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
/**
* Constructs a {@link Filter}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
var Filter = class extends Class$1 {
	_tag = "Filter";
	run;
	annotations;
	/**
	* Whether the parsing process should be aborted after this check has failed.
	*/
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
/**
* Constructs a {@link FilterGroup}.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
/** @internal */
function makeFilter$1(filter, annotations, aborted = false) {
	return new Filter((input, ast, options) => normalizeFilterOutput(ast, filter(input, ast, options), input, options), annotations, aborted);
}
/** @internal */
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
var numberToJson = /*#__PURE__*/ new Link(/*#__PURE__*/ new Union$1([/* @__PURE__ */ appendChecks(number, [/*#__PURE__*/ isFinite()]), nonFiniteLiterals]), /*#__PURE__*/ new Transformation(/*#__PURE__*/ Number$3(), /*#__PURE__*/ transform$1((n) => globalThis.Number.isFinite(n) ? n : globalThis.String(n))));
/**
* Creates a {@link Filter} that validates strings by running `RegExp.test`.
*
* **When to use**
*
* Use when string validation should be represented as a schema `Filter` backed
* by a regular expression.
*
* **Details**
*
* The filter can be used with `Schema.check` or attached directly to a
* `String` AST node through checks. The regular expression is cloned and its
* `lastIndex` is reset before each test, so global and sticky expressions are
* deterministic and the provided regular expression is not mutated. The
* regular expression source is stored in annotations for serialization and
* arbitrary generation.
*
* **Gotchas**
*
* Arbitrary metadata preserves both `regExp.source` and `regExp.flags`.
* Implementations that cannot consume all flags may still use the source as a
* generation hint because the Schema filter validates every generated value.
* JSON Schema has no way to carry JavaScript regular-expression flags. Unless
* annotations provide `toJsonSchema`, the RegExp constraint is omitted from
* JSON Schema export.
*
* **Example** (Validating an email pattern)
*
* ```ts import.meta.vitest
* import { SchemaAST } from "effect"
*
* const emailFilter = SchemaAST.isPattern(/^[^@]+@[^@]+$/)
* emailFilter.run("alice@example.com", SchemaAST.string, {}) // => undefined
* emailFilter.run("invalid", SchemaAST.string, {})?._tag // => "InvalidValue"
* ```
*
* @see {@link Filter}
* @stability stable
* @category constructors
* @since 4.0.0
*/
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
var bodyOwners = /*#__PURE__*/ new WeakMap();
function copy(ast, changes) {
	return Object.assign(Object.create(Object.getPrototypeOf(ast)), ast, changes);
}
function copyBody(ast, changes) {
	const out = copy(ast, changes);
	bodyOwners.set(out, getContextOwner(ast));
	return out;
}
/** @internal */
function getContextOwner(ast) {
	const existing = bodyOwners.get(ast);
	if (existing !== void 0) return existing;
	if (ast.encoding === void 0) return ast;
	const owner = copy(ast, { encoding: void 0 });
	bodyOwners.set(ast, owner);
	return owner;
}
/** @internal */
function replaceEncoding(ast, encoding) {
	return ast.encoding === encoding ? ast : copyBody(ast, { encoding });
}
/** @internal */
function replaceContext(ast, context) {
	if (ast.context === context) return ast;
	const owner = getContextOwner(ast);
	if (owner.context === context && owner.encoding === ast.encoding) return owner;
	return copyBody(ast, { context });
}
/** @internal */
function annotate(ast, annotations) {
	if (ast.checks) return replaceChecks(ast, mapLast(ast.checks, (check) => check.annotate(annotations)));
	return copy(ast, { annotations: {
		...ast.annotations,
		...annotations
	} });
}
/** @internal */
function replaceChecks(ast, checks) {
	if (ast._tag === "Suspend" && checks) throw new Error("Cannot add checks to Suspend");
	if (ast.checks === checks) return ast;
	return copy(ast, { checks });
}
/** @internal */
function appendChecks(ast, checks) {
	return replaceChecks(ast, combineChecks(ast.checks, checks));
}
/** @internal */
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
/** @internal */
function applyToLastLink(f) {
	return (ast) => ast.encoding ? replaceEncoding(ast, updateLastLink(ast.encoding, f)) : ast;
}
/** @internal */
function replaceContextLastLink(ast, context) {
	return applyToLastLink((ast) => replaceContext(ast, context))(ast);
}
/** @internal */
function applyToSelfOrLastLinkEncoding(f) {
	function out(ast) {
		return ast.encoding ? replaceEncoding(ast, updateLastLink(ast.encoding, out)) : f(ast);
	}
	return memoize(out);
}
/** @internal */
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
/** @internal */
function annotateKey(ast, annotations) {
	return updateContext(ast, void 0, void 0, void 0, ast.context ? {
		...ast.context.annotations,
		...annotations
	} : annotations);
}
/**
* Attaches a `Transformation` to the `to` AST, making it decode from the
* `from` AST and encode back to it.
*
* **Details**
*
* This is the low-level primitive behind `Schema.decodeTo`. It appends a
* {@link Link} to the `to` node's encoding chain.
*
* - Returns a new AST with the same type as `to`.
*
* @see {@link Link}
* @see {@link Encoding}
* @see {@link flip}
* @stability stable
* @category transforming
* @since 4.0.0
*/
function decodeTo$1(from, to, transformation) {
	return appendTransformation(from, transformation, to);
}
/**
* Returns `true` if the AST node represents an optional property.
*
* **Details**
*
* Checks `ast.context?.isOptional`. Defaults to `false` when no
* {@link Context} is set.
*
* @see `Schema.optionalKey`
* @see {@link Context}
* @stability stable
* @category predicates
* @since 4.0.0
*/
function isOptional(ast) {
	return ast.context?.isOptional ?? false;
}
/** @internal */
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
	const nodes = /* @__PURE__ */ new Set([root]);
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
var preservesShape = /*#__PURE__*/ new WeakSet();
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
var types = /*#__PURE__*/ new WeakMap();
var reversed = /*#__PURE__*/ new WeakMap();
var encoded = /*#__PURE__*/ new WeakSet();
var reprojected = /*#__PURE__*/ new WeakSet();
var flippedFrom = /*#__PURE__*/ new WeakMap();
var flippedThunks = /*#__PURE__*/ new WeakMap();
/**
* Strips all encoding transformations from an AST, returning the decoded
* (type-level) representation.
*
* **Details**
*
* - Memoized: same input reference → same output reference.
* - Recursively walks into composite nodes ({@link Arrays}, {@link Objects},
*   {@link Union}, {@link Suspend}).
*
* **Example** (Getting the type AST)
*
* ```ts import.meta.vitest
* import { Schema, SchemaAST } from "effect"
*
* const schema = Schema.NumberFromString
* const typeAst = SchemaAST.toType(schema.ast)
* typeAst._tag // => "Number"
* ```
*
* @see {@link toEncoded}
* @see {@link flip}
* @stability stable
* @category transforming
* @since 4.0.0
*/
var toType = (ast) => flippedFrom.has(ast) ? toFlippedType(ast) : stripEncoding(ast);
var toFlippedType = /*#__PURE__*/ memoize((ast) => {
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
/**
* Returns the encoded (wire-format) AST by flipping and then stripping
* encodings.
*
* **Details**
*
* Equivalent to `toType(flip(ast))`. This gives you the AST that describes
* the shape of the serialized/encoded data.
*
* - Memoized: same input reference → same output reference.
*
* **Example** (Getting the encoded AST)
*
* ```ts import.meta.vitest
* import { Schema, SchemaAST } from "effect"
*
* const schema = Schema.NumberFromString
* const encodedAst = SchemaAST.toEncoded(schema.ast)
* encodedAst._tag // => "String"
* ```
*
* @see {@link toType}
* @see {@link flip}
* @stability stable
* @category transforming
* @since 4.0.0
*/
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
/**
* Swaps the decode and encode directions of an AST's {@link Encoding} chain.
*
* **Details**
*
* After flipping, what was decoding becomes encoding and vice versa. This is
* the core operation behind `Schema.encodeEffect` — encoding a value is decoding
* with a flipped SchemaAST.
*
* - Memoized: same input reference → same output reference.
* - Recursively walks composite nodes.
*
* @see {@link toType}
* @see {@link toEncoded}
* @stability stable
* @category transforming
* @since 4.0.0
*/
var flip = /*#__PURE__*/ memoize((ast) => {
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
var refinements = /*#__PURE__*/ new WeakMap();
function fromRefinement(ast, refinement) {
	const parser = (input, options) => {
		if (input === missing) return missingExit;
		if (refinement(input)) return sameExit;
		return fail$4(new InvalidType(ast, input, options));
	};
	refinements.set(parser, refinement);
	return parser;
}
/** @internal */
var parameterFromPropertyKey = /*#__PURE__*/ applyToSelfOrLastLinkEncodingIdempotent((ast) => {
	switch (ast._tag) {
		default: return ast;
		case "Number": return ast.toCodecStringTree();
		case "Union": return ast.recur(parameterFromPropertyKey);
	}
});
/** @internal */
var parameterFromString = /*#__PURE__*/ applyToSelfOrLastLinkEncodingIdempotent((ast) => {
	switch (ast._tag) {
		default: return ast;
		case "Symbol":
		case "UniqueSymbol": return ast.toCodecStringTree();
		case "Union": return ast.recur(parameterFromString);
	}
});
var isStringFiniteRegExp = /*#__PURE__*/ new globalThis.RegExp(`^${FINITE_PATTERN}$`);
var isStringNumberRegExp = /*#__PURE__*/ new globalThis.RegExp(`^(?:${FINITE_PATTERN}|Infinity|-Infinity|NaN)$`);
/** @internal */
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
var finiteString = /*#__PURE__*/ appendChecks(string, [/*#__PURE__*/ isStringFinite()]);
var finiteToString = /*#__PURE__*/ new Link(finiteString, numberFromString);
var numberToString = /*#__PURE__*/ new Link(/*#__PURE__*/ new Union$1([finiteString, nonFiniteLiterals]), numberFromString);
/** @internal */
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
/** @internal */
function getConstructorDescriptor(ast) {
	if (!isDeclaration(ast)) return void 0;
	const getDescriptor = ast.annotations?.[CONSTRUCTOR_ANNOTATION_KEY];
	return isFunction(getDescriptor) ? getDescriptor(ast.typeParameters) : void 0;
}
function isStringTreeLeaf(u) {
	return u === void 0 || typeof u === "string";
}
function isTree(u, isLeaf) {
	const cache = /* @__PURE__ */ new WeakMap();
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
/**
* Returns true if the value is a StringTree value.
*
* When a cyclic reference is detected, returns false.
*
* @internal
*/
function isStringTree(u) {
	return isTree(u, isStringTreeLeaf);
}
/** @internal */
var unknownToStringTree = /*#__PURE__*/ new Link(/* @__PURE__ */ new Declaration([], () => (input, ast, options) => isStringTree(input) ? sameExit : fail$4(new InvalidType(ast, input, options)), {
	expected: "StringTree",
	toCodecStringTree: () => void 0
}), /*#__PURE__*/ passthrough());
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
/** @internal */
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
/** @internal */
function compileField(ast, compile) {
	const parser = compile(ast);
	return ast.context?.constructorDefault === void 0 ? parser : withDefault$1(ast, parser);
}
/** @internal */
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
/** @internal */
var invalid = /*#__PURE__*/ Symbol();
var cache = /*#__PURE__*/ new WeakMap();
/** @internal */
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
/** @internal */
function lazyParser(resolve, ast, operation) {
	const entry = resolve(ast);
	if (entry.compiled === void 0 || Object.hasOwn(entry, operation)) return entry[operation];
	let parser;
	return (input, options) => (parser ??= entry[operation])(input, options);
}
/** @internal */
function resolve$1(ast) {
	const cached = cache.get(ast);
	if (cached !== void 0) return cached;
	const entry = new InterpretedEntry(ast);
	cache.set(ast, entry);
	return entry;
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/SchemaParser.js
/**
* Runs schemas against real values.
*
* Schema parsers construct values from schema input, check whether a value
* matches a schema, decode encoded input, and encode decoded values back to
* their external form. This module exposes those operations through several
* result styles, including `Effect`, `Promise`, `Exit`, `Option`, `Result`, and
* synchronous functions that throw. It also contains the lower-level runner that
* walks a schema AST and reports schema failures as `SchemaIssue.Issue` values.
*
* @stability stable
* @since 4.0.0
*/
/**
* Creates an effectful maker for the schema's decoded type side.
*
* **When to use**
*
* Use to construct decoded schema values in `Effect` while preserving
* construction failures as `SchemaIssue.Issue` values in the error channel.
*
* **Details**
*
* The returned function accepts constructor input, applies constructor defaults,
* runs type-side validation unless checks are disabled, and fails with a
* `SchemaIssue.Issue` when construction fails.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function makeEffect(schema) {
	const ast = schema.ast;
	let entry;
	return (input, options) => constructEffect(entry ??= resolve$1(toType(ast)), input, constructorParseOptions(options));
}
/**
* Creates a synchronous maker that returns `Option.some` with the constructed
* value on success, or `Option.none` when construction fails with schema issues.
*
* **When to use**
*
* Use when you need to validate schema constructor input and only care whether
* construction succeeds, without exposing `SchemaIssue.Issue` details.
*
* **Gotchas**
*
* Only causes made entirely of schema issues are converted to `Option.none`.
* Causes that contain defects, interruptions, or asynchronous work at this
* synchronous boundary throw an `Error` whose cause is the underlying `Cause`.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function makeOption(schema) {
	const parser = makeEffect(schema);
	return (input, options) => exitToOption(runSyncExit(parser(input, options)));
}
/**
* Creates a synchronous maker for the schema's decoded type side.
*
* **When to use**
*
* Use to construct decoded schema values synchronously when invalid input
* should throw an `Error` whose cause is `SchemaIssue.Issue`.
*
* **Details**
*
* The returned function constructs a value from constructor input and throws an
* `Error` with the `SchemaIssue.Issue` in its `cause` when construction fails.
* Schema validation failures use the generic message `"Schema validation failed"`.
* Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
* human-readable details are needed.
*
* **Gotchas**
*
* Causes that contain defects, interruptions, or asynchronous work at this
* synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
* instead of being converted to a schema validation error.
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function make$6(schema) {
	return makeConstructorSync(toType(schema.ast));
}
/**
* Creates an effectful decoder for `unknown` input.
*
* **When to use**
*
* Use when you need to decode untyped boundary input in an `Effect` whose
* failure channel is `SchemaIssue.Issue`, while preserving transformations
* and service requirements.
*
* **Details**
*
* The returned function succeeds with the schema's decoded `Type` or fails with a
* `SchemaIssue.Issue`. Decoding service requirements are preserved in the returned
* `Effect`. Parse options may be provided when creating the decoder and overridden
* when applying it.
*
* @see {@link decodeEffect} for input already typed as the schema's `Encoded` type
*
* @stability stable
* @category decoding
* @since 4.0.0
*/
function decodeUnknownEffect(schema, options) {
	return withParseOptions(run$1(schema.ast), options);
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
/** @internal */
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
/** @internal */
var TypeId$10 = "~effect/Schema/Schema";
var RebuildOptions = /*#__PURE__*/ Symbol();
var SchemaProto = {
	[TypeId$10]: TypeId$10,
	get make() {
		const value = make$6(this);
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
		return make$5(ast, this[RebuildOptions]);
	}
};
/** @internal */
function make$5(ast, options) {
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
/** @internal */
function toCodecStringTree$1(schema) {
	return make$5(toCodecStringTreeAST(schema.ast), { schema });
}
var toStringTreeReorder = /*#__PURE__*/ makeReorder((ast) => {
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
			const typeParameters = ast.typeParameters.map((tp) => make$5(recur(toEncoded(tp))));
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
var nullToString = /*#__PURE__*/ new Link(/*#__PURE__*/ new Literal$1("null"), /*#__PURE__*/ new Transformation(/*#__PURE__*/ transform$1(() => null), /*#__PURE__*/ transform$1(() => "null")));
var booleanToString = /*#__PURE__*/ new Link(/*#__PURE__*/ new Union$1([/*#__PURE__*/ new Literal$1("true"), /*#__PURE__*/ new Literal$1("false")]), /*#__PURE__*/ new Transformation(/*#__PURE__*/ transform$1((s) => s === "true"), /*#__PURE__*/ String$4()));
var arrayFromSingleTransformation = /*#__PURE__*/ new Transformation(/*#__PURE__*/ transform$1((input) => typeof input === "string" ? [input] : input), /*#__PURE__*/ passthrough$1());
var isCodecArrayFromSingleLink = (link) => link.transformation === arrayFromSingleTransformation;
var toCodecStringTreeAST = /*#__PURE__*/ makeCodecDerivation((ast, recur) => toCodecStringTreeASTStep(ast, recur, (ast) => {
	throw new globalThis.Error("Missing structural codec for StringTree", { cause: ast });
}), { stopAt: isCodecArrayFromSingleLink });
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
/**
* Error thrown or returned when schema decoding or encoding fails.
*
* **Details**
*
* The `issue` field contains a structured {@link SchemaIssue.Issue} tree describing
* every validation failure, including the path to the problematic value and
* the expected type or constraint. The `message` field renders the issue tree
* with the default formatter.
*
* **Gotchas**
*
* Parsing with `reportInput: true` adds an enumerable `input` field to
* value-bearing issues. Built-in messages may include reported input, and
* custom annotations or messages are not sanitized.
*
* **Example** (Inspecting a SchemaError)
*
* ```ts import.meta.vitest
* import { Result, Schema } from "effect"
*
* const result = Schema.decodeUnknownResult(Schema.Number)("not a number")
* const message = Result.isFailure(result) ? result.failure.message : ""
* message // => "Expected number"
* ```
*
* @see {@link isSchemaError} for narrowing unknown values
* @stability stable
* @category errors
* @since 4.0.0
*/
var SchemaError = class extends (/*#__PURE__*/ TaggedError("SchemaError")) {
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
/**
* Creates a schema from an AST (Abstract Syntax Tree) node.
*
* **Details**
*
* This is the fundamental constructor for all schemas in the Effect Schema
* library. It takes an AST node and wraps it in a fully-typed schema that
* preserves all type information and provides the complete schema API.
*
* The `make` function is used internally to create all primitive schemas like
* `String`, `Number`, `Boolean`, etc., as well as more complex schemas. It's
* the bridge between the untyped AST representation and the strongly-typed
* schema.
*
* @stability stable
* @category constructors
* @since 3.10.0
*/
var make$4 = make$5;
/**
* Schema for `string` values. Validates that the input is `typeof` `"string"`.
*
* @stability stable
* @category schemas
* @since 4.0.0
*/
var String$2 = /*#__PURE__*/ make$4(string);
globalThis.RegExp;
globalThis.URL;
globalThis.File;
globalThis.URLSearchParams;
globalThis.Uint8Array;
/**
* Converts a schema to the StringTree canonical codec, where every leaf value
* becomes a string while preserving the original structure.
*
* **Details**
*
* Derivation does not run transformations. Annotation links may be asynchronous,
* may fail, and may use optional services; the consuming parser chooses the
* execution and failure handling. Links cannot require services not declared by
* the input schema because hooks do not widen the returned service types.
*
* **Gotchas**
*
* Declarations must provide a structural `toCodecStringTree`, `toCodecJson`, or
* `toCodec` encoding. A callback can return `undefined` when the declaration is
* already in canonical StringTree form.
*
* @stability stable
* @category converting
* @since 4.0.0
*/
var toCodecStringTree = toCodecStringTree$1;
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
	self.transform = (upstream, scope) => catchCause(transform(upstream, scope), (cause) => succeed$1(failCause(cause)));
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
var fail$2 = (error) => fromPull(succeed$1(fail$4(error)));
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
var TypeId$6 = "~effect/PlatformError";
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
	[TypeId$6] = TypeId$6;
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
var TypeId$5 = "~effect/Stream";
var streamVariance = {
	_R: identity,
	_E: identity,
	_A: identity
};
var Stream = function(channel) {
	this.channel = channel;
};
Stream.prototype = {
	[TypeId$5]: streamVariance,
	pipe() {
		return pipeArguments(this, arguments);
	}
};
/** @internal */
var fromChannel$1 = (channel) => new Stream(channel);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/Sink.js
var TypeId$4 = "~effect/Sink";
var sinkVariance = {
	_A: identity,
	_In: identity,
	_L: identity,
	_E: identity,
	_R: identity
};
var SinkProto = {
	[TypeId$4]: sinkVariance,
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
var fail$1 = (e) => fromEffectEnd(fail$4(e));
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
var TypeId$3 = "~effect/FileSystem";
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
	[TypeId$3]: TypeId$3,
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
var TypeId$2 = "~effect/Path";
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
var make$3 = (impl) => Path.of({
	...impl,
	[TypeId$2]: TypeId$2,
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
var posixImpl = /*#__PURE__*/ make$3({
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
var layer = /*#__PURE__*/ succeed$2(Path)(posixImpl);
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/ConfigProvider.js
/**
* Data sources used by `Config` to load raw configuration values. A
* `ConfigProvider` reads paths from places such as environment variables,
* JavaScript objects, `.env` contents, or directories, and returns a uniform
* `Node` shape that config schemas can decode. The module also includes helpers
* for composing providers, changing paths, and installing providers through
* layers.
*
* @stability stable
* @since 4.0.0
*/
/**
* Creates a `Value` node representing a terminal string leaf.
*
* **When to use**
*
* Use when building nodes inside a custom `ConfigProvider`'s `get`
* callback.
*
* **Details**
*
* The function returns a new plain object.
*
* **Example** (Creating a value node)
*
* ```ts import.meta.vitest
* import { ConfigProvider } from "effect"
*
* ConfigProvider.makeValue("3000") // => { _tag: "Value", value: "3000" }
* ```
*
* @see {@link makeRecord} – for object-like containers
* @see {@link makeArray} – for array-like containers
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function makeValue(value) {
	return {
		_tag: "Value",
		value
	};
}
/**
* Creates a `Record` node representing an object-like container with known
* child keys.
*
* **When to use**
*
* Use when you need to describe a directory or JSON object inside a custom
* provider.
*
* **Details**
*
* The optional `value` allows a node to be both a container and a leaf at the
* same time (for example, an env var `A=x` that also has children `A_FOO` and
* `A_BAR`).
*
* **Example** (Creating a record node)
*
* ```ts import.meta.vitest
* import { ConfigProvider } from "effect"
*
* const node = ConfigProvider.makeRecord(new Set(["host", "port"]))
* node._tag // => "Record"
* if (node._tag === "Record") {
*   node.keys // => new Set(["host", "port"])
*   node.value // => undefined
* }
* ```
*
* @see {@link makeValue} – for terminal leaves
* @see {@link makeArray} – for array-like containers
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function makeRecord(keys, value) {
	return {
		_tag: "Record",
		keys,
		value
	};
}
/**
* Creates an `Array` node representing an indexed container with a known
* length.
*
* **When to use**
*
* Use when you need to describe a JSON array or numerically indexed env vars
* inside a custom provider.
*
* **Details**
*
* The optional `value` allows a node to be both a container and a leaf at the
* same time.
*
* **Example** (Creating an array node)
*
* ```ts import.meta.vitest
* import { ConfigProvider } from "effect"
*
* ConfigProvider.makeArray(3) // => { _tag: "Array", length: 3, value: undefined }
* ```
*
* @see {@link makeValue} – for terminal leaves
* @see {@link makeRecord} – for object-like containers
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function makeArray(length, value) {
	return {
		_tag: "Array",
		length,
		value
	};
}
/**
* Context reference for the active raw configuration provider, registered in the context with a
* default value of `fromEnv()`. Because it is a `Context.Reference`, it is
* available without explicit provision; `Config` schemas automatically resolve
* it.
*
* **When to use**
*
* Use to override the active raw configuration provider for an entire program,
* or retrieve the current provider inside an Effect.
*
* **Example** (Providing a custom provider)
*
* ```ts import.meta.vitest
* import { ConfigProvider, Effect } from "effect"
*
* const provider = ConfigProvider.fromUnknown({ port: 8080 })
*
* const program = Effect.gen(function*() {
*   const current = yield* ConfigProvider.ConfigProvider
*   return current
* }).pipe(
*   Effect.provideService(ConfigProvider.ConfigProvider, provider)
* )
*
* Effect.runSync(program) === provider // => true
* ```
*
* @see {@link layer} – install a provider as a Layer
* @see {@link layerAdd} – add a fallback provider as a Layer
*
* @stability stable
* @category services
* @since 4.0.0
*/
var ConfigProvider = /*#__PURE__*/ Reference("effect/ConfigProvider", { defaultValue: () => fromEnv() });
var Proto$2 = {
	...PipeInspectableProto,
	toJSON() {
		return { _id: "ConfigProvider" };
	}
};
var identityPath = (path) => path;
function makeProvider(load, mapInput) {
	const self = Object.create(Proto$2);
	self.load = load;
	self.mapInput = mapInput;
	return self;
}
function makeSource(get, transform) {
	return makeProvider((path) => get(transform(path)), (f) => makeSource(get, (path) => f(transform(path))));
}
/**
* Creates a `ConfigProvider` from a raw lookup function.
*
* **When to use**
*
* Use when implementing a provider backed by a custom store, such as a
* database, remote API, or in-memory map.
*
* **Details**
*
* The `get` callback receives a `Path` and must return
* `Effect<Node | undefined, SourceError>`. Return `undefined` when the path does
* not exist, a `Node` when it does, and fail with `SourceError` only when the
* source cannot be read.
*
* Providers created by `make` also implement the path-transformation
* capability used by {@link mapInput}, {@link constantCase}, and
* {@link nested}.
*
* **Example** (Creating a simple in-memory provider)
*
* ```ts import.meta.vitest
* import { ConfigProvider, Effect } from "effect"
*
* const data: Record<string, string> = {
*   host: "localhost",
*   port: "5432"
* }
*
* const provider = ConfigProvider.make((path) => {
*   const key = path.join(".")
*   const value = data[key]
*   return Effect.succeed(
*     value !== undefined ? ConfigProvider.makeValue(value) : undefined
*   )
* })
*
* Effect.runSync(provider.load(["host"])) // => ConfigProvider.makeValue("localhost")
* ```
*
* @see {@link fromEnv} – pre-built provider for environment variables
* @see {@link fromUnknown} – pre-built provider for JSON objects
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function make$2(get) {
	return makeSource(get, identityPath);
}
function emptyStringAsMissing(value, preserveEmptyStrings) {
	return value === "" && !preserveEmptyStrings ? void 0 : value;
}
/**
* Creates a `ConfigProvider` backed by an explicit environment record.
*
* **When to use**
*
* Use when a restricted runtime cannot evaluate the automatic environment
* detection performed by {@link fromEnv}, or whenever the environment record
* must be supplied explicitly.
*
* **Details**
*
* `undefined` values are ignored. Path lookup and child discovery otherwise
* use the same environment-variable semantics as {@link fromEnv}.
*
* Environment variable names are captured at construction time to establish
* record keys and array lengths. The supplied record remains live for value
* lookups, so updates to known paths are observed by later loads. Keys added
* after construction can be loaded directly, but do not appear in captured
* parent record keys or array lengths.
*
* Literal empty strings are treated as missing values by default. Pass
* `{ preserveEmptyStrings: true }` to keep empty strings as explicit values.
*
* @see {@link fromEnv} – automatically reads the runtime environment
*
* @stability stable
* @category constructors
* @since 4.0.0
*/
function fromEnvRecord(env, options) {
	const preserveEmptyStrings = options?.preserveEmptyStrings === true;
	const trie = buildEnvTrie(env);
	return make$2((path) => succeed$1(nodeAtEnv(trie, env, path, preserveEmptyStrings)));
}
/**
* Creates a `ConfigProvider` backed by environment variables.
*
* **When to use**
*
* Use to read configuration from `process.env`, which is the default when no
* provider is explicitly set, or pass a custom env record for testing.
*
* **Details**
*
* Path segments are joined with `_` for direct lookup, and env var names are
* also split on `_` to build a trie for child key discovery. This means
* `DATABASE_HOST=localhost` is accessible at both path `["DATABASE_HOST"]`
* and `["DATABASE", "HOST"]`. If all immediate children of a trie node have
* purely numeric names, the node is reported as an `Array`; otherwise as a
* `Record`.
*
* The default environment merges `process.env` and `import.meta.env` (when
* available). Override by passing `{ env: { ... } }`, which behaves like
* {@link fromEnvRecord}.
*
* Literal empty strings are treated as missing values when loaded as values by
* default. Pass `{ preserveEmptyStrings: true }` to keep empty strings as
* explicit values. Child discovery still reflects the environment variable
* names present in the source.
*
* Never fails with `SourceError` — all lookups are synchronous.
*
* **Gotchas**
*
* Without `env`, the environment is read once, when the first lookup effect
* runs, not when the provider is created. Later lookups, including those
* through providers derived with {@link mapInput}, {@link nested}, or
* {@link constantCase}, reuse that snapshot and do not observe later
* environment changes. Use `fromEnvRecord({ ...process.env })` to take the
* snapshot at a chosen moment.
*
* **Example** (Reading from a custom env record)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect } from "effect"
*
* const provider = ConfigProvider.fromEnv({
*   env: {
*     DATABASE_HOST: "localhost",
*     DATABASE_PORT: "5432"
*   }
* })
*
* const host = Config.String("HOST").parse(
*   provider.pipe(ConfigProvider.nested("DATABASE"))
* )
*
* Effect.runSync(host) // => "localhost"
* ```
*
* @see {@link fromUnknown} – for JSON objects
* @see {@link fromEnvRecord} – for explicit records in restricted runtimes
* @see {@link constantCase} – bridge camelCase keys to SCREAMING_SNAKE_CASE
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
function fromEnv(options) {
	if (options?.env !== void 0) return fromEnvRecord(options.env, options);
	let provider;
	return make$2((path) => suspend(() => (provider ??= fromEnvRecord({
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
/**
* Descriptions of configuration values that can be read from a
* `ConfigProvider`. A `Config<T>` explains which keys to read, how to decode
* and validate them, and how to combine defaults, fallbacks, nested paths, and
* multiple settings. Configs are also Effects, so they can be yielded in
* `Effect.gen` after a provider has been supplied.
*
* @stability stable
* @since 4.0.0
*/
var TypeId$1 = "~effect/Config";
/**
* Represents the error type produced when config loading or validation fails.
*
* **When to use**
*
* Use when you need to inspect config loading or validation failures.
*
* **Details**
*
* Wraps either:
* - A `SourceError` — the provider could not read data (I/O failure).
* - A `SchemaError` — the data was found but did not match the schema
*   (wrong type, out of range, missing key, etc.).
*
* @see {@link orElse} – recover from a ConfigError
* @see {@link withDefault} – provide a fallback when relevant input is absent
*
* @stability stable
* @category errors
* @since 4.0.0
*/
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
var Proto$1 = {
	.../*#__PURE__*/ Prototype({
		label: "Config",
		evaluate(fiber) {
			return this.parse(fiber.getRef(ConfigProvider));
		}
	}),
	[TypeId$1]: TypeId$1,
	toJSON() {
		return { _id: "Config" };
	}
};
function make$1(evaluator) {
	const self = Object.create(Proto$1);
	self.evaluator = evaluator;
	self.parse = (provider) => flatMapEager(evaluator(provider, []), fromResult);
	return self;
}
var evaluateAt = (self, provider, pathPrefix) => self.evaluator(provider, pathPrefix);
/**
* Transforms the parsed value of a config with a pure function.
*
* **When to use**
*
* Use when you need to transform a parsed config value with a function that
* cannot fail.
*
* **Gotchas**
*
* A function that throws, such as a brand constructor with checks, produces a
* defect rather than a `ConfigError`. Validate in the schema passed to
* {@link schema} instead, where `Schema.fromBrand` applies the constructor's
* checks. For other fallible transformations, use {@link mapEffect} and fail
* with a `ConfigError`.
*
* **Example** (Uppercasing a string config)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect } from "effect"
*
* const upper = Config.String("name").pipe(
*   Config.map((s) => s.toUpperCase())
* )
*
* const provider = ConfigProvider.fromUnknown({ name: "alice" })
* Effect.runSync(upper.parse(provider)) // => "ALICE"
* ```
*
* @see {@link mapEffect} – when the transformation can fail
* @see {@link schema} – when a schema can validate the value
*
* @stability stable
* @category mapping
* @since 2.0.0
*/
var map = /*#__PURE__*/ dual(2, (self, f) => {
	return make$1((provider, pathPrefix) => map$1(evaluateAt(self, provider, pathPrefix), map$5(f)));
});
/**
* Combines multiple configs into a single config that parses all of them.
*
* **When to use**
*
* Use when you need to group related configs into a tuple or named struct.
*
* **Details**
*
* Accepts a tuple (preserves positions), an iterable, or a record of configs.
* Returns a config whose parsed value mirrors the input shape.
* Record inputs use own enumerable string and symbol properties.
* Non-enumerable and inherited properties are ignored.
*
* A combined config is absent when any child is absent and no child fails.
* Validation and source errors propagate even when another child is absent.
* An outer {@link withDefault} replaces the entire absent group, while
* {@link option} returns `None`. Apply defaults to individual children to
* preserve the values of other children.
*
* Unlike a `Schema.Struct` passed to {@link schema}, `all` combines independent
* lookups. A struct validates an existing object and fails when required fields
* are missing; `all` can recover missing children through a group default.
*
* **Example** (Defaulting an incomplete config group)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect } from "effect"
*
* const dbConfig = Config.all({
*   host: Config.String("host"),
*   port: Config.Number("port")
* }).pipe(Config.withDefault({ host: "localhost", port: 5432 }))
*
* const provider = ConfigProvider.fromUnknown({ host: "db.internal", port: 6000 })
* await Effect.runPromise(dbConfig.parse(provider)) // => { host: "db.internal", port: 6000 }
*
* const missingPort = ConfigProvider.fromUnknown({ host: "db.internal" })
* await Effect.runPromise(dbConfig.parse(missingPort)) // => { host: "localhost", port: 5432 }
* ```
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
function all(arg) {
	const configs = globalThis.Array.isArray(arg) ? arg : Symbol.iterator in arg ? [...arg] : arg;
	return make$1((provider, pathPrefix) => globalThis.Array.isArray(configs) ? mapEager(all$1(configs.map((config) => evaluateAt(config, provider, pathPrefix))), all$3) : mapEager(all$1(Object.fromEntries(ownEnumerableKeys(configs).map((key) => [key, evaluateAt(configs[key], provider, pathPrefix)]))), all$3));
}
/**
* Provides a fallback value when the config is absent.
*
* **When to use**
*
* Use when you need to make a config key optional with a sensible default.
*
* **Gotchas**
*
* Validation and source errors still propagate. For an {@link all} group, any
* absent child causes the default to replace the entire group unless another
* child fails. Apply defaults to individual children to preserve other values.
*
* A schema that successfully decodes absent input keeps its decoded value
* instead of using the default. Schema configs first represent a missing or
* incompatible provider shape as `undefined`; the default is used only when
* the schema rejects that value and no relevant input was found.
*
* **Example** (Defaulting a missing port)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect } from "effect"
*
* const port = Config.Number("port").pipe(Config.withDefault(3000))
*
* const provider = ConfigProvider.fromUnknown({})
* Effect.runSync(port.parse(provider)) // => 3000
* ```
*
* @see {@link option} – returns `Option` instead of a default value
* @see {@link orElse} – catches all errors, not just absent input
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
var withDefault = /*#__PURE__*/ dual(2, (self, defaultValue) => {
	return make$1((provider, pathPrefix) => mapEager(evaluateAt(self, provider, pathPrefix), (resolution) => isFailure$1(resolution) ? succeed$5(defaultValue) : resolution));
});
/**
* Makes a config optional: returns `Some(value)` on success and `None` when the
* config is absent.
*
* **When to use**
*
* Use when you need to handle a config key that may or may not be present.
*
* **Gotchas**
*
* Validation and source errors still propagate. For an {@link all} group, any
* absent child produces `None` unless another child fails. Successful values
* are always wrapped in `Some`, including `undefined` when the schema
* explicitly accepts it. Schema configs first represent a missing or
* incompatible provider shape as `undefined`; `None` is returned only when the
* schema rejects that value and no relevant input was found.
*
* **Example** (Reading optional config)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect, Option } from "effect"
*
* const maybePort = Config.option(Config.Number("port"))
*
* const provider = ConfigProvider.fromUnknown({})
* Effect.runSync(maybePort.parse(provider)) // => Option.none()
* ```
*
* @see {@link withDefault} – provide a concrete fallback value instead
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
var option = (self) => self.pipe(map(some), withDefault(none()));
var isSourceError = (u) => isTagged(u, "SourceError");
var cursorToString = () => "<configuration>";
var mapReasons = (f) => (self) => catchCause(self, (cause) => failCause(fromReasons(cause.reasons.map(f))));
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
var toConfigCursorAST = /*#__PURE__*/ memoize((root) => {
	const seen = /* @__PURE__ */ new WeakSet();
	const recur = applyToSelfOrLastLinkEncoding((ast) => {
		seen.add(ast);
		switch (ast._tag) {
			case "Objects": {
				const materialize = fnUntraced(function* (cursor) {
					if (cursor.node?._tag !== "Record") return;
					const node = cursor.node;
					const keys = /* @__PURE__ */ new Set();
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
/**
* Creates a `Config<T>` from a `Schema.Codec`.
*
* **When to use**
*
* Use when you need to read structured or schema-validated configuration.
*
* **Details**
*
* The optional `path` sets the local path segment(s) for the config lookup.
* It is appended to the logical path prefix accumulated from outer
* {@link nested} calls. Pass a single string for a flat key or an array for
* nested paths.
*
* Convenience constructors such as `String`, `Number`, and `Boolean` delegate
* to this API.
*
* The codec is converted to its canonical `StringTree` form. Its encoded shape
* determines how provider data is loaded: scalar schemas read a co-located
* scalar value, object schemas read declared properties and matching record
* keys, and array schemas read indexed children. A mixed-shape union loads each
* member according to that member's shape before applying the union's mode and
* checks.
*
* At the config's lookup path, a missing node or a node that cannot provide the
* representation required by the schema is decoded as `undefined`. Missing
* object properties remain omitted so the schema's property semantics still
* apply. Decoding success always wins, even when no provider input was found.
* For example,
* `Schema.UndefinedOr(Schema.String)` decodes to `undefined` and is not replaced
* by {@link withDefault}. If decoding fails and no relevant representation was
* found, the config is absent. Invalid data in a relevant representation is a
* validation failure. Provider `SourceError`s are always failures.
*
* **Gotchas**
*
* Plain `Schema.Array` and `Schema.Record` schemas use structural provider
* input. Use {@link Array} or {@link Record} when a flat separated string must
* also be accepted.
*
* `Schema.Struct` and {@link all} describe different lookup models. An
* existing object, even an empty one, is validated as a whole by a struct;
* missing required fields cause a validation failure. An `all` group combines
* independent lookups and is absent if any child is absent and none fail.
*
* The canonical `StringTree` encoding must expose a concrete scalar, object,
* array, or union shape. Opaque encodings such as `Schema.Any`,
* `Schema.Unknown`, `Schema.ObjectKeyword`, `Schema.Json`, and
* `Schema.MutableJson` are rejected synchronously when this config is
* constructed, including when they are nested in another schema. Suspended
* recursive schemas remain supported when their eventual shape is concrete.
* Declarations such as `Schema.URL` also remain supported when their canonical
* encoding has a concrete shape. To read arbitrary JSON from one scalar value,
* use `Schema.fromJsonString(Schema.Json)`.
*
* **Example** (Reading a structured config)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect, Schema } from "effect"
*
* const DbConfig = Config.schema(
*   Schema.Struct({
*     host: Schema.String,
*     port: Schema.Int
*   }),
*   "db"
* )
*
* const provider = ConfigProvider.fromUnknown({
*   db: { host: "localhost", port: 5432 }
* })
*
* Effect.runSync(DbConfig.parse(provider)) // => { host: "localhost", port: 5432 }
* ```
*
* @see {@link String} / {@link Number} / {@link Boolean} – shortcuts for
*   single-value configs
*
* @stability stable
* @category schemas
* @since 4.0.0
*/
function schema(codec, path) {
	const codecStringTree = toCodecStringTree(codec);
	const encodedAst = toEncoded(codecStringTree.ast);
	const decodeCursor = decodeUnknownEffect(make$4(toConfigCursorAST(codecStringTree.ast)));
	const localPath = typeof path === "string" ? [path] : path ?? [];
	return make$1((provider, pathPrefix) => {
		const fullPath = [...pathPrefix, ...localPath];
		return loadCursor(provider, fullPath).pipe(flatMapEager((cursor) => decodeCursor(cursor).pipe(mapEager(succeed$5), catchEager((issue) => {
			const error = new ConfigError(new SchemaError(fullPath.length > 0 ? new Pointer(fullPath, issue) : issue));
			return hasProviderInput(encodedAst, cursor.node) ? fail$4(error) : succeed$1(fail$7(error));
		}))), mapReasons((reason) => isDieReason(reason) && isSourceError(reason.defect) ? makeFailReason(new ConfigError(reason.defect)).annotate(reasonAnnotations(reason)) : reason));
	});
}
/**
* Creates a config for a single string value.
*
* **When to use**
*
* Use when reading a single string env var or config key.
*
* **Details**
*
* Shortcut for `Config.schema(Schema.String, name)`.
*
* **Example** (Reading a string config)
*
* ```ts import.meta.vitest
* import { Config, ConfigProvider, Effect } from "effect"
*
* const host = Config.String("HOST")
*
* const provider = ConfigProvider.fromUnknown({ HOST: "localhost" })
* Effect.runSync(host.parse(provider)) // => "localhost"
* ```
*
* @see {@link NonEmptyString} – rejects empty strings
* @see {@link schema} – for more complex types
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
function String$1(name) {
	return schema(String$2, name);
}
// ../../node_modules/.pnpm/effect@4.2.0/node_modules/effect/dist/FiberMap.js
/**
* Manages fibers by key inside a scope.
*
* A `FiberMap<K, A, E>` owns a map of running fibers, interrupts them when its
* scope closes, and automatically removes each entry when the corresponding
* fiber completes. Use it when a program needs to start, replace, join, or
* interrupt background work by a stable key while keeping all fibers tied to
* one scope.
*
* A fiber's success or failure does not interrupt the other fibers or close
* the map. The map removes the completed fiber and keeps accepting new ones.
*
* @stability stable
* @since 2.0.0
*/
var TypeId = "~effect/FiberMap";
/**
* Returns `true` if a value is a `FiberMap`.
*
* **Details**
*
* This is a type guard that checks for the `FiberMap` runtime marker.
*
* **Example** (Checking if a value is a FiberMap)
*
* ```ts import.meta.vitest
* import { Effect, FiberMap } from "effect"
*
* const program = Effect.gen(function*() {
*   const map = yield* FiberMap.make<string>()
*
*   return [FiberMap.isFiberMap(map), FiberMap.isFiberMap({}), FiberMap.isFiberMap(null)]
* })
*
* const actual = await Effect.runPromise(Effect.scoped(program))
* actual // => [true, false, false]
* ```
*
* @stability stable
* @category guards
* @since 2.0.0
*/
var isFiberMap = (u) => hasProperty(u, TypeId);
var Proto = {
	[TypeId]: TypeId,
	[Symbol.iterator]() {
		if (this.state._tag === "Closed") return empty$3();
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
	const self = Object.create(Proto);
	self.state = {
		_tag: "Open",
		backing,
		fibers: /* @__PURE__ */ new Set()
	};
	self.deferred = deferred;
	return self;
};
/**
* Creates a scoped `FiberMap` for storing fibers by key.
*
* **Details**
*
* When the associated Scope is closed, all fibers in the map will be
* interrupted. You can add fibers to the map using `FiberMap.set` or
* `FiberMap.run`, and the fibers will be automatically removed from the
* `FiberMap` when they complete.
*
* **Example** (Creating a scoped FiberMap)
*
* ```ts import.meta.vitest
* import { Effect, FiberMap } from "effect"
*
* const program = Effect.gen(function*() {
*   const map = yield* FiberMap.make<string>()
*
*   // run some effects and add the fibers to the map
*   yield* FiberMap.run(map, "fiber a", Effect.never)
*   yield* FiberMap.run(map, "fiber b", Effect.never)
*
*   yield* Effect.yieldNow
*   return yield* FiberMap.size(map)
* }).pipe(
*   Effect.scoped // The fibers will be interrupted when the scope is closed
* )
*
* const actual = await Effect.runPromise(program)
* actual // => 2
* ```
*
* @stability stable
* @category constructors
* @since 2.0.0
*/
var make = () => acquireRelease(sync(() => makeUnsafe(empty$1(), makeUnsafe$4())), (map) => suspend(() => {
	const state = map.state;
	if (state._tag === "Closed") return void_;
	map.state = { _tag: "Closed" };
	return interruptAll(state.fibers).pipe(into(map.deferred));
}));
var internalFiberId = -1;
var isInternalInterruption = /*#__PURE__*/ toPredicate(/*#__PURE__*/ compose(filterInterruptors, /*#__PURE__*/ has$1(internalFiberId)));
/**
* Adds a fiber to the `FiberMap` under a key using a synchronous, unsafe
* mutation.
*
* **When to use**
*
* Use when an existing forked fiber must be installed under a key immediately
* and synchronous interruption of the replaced fiber is acceptable.
*
* **Details**
*
* When the fiber completes, it is removed from the map. If the key already has
* a fiber, that previous fiber is interrupted unless `onlyIfMissing` is set;
* in that case a different new fiber is interrupted and the existing entry is
* kept, while re-registering the existing fiber is a no-op.
*
* **Example** (Adding a fiber unsafely)
*
* ```ts import.meta.vitest
* import { Deferred, Effect, Fiber, FiberMap } from "effect"
*
* const program = Effect.gen(function*() {
*   const map = yield* FiberMap.make<string>()
*   const deferred = yield* Deferred.make<string>()
*
*   // Create a fiber and add it to the map
*   const fiber = yield* Effect.forkChild(Deferred.await(deferred))
*   FiberMap.setUnsafe(map, "greeting", fiber)
*
*   yield* Deferred.succeed(deferred, "Hello")
*
*   // Join the fiber to get its successful value
*   return yield* Fiber.join(fiber)
* })
*
* const actual = await Effect.runPromise(Effect.scoped(program))
* actual // => "Hello"
* ```
*
* @stability stable
* @category combinators
* @since 4.0.0
*/
var setUnsafe = /*#__PURE__*/ dual((args) => isFiberMap(args[0]), (self, key, fiber, options) => {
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
	set(self.state.backing, key, fiber);
	self.state.fibers.add(fiber);
	if (previous._tag === "Some") previous.value.interruptUnsafe(internalFiberId);
	fiber.addObserver((exit) => {
		if (self.state._tag === "Closed") return;
		self.state.fibers.delete(fiber);
		const current = get(self.state.backing, key);
		if (isSome(current) && fiber === current.value) remove(self.state.backing, key);
		if (isFailure(exit) && (options?.propagateInterruption === true ? !isInternalInterruption(exit.cause) : !hasInterruptsOnly(exit.cause))) doneUnsafe(self.deferred, exit);
	});
});
/**
* Checks whether a key exists in the FiberMap.
*
* **Example** (Checking if a key exists unsafely)
*
* ```ts import.meta.vitest
* import { Effect, FiberMap } from "effect"
*
* const program = Effect.gen(function*() {
*   const map = yield* FiberMap.make<string>()
*
*   // Add a fiber to the map
*   yield* FiberMap.run(map, "task1", Effect.never)
*
*   // Check if keys exist
*   return [FiberMap.hasUnsafe(map, "task1"), FiberMap.hasUnsafe(map, "task2")]
* })
*
* const actual = await Effect.runPromise(Effect.scoped(program))
* actual // => [true, false]
* ```
*
* @stability stable
* @category combinators
* @since 4.0.0
*/
var hasUnsafe = /*#__PURE__*/ dual(2, (self, key) => self.state._tag === "Closed" ? false : has(self.state.backing, key));
var constInterruptedFiber = /*#__PURE__*/ function() {
	let fiber = void 0;
	return () => {
		if (fiber === void 0) fiber = runFork(interrupt$1);
		return fiber;
	};
}();
/**
* Forks an Effect and stores the resulting fiber in the `FiberMap` under a key.
*
* **Details**
*
* When the fiber completes, it is removed from the map. If the key already has
* a fiber, the previous fiber is interrupted unless `onlyIfMissing` is set.
*
* The new fiber starts interruptible, even when the caller is uninterruptible.
* By default, it runs synchronously until it suspends, yields, or completes
* before `run` returns. Set `startImmediately: false` to defer startup as in
* `Effect.forkChild`.
*
* The map owns the fiber, not the caller: it can outlive the caller's
* completion or interruption. Forking and registration are interruption-safe,
* so caller interruption cannot leave the fiber untracked. Closing the owning
* scope from another fiber interrupts managed fibers and awaits their finalizers.
*
* Set `propagateInterruption: true` to report external interruptions to
* {@link join}.
*
* **Gotchas**
*
* Uninterruptible work can delay scope closure.
*
* Replacement requests interruption of the previous fiber without waiting
* for its cleanup.
*
* **Example** (Forking effects into a map)
*
* ```ts import.meta.vitest
* import { Effect, Fiber, FiberMap } from "effect"
*
* const program = Effect.gen(function*() {
*   const map = yield* FiberMap.make<string>()
*
*   // Run effects and add the fibers to the map
*   const fiber1 = yield* FiberMap.run(map, "task1", Effect.succeed("Hello"))
*   const fiber2 = yield* FiberMap.run(map, "task2", Effect.succeed("World"))
*
*   // Join the fibers to get their successful values
*   const result1 = yield* Fiber.join(fiber1)
*   const result2 = yield* Fiber.join(fiber2)
*   return [result1, result2, yield* FiberMap.size(map)]
* })
*
* const actual = await Effect.runPromise(Effect.scoped(program))
* actual // => ["Hello", "World", 0]
* ```
*
* @stability stable
* @category combinators
* @since 2.0.0
*/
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
// ../../packages/shared/src/error-format.ts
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
/**
* Records a non-fatal caught error in structured debug logs when `OA_DEBUG_ERRORS=1`
* (or `DEBUG` / `globalThis.__OA_DEBUG_ERRORS__`) is enabled, eliminating silent empty
* `catch {}` blocks without altering non-fatal recovery semantics (#14521).
*/
var recordNonFatalError = (scope, error, detail) => {
	if (!isNonFatalDebugEnabled()) return;
	const message = error instanceof Error ? error.message : String(error);
	const suffix = detail ? ` (${detail})` : "";
	console.debug(`[${scope}] non-fatal error${suffix}: ${message}`);
};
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
	stat: (p) => suspend(() => {
		const st = syncStatOrNull(p);
		if (!st) return fail$4(toSyncFsError("stat", p, /* @__PURE__ */ new Error(`ENOENT: ${p}`)));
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
})), layer);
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
/**
* Deterministically redacts common API keys, tokens, headers, env secrets, JWTs,
* and PEM private key blocks so accidental credentials in local transcripts never
* leave the user's machine.
*/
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
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw < 0xe8d4a51000 ? Math.floor(raw * 1e3) : Math.floor(raw);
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
/**
* Parses an Antigravity `transcript.jsonl` string into clean user & assistant turns,
* skipping raw tool outputs (`GENERIC`) and system prompts (`SYSTEM_MESSAGE`).
*/
var parseAntigravityTranscriptJsonl = (raw) => {
	const messages = [];
	if (!raw || raw.length === 0) return messages;
	const lines = raw.split("\n");
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed[0] !== "{") continue;
		let obj;
		try {
			const parsed = JSON.parse(trimmed);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
			obj = parsed;
		} catch {
			continue;
		}
		const stepType = typeof obj["type"] === "string" ? obj["type"].toUpperCase() : "";
		const rawRole = typeof obj["role"] === "string" ? obj["role"].toLowerCase() : "";
		let role = null;
		if (stepType === "USER_INPUT" || rawRole === "user") role = "user";
		else if (stepType === "PLANNER_RESPONSE" || stepType === "ASSISTANT_RESPONSE" || stepType === "ASSISTANT" || rawRole === "assistant" || rawRole === "model") role = "assistant";
		else continue;
		const rawText = extractTextFromContentField(obj["content"]) || extractTextFromContentField(obj["text"]) || extractTextFromContentField(obj["message"]);
		if (!rawText) continue;
		const scrubbed = clipText(scrubChatSecrets(rawText), MAX_MESSAGE_CHARS);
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
/**
* Effect-native reader for a single Antigravity chat directory (`<baseDir>/<chatId>/`).
*/
var readAntigravityChatEffect = (baseDir, chatId, opts) => gen(function* () {
	const fileSys = yield* FileSystem;
	if (!isValidAntigravityChatId(chatId)) return null;
	const brainDirReal = yield* resolveContainedPathEffect(baseDir, chatId);
	if (!brainDirReal) return null;
	const dirStatOpt = yield* fileSys.stat(brainDirReal).pipe(option$1);
	if (isNone(dirStatOpt) || dirStatOpt.value.type !== "Directory") return null;
	let updatedAtMs = Math.floor(infoMtimeMs(dirStatOpt.value));
	let messages = [];
	const transcriptReal = yield* resolveContainedPathEffect(brainDirReal, ".system_generated", "logs", "transcript.jsonl");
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
	if (trimmed.startsWith("{")) try {
		const parsed = JSON.parse(trimmed);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rec = parsed;
			const reply = typeof rec["reply"] === "string" ? rec["reply"].trim() : "";
			const ask = typeof rec["ask"] === "string" ? rec["ask"].trim() : "";
			if (reply && ask && ask !== reply) return `${reply}\n\n${ask}`;
			if (reply) return reply;
			if (ask) return ask;
			if ("commands" in rec || "edits" in rec || "rationale" in rec || "view" in rec) return "";
		}
	} catch (err) {
		recordNonFatalError("desktop-chat-history", err);
	}
	return trimmed;
};
/**
* Parses an OpenAgents `.ajr` file supporting BOTH the production binary-framed
* `AJR1` journal format (`~/.openagents/coder/sessions/worker-*.ajr`) AND
* JSON-lines `.ajr` files.
*/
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
		const seenUserTexts = /* @__PURE__ */ new Set();
		for (const g of grouped) {
			const payload = g.chunks.join("");
			if (g.kind === 0) try {
				const hdr = JSON.parse(payload);
				if (typeof hdr["session"] === "string" && hdr["session"].trim()) sessionName = collapseLine(scrubChatSecrets(hdr["session"]), 100);
				if (typeof hdr["cwd"] === "string" && hdr["cwd"].trim()) cwd = collapseLine(scrubChatSecrets(hdr["cwd"]), 200);
			} catch (err) {
				recordNonFatalError("desktop-chat-history", err);
			}
			else if (g.kind === 1) {
				if (payload.length > 524288) continue;
				try {
					const userPrompts = extractAjrPromptMessagesFromRequest(JSON.parse(payload));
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
				} catch (err) {
					recordNonFatalError("desktop-chat-history", err);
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
		let obj;
		try {
			const parsed = JSON.parse(trimmed);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
			obj = parsed;
		} catch {
			continue;
		}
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
		let obj;
		try {
			obj = JSON.parse(trimmed);
		} catch {
			continue;
		}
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
/**
* Executes a read-only local chat history request (`list`, `search`, or `read`)
* across Antigravity and OpenAgents Desktop local transcript stores.
*/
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
var handleDesktopChatsRequest$1 = (req, opts) => runSync$1(handleDesktopChatsRequestEffect(req, opts).pipe(provide(SyncCompatPersistenceLayer)));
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
	const seen = /* @__PURE__ */ new Set();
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
	const seenAccountIds = /* @__PURE__ */ new Set();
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
var MAX_CONVEX_CAPTURE_BYTES = 8388608;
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
var activeDesktopBridgePorts = /* @__PURE__ */ new Set();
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
var buildSanitizedDesktopChildEnv = (parentEnv = process.env, overrides = void 0, opts = void 0) => {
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
	out = out.replace(/(?<![A-Za-z0-9_])(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|xox[baprs]-|nsec1|oa_(?:sess|lbp|ptk|gtw)_)[A-Za-z0-9._~+/=-]{6,}/gi, "[REDACTED]");
	out = out.replace(/(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[REDACTED]");
	out = out.replace(/(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret|private_key|privatekey|password|cookie))\s*=\s*(?:\\+"|["'])?)[^\s&"';\r\n\\]+/gi, "$1[REDACTED]");
	out = out.replace(/(\\"(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token)\\"\s*:\s*\\")((?:\\\\.|[^"\\])*)(\\")/gi, "$1[REDACTED]$3");
	out = out.replace(/("(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi, "$1[REDACTED]$3");
	return out;
};
var parseArgs = (argv, env = process.env) => {
	const opts = {
		origin: (env["OA_DESKTOP_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, ""),
		token: (env["OA_DESKTOP_TOKEN"] || "").trim(),
		cookie: (env["OA_DESKTOP_COOKIE"] || "").trim(),
		convexUrl: (env["OA_CONVEX_URL"] || env["CONVEX_URL"] || "").trim().replace(/\/+$/, ""),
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
		else if (a === "--convex-url" && i + 1 < argv.length) opts.convexUrl = (argv[++i] ?? "").trim().replace(/\/+$/, "");
		else if ((a === "--workspace" || a === "-w") && i + 1 < argv.length) {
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
			console.log("Usage: node scripts/desktop-host-bridge.mjs --origin URL --token TOKEN --workspace DIR [--workspace DIR2] [--label NAME] [--state-file PATH] [--http-only] [--allow-chat-history]");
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
	} catch {}
	const bridgeDir = nodePath.join(home, ".openagents", "desktop-bridge");
	const idPath = nodePath.join(bridgeDir, "host-id");
	try {
		const existing = fs.readFileSync(idPath, "utf8").trim();
		if (/^[a-zA-Z0-9._-]{6,128}$/.test(existing)) return existing;
	} catch {}
	fs.mkdirSync(bridgeDir, {
		recursive: true,
		mode: 448
	});
	const fresh = randomBytes(32).toString("hex");
	fs.writeFileSync(idPath, `${fresh}\n`, { mode: 384 });
	return fresh;
};
var resolveRealWorkspaces = (inputs) => {
	const seen = /* @__PURE__ */ new Set();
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
	} catch {}
	return null;
};
var discoverLocalRepos = (realRoots, maxRepos = 12) => {
	const found = [];
	const seen = /* @__PURE__ */ new Set();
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
		} catch {}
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
				env: buildSanitizedDesktopChildEnv(process.env)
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
		} catch {}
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
var commandExistsOnPath = (cmd) => {
	const pathEnv = process.env["PATH"] || "";
	for (const dir of pathEnv.split(nodePath.delimiter)) {
		if (!dir) continue;
		try {
			fs.accessSync(nodePath.join(dir, cmd), fs.constants.X_OK);
			return true;
		} catch {}
	}
	return false;
};
var probeInstalledTools = (hasCuda) => {
	const tools = ["node"];
	if (commandExistsOnPath("git")) tools.push("git");
	if (hasCuda) tools.push("cuda");
	if (process.platform === "darwin") {
		if (fs.existsSync("/Applications/Xcode.app") || commandExistsOnPath("xcodebuild")) tools.push("xcode");
		if (commandExistsOnPath("swift")) tools.push("swift");
	}
	const home = os.homedir();
	if (fs.existsSync(nodePath.join(home, ".openagents", "bin", "oa-worker")) || fs.existsSync("/Applications/OpenAgents.app/Contents/Resources/oa-worker")) tools.push("oa-worker");
	if (commandExistsOnPath("coax") || fs.existsSync(nodePath.join(home, "work", "openagents", "coax", "bin", "coax")) || fs.existsSync(nodePath.join(home, "openagents", "coax", "bin", "coax"))) tools.push("coax");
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
			env: buildSanitizedDesktopChildEnv(process.env)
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
	const seen = /* @__PURE__ */ new Set();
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
	const env = opts.env ?? process.env;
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
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		timer.unref?.();
		const started = Date.now();
		try {
			const res = await fetchImpl(`${ep.baseUrl}${ep.probePath}`, {
				method: "GET",
				headers: { accept: "application/json" },
				signal: controller.signal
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
			const json = await res.json().catch(() => null);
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
		} finally {
			clearTimeout(timer);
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
var DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS = /* @__PURE__ */ new Set([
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
var DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS = /* @__PURE__ */ new Set([
	"localhost",
	"127.0.0.1",
	"0.0.0.0",
	"::1",
	"[::1]",
	"*",
	"[::]"
]);
var DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS = /* @__PURE__ */ new Set([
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
	const byPort = /* @__PURE__ */ new Map();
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
	const byPort = /* @__PURE__ */ new Map();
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
		const convexUrl = ((typeof resBody.convexUrl === "string" ? resBody.convexUrl.trim() : "") || (typeof opts.convexUrl === "string" ? opts.convexUrl.trim() : "")).replace(/\/+$/, "");
		if (!token) return {
			ok: false,
			reason: "missing_token",
			status: res.status
		};
		if (!convexUrl) return {
			ok: false,
			reason: "convex_unconfigured",
			status: res.status
		};
		return {
			ok: true,
			token,
			expiresAtMs: typeof resBody.expiresAtMs === "number" && Number.isFinite(resBody.expiresAtMs) ? resBody.expiresAtMs : Date.now() + 54e4,
			convexUrl,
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
			env: buildSanitizedDesktopChildEnv(process.env, {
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
		} catch {}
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
		} catch {}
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
	} catch {}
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
	} catch {}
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
	} catch {}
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
		} catch {}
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
		} catch {}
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
		runFork(logDebug(`[desktop-bridge] wsDiscoverGitRepos scan failed (${realRoot}): ${err instanceof Error ? err.message : String(err)}`));
	}
	return repos.sort((a, b) => a.localeCompare(b));
};
var WS_SKIP_DIRS = /* @__PURE__ */ new Set([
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
	const out = /* @__PURE__ */ new Map();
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
		try {
			child.kill("SIGTERM");
		} catch (err) {
			runFork(logDebug(`[desktop-bridge] wsRunGit interrupt kill ignored: ${err instanceof Error ? err.message : String(err)}`));
		}
	});
});
var wsRunGit = (cwd, args, opts = {}) => runPromise(wsRunGitEffect(cwd, args, opts));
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
	}).pipe(ensuring(interrupt(timeoutFiber)));
});
var wsRunGitStreaming = (cwd, args, opts = {}) => runPromise(wsRunGitStreamingEffect(cwd, args, opts));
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
	const seen = /* @__PURE__ */ new Set();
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
	const byRef = /* @__PURE__ */ new Map();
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
	const seen = /* @__PURE__ */ new Set();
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
	}).pipe(ensuring(interrupt(timeoutFiber).pipe(andThen(suspend(() => killFiber !== null ? interrupt(killFiber) : void_)))));
});
var wsRunGitBounded = (cwd, args, maxCaptureBytes) => runPromise(wsRunGitBoundedEffect(cwd, args, maxCaptureBytes));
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
var SUPPORTED_WORKSPACE_ACTIONS = /* @__PURE__ */ new Set([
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
		const prunedSet = /* @__PURE__ */ new Set();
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
					const statusByPath = nameStatusRes.ok ? wsParseGitNameStatusZ(nameStatusRes.stdout, nameStatusRes.overflowed) : /* @__PURE__ */ new Map();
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
					const indexByPath = /* @__PURE__ */ new Map();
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
var isInsideDesktopRealDir = (realRoot, realTarget, allowEqual = false) => {
	const rel = nodePath.relative(realRoot, realTarget);
	if (rel === "") return allowEqual;
	return rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel);
};
var resolveDesktopHandoffRepoDir = (req, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0 } = {}) => {
	const worktreeRoot = resolveManagedWorktreeRoot(worktreeOpts);
	const threadId = typeof req.threadId === "string" ? req.threadId.trim() : "";
	const explicitCwd = typeof req.cwd === "string" ? req.cwd.trim() : "";
	const rawRepo = typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : void 0;
	const allowedRoots = [...realRoots, ...Array.from(admittedWorktreeRoots)];
	if (isValidWorktreeThreadId(threadId)) {
		const threadDir = nodePath.join(worktreeRoot, threadId);
		if (fs.existsSync(threadDir)) {
			if (rawRepo) {
				const parsedRepo = parseWorktreeRepoSlug(rawRepo);
				if (parsedRepo.ok) {
					const check = checkManagedWorktreeContainment(nodePath.join(threadDir, parsedRepo.repoDir), worktreeRoot, { requireExisting: true });
					if (check.ok && fs.existsSync(nodePath.join(check.canonicalTarget, ".git"))) return {
						ok: true,
						repoPath: check.canonicalTarget,
						repoDir: parsedRepo.repoDir
					};
				}
			} else try {
				for (const entry of fs.readdirSync(threadDir, { withFileTypes: true })) {
					if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
					const check = checkManagedWorktreeContainment(nodePath.join(threadDir, entry.name), worktreeRoot, { requireExisting: true });
					if (check.ok && fs.existsSync(nodePath.join(check.canonicalTarget, ".git"))) return {
						ok: true,
						repoPath: check.canonicalTarget,
						repoDir: entry.name
					};
				}
			} catch {}
		}
	}
	if (explicitCwd.length > 0 && fs.existsSync(explicitCwd)) try {
		const realCwd = fs.realpathSync(explicitCwd);
		const inAdmitted = allowedRoots.some((r) => isInsideDesktopRealDir(r, realCwd, true));
		const inWorktree = checkManagedWorktreeContainment(realCwd, worktreeRoot, { requireExisting: true }).ok;
		if ((inAdmitted || inWorktree) && fs.existsSync(nodePath.join(realCwd, ".git"))) return {
			ok: true,
			repoPath: realCwd,
			repoDir: nodePath.basename(realCwd) || "."
		};
	} catch {}
	if (rawRepo) {
		const parsedRepo = parseWorktreeRepoSlug(rawRepo);
		if (parsedRepo.ok) {
			const baseRepo = findBaseRepoForWorktree(parsedRepo.slug, parsedRepo.repoDir, realRoots);
			if (baseRepo && fs.existsSync(nodePath.join(baseRepo, ".git"))) return {
				ok: true,
				repoPath: baseRepo,
				repoDir: parsedRepo.repoDir
			};
		}
	}
	for (const root of realRoots) if (fs.existsSync(nodePath.join(root, ".git"))) return {
		ok: true,
		repoPath: root,
		repoDir: nodePath.basename(root) || "."
	};
	return {
		ok: false,
		status: 404,
		code: "not_found",
		error: "No admitted git repository or thread worktree found for handoff."
	};
};
var handleDesktopHandoffRequest = async (req, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0 } = {}) => {
	if (!isObj(req)) return {
		ok: false,
		status: 400,
		code: "invalid_request",
		error: "Desktop handoff request must be a JSON object."
	};
	if (req.action === "snapshot") {
		const located = resolveDesktopHandoffRepoDir(req, {
			realRoots,
			admittedWorktreeRoots,
			worktreeOpts
		});
		if (!located.ok) return located;
		const repoPath = located.repoPath;
		const [branchRes, headRes, remoteRes, diffRes, untrackedRes, namesRes] = await Promise.all([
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
		]);
		const rawBranch = branchRes.ok ? branchRes.stdout.trim() : "";
		const effectiveBranch = rawBranch && rawBranch !== "HEAD" && isValidWorktreeBranchName(rawBranch) ? rawBranch : typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim()) ? req.branchName.trim() : "main";
		const headSha = headRes.ok ? headRes.stdout.trim() : "";
		const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : "";
		const repoSlug = parseGitHubSlugFromGitConfig(nodePath.join(repoPath, ".git", "config")) || void 0;
		let pushed = false;
		let pushError = void 0;
		if (req.pushBranch !== false && remoteUrl.length > 0 && headSha.length > 0 && isValidWorktreeBranchName(effectiveBranch)) {
			const pushRes = await execGit([
				"-C",
				repoPath,
				"push",
				"-u",
				"origin",
				`HEAD:refs/heads/${effectiveBranch}`
			], WORKTREE_FETCH_TIMEOUT_MS);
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
		const dirtyFilesSet = /* @__PURE__ */ new Set();
		if (namesRes.ok) for (const line of namesRes.stdout.split("\n")) {
			const clean = line.trim();
			if (clean.length > 0) dirtyFilesSet.add(clean);
		}
		const untrackedFiles = [];
		if (untrackedRes.ok && untrackedRes.stdout.trim().length > 0) {
			const relPaths = untrackedRes.stdout.split("\n").map((s) => s.trim()).filter((s) => s.length > 0).slice(0, DESKTOP_HANDOFF_MAX_UNTRACKED_FILES);
			for (const relPath of relPaths) {
				if (!isSafeDesktopHandoffRelPath(relPath)) continue;
				dirtyFilesSet.add(relPath);
				const absPath = nodePath.join(repoPath, relPath);
				try {
					const st = fs.lstatSync(absPath);
					if (!st.isFile() || st.isSymbolicLink()) continue;
					if (st.size > DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES) {
						truncated = true;
						continue;
					}
					const raw = fs.readFileSync(absPath);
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
				} catch {}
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
			const ensured = await handleDesktopWorktreeRequest({
				action: "ensure",
				threadId,
				repo: rawRepo,
				branch: requestedBranch,
				...typeof req.baseRef === "string" && req.baseRef.trim().length > 0 ? { baseRef: req.baseRef.trim() } : {}
			}, {
				realRoots,
				worktreeOpts,
				onAdmitWorktree
			});
			if (ensured.ok && ensured.worktreePath) {
				targetRepoPath = ensured.worktreePath;
				targetRepoDir = ensured.repoDir || targetRepoDir;
			}
		}
		if (!targetRepoPath) {
			const located = resolveDesktopHandoffRepoDir(req, {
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
			const remoteRes = await execGit([
				"-C",
				targetRepoPath,
				"remote",
				"get-url",
				"origin"
			]);
			if (remoteRes.ok && remoteRes.stdout.trim().length > 0) fetched = (await execGit([
				"-C",
				targetRepoPath,
				"fetch",
				"origin",
				desiredBranch
			], WORKTREE_FETCH_TIMEOUT_MS)).ok;
			let checkoutRes;
			if (fetched) checkoutRes = await execGit([
				"-C",
				targetRepoPath,
				"checkout",
				"-B",
				desiredBranch,
				"FETCH_HEAD"
			]);
			else if (repoHeadSha.length > 0 && /^[0-9a-f]{7,40}$/i.test(repoHeadSha)) checkoutRes = (await execGit([
				"-C",
				targetRepoPath,
				"cat-file",
				"-e",
				`${repoHeadSha}^{commit}`
			])).ok ? await execGit([
				"-C",
				targetRepoPath,
				"checkout",
				"-B",
				desiredBranch,
				repoHeadSha
			]) : await execGit([
				"-C",
				targetRepoPath,
				"checkout",
				"-B",
				desiredBranch
			]);
			else checkoutRes = await execGit([
				"-C",
				targetRepoPath,
				"checkout",
				"-B",
				desiredBranch
			]);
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
				const patchFile = nodePath.join(os.tmpdir(), `oa-desktop-handoff-${randomBytes(8).toString("hex")}.patch`);
				try {
					fs.writeFileSync(patchFile, patchText, "utf8");
					let applyRes = await execGit([
						"-C",
						targetRepoPath,
						"apply",
						"--whitespace=nowarn",
						"--3way",
						patchFile
					]);
					if (!applyRes.ok) applyRes = await execGit([
						"-C",
						targetRepoPath,
						"apply",
						"--whitespace=nowarn",
						patchFile
					]);
					if (applyRes.ok) patchApplied = true;
					else patchError = (applyRes.stderr || applyRes.stdout).trim() || "git apply failed";
				} catch (err) {
					patchError = err instanceof Error ? err.message : String(err);
				} finally {
					try {
						fs.rmSync(patchFile, { force: true });
					} catch {}
				}
			}
			let untrackedWritten = 0;
			const realRepoPath = fs.realpathSync(targetRepoPath);
			const untracked = Array.isArray(repo.untrackedFiles) ? repo.untrackedFiles : [];
			for (const uf of untracked) {
				if (!isObj(uf) || !isSafeDesktopHandoffRelPath(uf.path) || typeof uf.content !== "string") continue;
				const targetPath = nodePath.resolve(realRepoPath, uf.path);
				if (!isInsideDesktopRealDir(realRepoPath, targetPath, false)) continue;
				try {
					const parentDir = nodePath.dirname(targetPath);
					fs.mkdirSync(parentDir, { recursive: true });
					if (!isInsideDesktopRealDir(realRepoPath, fs.realpathSync(parentDir), true)) continue;
					let existing = null;
					try {
						existing = fs.lstatSync(targetPath);
					} catch {
						existing = null;
					}
					if (existing && existing.isSymbolicLink()) continue;
					fs.writeFileSync(targetPath, uf.content, "utf8");
					untrackedWritten += 1;
				} catch {}
			}
			if (patchError !== null) {
				failedRepos.push({
					repoDir: repoDirName,
					error: patchError
				});
				continue;
			}
			const [finalBranchRes, finalHeadRes] = await Promise.all([execGit([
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
			])]);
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
};
var executeDesktopHandoffCommand = async (command, { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = void 0, onAdmitWorktree = void 0 } = {}) => {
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
		} catch {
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
	} catch {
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
	let response;
	try {
		response = await handleDesktopHandoffRequest(parsed, {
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
	for (let i = zipBuf.length - minEocd; i >= zipBuf.length - maxSearch; i--) if (zipBuf.readUInt32LE(i) === 101010256) {
		eocdOffset = i;
		break;
	}
	if (eocdOffset < 0) throw Object.assign(/* @__PURE__ */ new Error("Invalid ZIP archive: missing EOCD signature."), { code: "extraction_failed" });
	const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
	const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
	const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
	if (totalEntries > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES || cdOffset + cdSize > zipBuf.length) throw Object.assign(/* @__PURE__ */ new Error("Invalid or oversized ZIP central directory."), { code: "unsafe_archive_path" });
	let offset = cdOffset;
	for (let i = 0; i < totalEntries; i++) {
		if (offset + 46 > zipBuf.length || zipBuf.readUInt32LE(offset) !== 33639248) throw Object.assign(/* @__PURE__ */ new Error("Invalid ZIP central directory entry."), { code: "extraction_failed" });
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
		if ((unixMode & 61440) === 40960 || !isSafeDesktopArchiveEntry(fileName)) throw Object.assign(/* @__PURE__ */ new Error(`Unsafe ZIP archive entry blocked: ${fileName}`), { code: "unsafe_archive_path" });
		const cleanName = fileName.replaceAll("\\", "/");
		if (cleanName.endsWith("/")) {
			const dirPath = resolveSafeDesktopExtractPath(destDir, cleanName.slice(0, -1));
			if (!dirPath) throw Object.assign(/* @__PURE__ */ new Error(`ZIP directory escapes target: ${fileName}`), { code: "unsafe_archive_path" });
			await fsp.mkdir(dirPath, { recursive: true });
			continue;
		}
		const targetPath = resolveSafeDesktopExtractPath(destDir, cleanName);
		if (!targetPath) throw Object.assign(/* @__PURE__ */ new Error(`ZIP file escapes target: ${fileName}`), { code: "unsafe_archive_path" });
		if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 67324752) throw Object.assign(/* @__PURE__ */ new Error("Invalid ZIP local header."), { code: "extraction_failed" });
		const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
		const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
		const dataStart = localOffset + 30 + localNameLen + localExtraLen;
		const slice = zipBuf.subarray(dataStart, dataStart + compSize);
		let outBytes;
		if (method === 0) outBytes = slice;
		else if (method === 8) outBytes = inflateRawSync(slice);
		else throw Object.assign(/* @__PURE__ */ new Error(`Unsupported ZIP method ${method}.`), { code: "extraction_failed" });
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
		if (!pkg) throw Object.assign(/* @__PURE__ */ new Error("Missing npx package name."), { code: "invalid_request" });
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
		if (!pkg) throw Object.assign(/* @__PURE__ */ new Error("Missing uvx package name."), { code: "invalid_request" });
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
		if (!cmd || cmd.includes("\0") || /[\r\n]/.test(cmd)) throw Object.assign(/* @__PURE__ */ new Error("Invalid local ACP command."), { code: "invalid_request" });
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
	if (!agentId || !/^[a-z0-9._-]+$/.test(agentId) || !archiveUrl || !relativeCmd) throw Object.assign(/* @__PURE__ */ new Error("Binary ACP distribution requires valid agentId, archiveUrl, and cmd."), { code: "invalid_request" });
	const resolvedRoot = nodePath.resolve(installRoot);
	const finalDir = nodePath.join(resolvedRoot, agentId, version, platform);
	const cachedExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd);
	if (!cachedExec) throw Object.assign(/* @__PURE__ */ new Error(`Unsafe binary cmd path: ${relativeCmd}`), { code: "unsafe_archive_path" });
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
		if (!res.ok) throw Object.assign(/* @__PURE__ */ new Error(`Failed to download ACP binary archive (HTTP ${res.status}).`), { code: "download_failed" });
		const arrBuf = await res.arrayBuffer();
		if (arrBuf.byteLength === 0 || arrBuf.byteLength > DESKTOP_ACP_MAX_ARCHIVE_BYTES) throw Object.assign(/* @__PURE__ */ new Error("Downloaded ACP archive size is out of allowed bounds."), { code: "download_failed" });
		const archiveBytes = Buffer.from(arrBuf);
		let verifiedSha256 = createHash("sha256").update(archiveBytes).digest("hex");
		if (expectedSha256) {
			const check = verifyDesktopArchiveSha256(archiveBytes, expectedSha256);
			if (!check.ok) throw Object.assign(/* @__PURE__ */ new Error(`SHA-256 checksum mismatch for "${agentId}": expected ${check.expectedSha256}, got ${check.actualSha256}.`), {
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
			if (entries.length > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES) throw Object.assign(/* @__PURE__ */ new Error("Tar archive exceeds max entry count."), { code: "unsafe_archive_path" });
			for (const entry of entries) if (!isSafeDesktopArchiveEntry(entry)) throw Object.assign(/* @__PURE__ */ new Error(`Unsafe tar entry blocked: ${entry}`), { code: "unsafe_archive_path" });
			await execFileAsync("tar", [
				extractFlag,
				tmpArchive,
				"-C",
				extractDir
			], { maxBuffer: 16777216 });
		} else {
			const rawTarget = resolveSafeDesktopExtractPath(extractDir, relativeCmd);
			if (!rawTarget) throw Object.assign(/* @__PURE__ */ new Error(`Unsafe raw binary path: ${relativeCmd}`), { code: "unsafe_archive_path" });
			await fsp.mkdir(nodePath.dirname(rawTarget), { recursive: true });
			await fsp.writeFile(rawTarget, archiveBytes);
		}
		const stagedExec = resolveSafeDesktopExtractPath(extractDir, relativeCmd);
		if (!stagedExec || !await isFileAsync(stagedExec)) throw Object.assign(/* @__PURE__ */ new Error(`Extracted ACP archive did not contain expected binary "${relativeCmd}".`), { code: "extraction_failed" });
		const realExtract = await fsp.realpath(extractDir);
		if (!(await fsp.realpath(stagedExec)).startsWith(`${realExtract}${nodePath.sep}`)) throw Object.assign(/* @__PURE__ */ new Error("Extracted binary escapes extraction directory."), { code: "unsafe_archive_path" });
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
var activeDesktopProviderTurns = /* @__PURE__ */ new Map();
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
var DESKTOP_STRIPPED_QUERY_KEYS = /* @__PURE__ */ new Set([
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
// src/standalone/desktop-host-bridge/provider-normalizers.ts
var createDesktopTerminalSettler = () => {
	const openTools = /* @__PURE__ */ new Map();
	const pendingApprovals = /* @__PURE__ */ new Map();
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
			if (ending === "stopped" || ending === "cancelled") return [{
				kind: "cancelled",
				text,
				stopReason: ending,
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
					createdAtMs: nowMs
				}];
			}
			if (ending === "failed" || ending === "bad_replies" || ending === "no_capacity") return [{
				kind: "failed",
				text,
				failed: true,
				stopReason: ending,
				createdAtMs: nowMs
			}];
			return [{
				kind: "completed",
				text,
				stopReason: ending,
				createdAtMs: nowMs
			}];
		}
		default: return [];
	}
};
var createDesktopClaudeNormalizer = ({ provider = "anthropic", providerAccountId = "" } = {}) => {
	let nextTicket = 1;
	const requestIdByTicket = /* @__PURE__ */ new Map();
	const toolNameById = /* @__PURE__ */ new Map();
	const emittedTextIds = /* @__PURE__ */ new Set();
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
var DESKTOP_CODEX_APPROVAL_METHODS = /* @__PURE__ */ new Set([
	"item/commandExecution/requestApproval",
	"item/fileChange/requestApproval",
	"item/fileRead/requestApproval",
	"item/mcpToolCall/requestApproval",
	"item/tool/requestUserInput",
	"applyPatchApproval"
]);
var createDesktopCodexNormalizer = ({ provider = "openai", providerAccountId = "" } = {}) => {
	let nextTicket = 1;
	const approvalByTicket = /* @__PURE__ */ new Map();
	const itemToolById = /* @__PURE__ */ new Map();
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
	const permissionByTicket = /* @__PURE__ */ new Map();
	const toolMetaById = /* @__PURE__ */ new Map();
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
var DESKTOP_STRIPPED_UPSTREAM_HEADERS = /* @__PURE__ */ new Set([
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
	const blockIndexToToolIndex = /* @__PURE__ */ new Map();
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
	const toolNameByCallId = /* @__PURE__ */ new Map();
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
var DesktopLoopbackError = class extends TaggedError("DesktopLoopbackError") {};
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
		try {
			server.close();
		} catch (err) {
			runFork(logDebug(`[desktop-bridge] loopback server close on listen interrupt ignored: ${err instanceof Error ? err.message : String(err)}`));
		}
	});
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
	const credCache = /* @__PURE__ */ new Map();
	let inflightTokenBrokerJobs = 0;
	let bindEpoch = 0;
	const readJsonBody = (req, limitBytes) => runPromise(readJsonBodyEffect(req, limitBytes));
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
			throw Object.assign(/* @__PURE__ */ new Error("Request body must be valid JSON."), { status: 400 });
		}
		const rec = asDesktopRec(parsed);
		if (!rec) throw Object.assign(/* @__PURE__ */ new Error("Request body must be a JSON object."), { status: 400 });
		return rec;
	};
	const parseDesktopUpstreamJsonObjectOr502 = (rawText) => {
		let parsed;
		try {
			parsed = JSON.parse(rawText);
		} catch {
			throw Object.assign(/* @__PURE__ */ new Error("Upstream provider returned malformed JSON."), { status: 502 });
		}
		const rec = asDesktopRec(parsed);
		if (!rec) throw Object.assign(/* @__PURE__ */ new Error("Upstream provider returned non-object JSON."), { status: 502 });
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
		const gwRestMatch = /^\/local\/gateway\/(skills|search|describe|call|execute|resource)$/.exec(url.pathname);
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
				if (leased.provider && leased.provider !== "openagents" && leased.provider !== provider) throw Object.assign(/* @__PURE__ */ new Error(`Account is bound to provider "${leased.provider}" and cannot proxy "${provider}".`), { status: 403 });
				const cred = leased.credential || {};
				if (cred.kind === "bedrock" && !cred.bedrockApiKey) throw Object.assign(/* @__PURE__ */ new Error("Amazon Bedrock IAM SigV4 signing is not supported by the loopback proxy; provide a Bedrock API key."), { status: 501 });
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
				if (!normalizedPath) throw Object.assign(/* @__PURE__ */ new Error(`Unsupported proxy path "${subpath}" for provider "${provider}".`), { status: 404 });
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
					await attempt.upRes.body?.cancel().catch(() => void 0);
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
							runFork(logDebug(`[desktop-bridge] onUsageLimit callback failed: ${err instanceof Error ? err.message : String(err)}`));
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
	await runPromise(listenLoopbackServerEffect(server));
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
			await runPromise(closeLoopbackServerEffect(server));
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
		runFork(logDebug(`[desktop-bridge] safeDesktopUnlink(${targetPath}) ignored: ${err instanceof Error ? err.message : String(err)}`));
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
	}).pipe(timeoutOption(millis(2e3)), asVoid, ensuring(interrupt(escalationFiber)));
});
var killDesktopChildGracefully = (child) => {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	runFork(killDesktopChildGracefullyEffect(child));
};
var createDesktopJsonRpcLineTransport = (child, onIncoming, timeoutMs = 3e4) => {
	let nextId = 1;
	const pending = /* @__PURE__ */ new Map();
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
						doneUnsafe(entry, succeed$3(parsed));
						return;
					}
				}
				onIncoming(parsed);
			}
		} catch (err) {
			runFork(logDebug(`[desktop-bridge] ignored non-json JSON-RPC stdout line: ${err instanceof Error ? err.message : String(err)}`));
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
			doneUnsafe(entry, fail$5(new DesktopLoopbackError({ message: reason })));
		}
	};
	const sendRequestEffect = (method, params) => gen(function* () {
		if (child.killed || child.exitCode !== null || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return yield* fail$4(new DesktopLoopbackError({ message: `Cannot send JSON-RPC "${method}": process stdin is closed` }));
		const id = nextId++;
		const deferred = yield* make$15();
		pending.set(id, deferred);
		writeJson({
			jsonrpc: "2.0",
			id,
			method,
			...params !== void 0 ? { params } : {}
		});
		const timed = yield* _await(deferred).pipe(timeoutOption(millis(Math.max(1, timeoutMs))), ensuring(sync(() => {
			pending.delete(id);
		})));
		if (isNone(timed)) return yield* fail$4(new DesktopLoopbackError({ message: `JSON-RPC "${method}" timed out after ${timeoutMs}ms` }));
		return timed.value;
	});
	return {
		sendRequest: (method, params) => runPromise(sendRequestEffect(method, params)),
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
			} catch {}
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
					} catch {}
					postSettleTimer = setTimeout(() => killDesktopChildGracefully(child), 500);
					if (typeof postSettleTimer.unref === "function") postSettleTimer.unref();
				} else if (harness === "claude-code") try {
					if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
				} catch {}
				else {
					try {
						if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
					} catch {}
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
					} catch {}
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
						} catch {}
						emitRaw(settler.settleOnAbort("stopped", ""));
						try {
							if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
						} catch {}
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
	} catch {}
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
// src/standalone/desktop-host-bridge/relay-convex.ts
var DesktopBridgeError = class extends TaggedError("DesktopBridgeError") {};
var formatBridgeError = (err) => err instanceof Error ? err.message : String(err);
var toBridgeError = (err) => err instanceof DesktopBridgeError ? err : new DesktopBridgeError({
	message: formatBridgeError(err),
	cause: err
});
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
	}).pipe(ensuring(interrupt(timeoutFiber)));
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
var runBoundedCommand = (command, cwd, timeoutMs, maxCaptureBytes = MAX_OUTPUT_BYTES) => runPromise(runBoundedCommandEffect(command, cwd, timeoutMs, maxCaptureBytes));
var uploadDesktopBlobToConvexEffect = ({ convexUrl, generateUploadUrl, payload, contentType = "text/plain; charset=utf-8", fetchImpl = fetch }) => gen(function* () {
	const rawUploadUrl = yield* tryPromise({
		try: () => generateUploadUrl(),
		catch: toBridgeError
	});
	if (typeof rawUploadUrl !== "string" || rawUploadUrl.trim().length === 0) return yield* fail$4(new DesktopBridgeError({ message: "events:generateUploadUrl returned empty URL" }));
	const uploadUrl = rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://") ? rawUploadUrl : `${convexUrl.replace(/\/+$/, "")}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`;
	const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
	const res = yield* tryPromise({
		try: () => fetchImpl(uploadUrl, {
			method: "POST",
			headers: { "content-type": contentType },
			body: new Uint8Array(bytes)
		}),
		catch: toBridgeError
	});
	if (!res.ok) return yield* fail$4(new DesktopBridgeError({ message: `Convex storage upload failed (HTTP ${res.status})` }));
	const body = yield* tryPromise({
		try: () => res.json(),
		catch: toBridgeError
	});
	const storageId = asObj(body)["storageId"];
	if (!isObj(body) || typeof storageId !== "string" || storageId.length === 0) return yield* fail$4(new DesktopBridgeError({ message: "Convex storage upload response missing storageId" }));
	return {
		storageId,
		byteLength: bytes.byteLength
	};
});
var uploadDesktopBlobToConvex = (options) => runPromise(uploadDesktopBlobToConvexEffect(options));
var prepareCompleteExecPayloadEffect = ({ execId, result, convexUrl, generateUploadUrl, fetchImpl = fetch }) => gen(function* () {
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
		const uploaded = yield* uploadDesktopBlobToConvexEffect({
			convexUrl,
			generateUploadUrl,
			payload: uploadAsJson ? JSON.stringify({
				stdout: rawStdout,
				stderr: rawStderr
			}) : rawStdout,
			contentType: uploadAsJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
			fetchImpl
		}).pipe(matchEffect({
			onFailure: (err) => logDebug(`[desktop-bridge] Convex storage offload failed; truncating inline output: ${err.message}`).pipe(as(null)),
			onSuccess: (res) => succeed$1(res)
		}));
		if (uploaded) {
			stdoutStorageId = uploaded.storageId;
			if (stdoutBytes > 262144) {
				const notice = `\n[desktop-host-bridge: ${stdoutBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`;
				inlineStdout = `${sliceUtf8Bytes(rawStdout, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`;
			}
			if (stderrBytes > 262144) {
				const notice = `\n[desktop-host-bridge: ${stderrBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`;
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
var prepareCompleteExecPayload = (options) => runPromise(prepareCompleteExecPayloadEffect(options));
var loadConvexModulesEffect = () => tryPromise({
	try: async () => {
		const [browserMod, serverMod] = await Promise.all([import("convex/browser"), import("convex/server")]);
		if (typeof browserMod.ConvexClient === "function" && typeof serverMod.makeFunctionReference === "function") return {
			ConvexClient: browserMod.ConvexClient,
			makeFunctionReference: serverMod.makeFunctionReference
		};
		return null;
	},
	catch: (err) => formatBridgeError(err)
}).pipe(catch_((reason) => logDebug(`[desktop-bridge] convex/browser modules unavailable: ${reason}`).pipe(as(null))));
var writeStateFileIfConfigured = (opts, payload) => {
	if (!opts.stateFile) return;
	fs.writeFileSync(opts.stateFile, JSON.stringify(payload, null, 2), { mode: 384 });
};
var runConvexRelayEffect = ({ opts, syncAuth, hostId, realRoots, generation, fetchImpl = fetch, createClientImpl = null, makeFunctionRefImpl = null, runCommandImpl = runBoundedCommand, chatHistoryOpts = void 0, worktreeOpts = void 0, authTimeoutMs = 12e3 }) => scoped(gen(function* () {
	const ctx = yield* context();
	const runFork = runForkWith(ctx);
	const runPromise = runPromiseWith(ctx);
	let ConvexClientCtor = null;
	let makeFnRef = makeFunctionRefImpl;
	if (!createClientImpl || !makeFnRef) {
		const loaded = yield* loadConvexModulesEffect();
		if (!loaded) return {
			started: false,
			reason: "convex_browser_unavailable"
		};
		ConvexClientCtor = loaded.ConvexClient;
		if (!makeFnRef) makeFnRef = loaded.makeFunctionReference;
	}
	if (!makeFnRef) return {
		started: false,
		reason: "convex_browser_unavailable"
	};
	let cachedToken = syncAuth.token;
	let cachedExpiresAtMs = syncAuth.expiresAtMs;
	let stopping = false;
	const wsCtor = typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : void 0;
	const clientOpts = {
		skipConvexDeploymentUrlCheck: true,
		unsavedChangesWarning: false,
		logger: false,
		...wsCtor ? { webSocketConstructor: wsCtor } : {}
	};
	let client;
	if (createClientImpl) client = createClientImpl(syncAuth.convexUrl, clientOpts);
	else if (ConvexClientCtor) client = new ConvexClientCtor(syncAuth.convexUrl, clientOpts);
	else return {
		started: false,
		reason: "convex_browser_unavailable"
	};
	const closeClientSafeEffect = () => tryPromise({
		try: () => client.close(),
		catch: (err) => formatBridgeError(err)
	}).pipe(catch_((reason) => logDebug(`[desktop-bridge] Convex client close ignored: ${reason}`)));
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
	const authDeferred = yield* make$15();
	let authSettled = false;
	client.setAuth(fetchFreshToken, (isAuthenticated) => {
		if (!authSettled) {
			authSettled = true;
			doneUnsafe(authDeferred, succeed$3(Boolean(isAuthenticated)));
		} else if (!isAuthenticated && !stopping) runFork(logWarning("[desktop-bridge] Convex auth dropped; awaiting JWT refresh…"));
	});
	if (!getOrElse(yield* _await(authDeferred).pipe(timeoutOption(millis(Math.max(1, authTimeoutMs)))), () => false)) {
		yield* closeClientSafeEffect();
		return {
			started: false,
			reason: "convex_auth_failed"
		};
	}
	const refRegisterHost = makeFnRef("desktop:registerHost");
	const refHeartbeatHost = makeFnRef("desktop:heartbeatHost");
	const refIssueGrant = makeFnRef("desktop:issueGrant");
	const refRevokeHost = makeFnRef("desktop:revokeHost");
	const refPendingForHost = makeFnRef("desktop:pendingForHost");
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
	const admittedWorktreeRoots = /* @__PURE__ */ new Set();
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
	const syncDiscoveredLocalAccountsConvexEffect = () => gen(function* () {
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
	yield* syncDiscoveredLocalAccountsConvexEffect();
	const fallbackEpoch = typeof hostDoc["epoch"] === "number" ? hostDoc["epoch"] : 1;
	let currentEpoch = typeof grantDoc["epoch"] === "number" ? grantDoc["epoch"] : fallbackEpoch;
	const activeGrantId = typeof grantDoc["grantId"] === "string" ? grantDoc["grantId"] : String(grantDoc["grantId"] ?? "");
	const activeGrantEpoch = grantDoc["epoch"];
	writeStateFileIfConfigured(opts, {
		transport: "convex",
		convexUrl: syncAuth.convexUrl,
		hostId,
		grantId: activeGrantId,
		epoch: currentEpoch,
		origin: opts.origin,
		workspaceRoots: realRoots,
		startedAtMs: yield* currentTimeMillis
	});
	yield* logInfo(`[desktop-bridge] connected (convex) url=${syncAuth.convexUrl} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`);
	yield* logInfo(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`);
	if (opts.allowChatHistory) yield* logInfo(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`);
	let unsubPending = null;
	const doneDeferred = yield* make$15();
	const execFibers = yield* make();
	const execSemaphore = yield* make$13(maxRuns);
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
		yield* syncDiscoveredLocalAccountsConvexEffect();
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
			runFork(logInfo("[desktop-bridge] SIGINT received — revoking NIP-HOST grant and closing Convex socket…").pipe(andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGINT)", true))));
		};
		const onSigTerm = () => {
			runFork(logInfo("[desktop-bridge] SIGTERM received — revoking NIP-HOST grant and closing Convex socket…").pipe(andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGTERM)", true))));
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
	const seenExecIds = /* @__PURE__ */ new Set();
	let pendingExecCount = 0;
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
			yield* logInfo(`[desktop-bridge] CHATS (convex) exec=${execId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: chatsOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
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
			yield* logInfo(`[desktop-bridge] WORKTREE (convex) exec=${execId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: worktreeOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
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
			yield* logInfo(`[desktop-bridge] WORKSPACE (convex) exec=${execId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: workspaceOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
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
			yield* logInfo(`[desktop-bridge] HANDOFF (convex) exec=${execId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: handoffOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
			return;
		}
		const previewOutcome = yield* tryPromise({
			try: () => executeDesktopPreviewCommand(reqCommand, { fetchImpl }),
			catch: toBridgeError
		});
		if (previewOutcome !== null) {
			yield* logInfo(`[desktop-bridge] PREVIEW (convex) exec=${execId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: previewOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
			return;
		}
		const acpRuntimeOutcome = yield* tryPromise({
			try: () => executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl }),
			catch: toBridgeError
		});
		if (acpRuntimeOutcome !== null) {
			yield* logInfo(`[desktop-bridge] ACP_RUNTIME (convex) exec=${execId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: acpRuntimeOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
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
			yield* logInfo(`[desktop-bridge] PROVIDER_TURN (convex) exec=${execId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`);
			const payload = yield* prepareCompleteExecPayloadEffect({
				execId,
				result: providerTurnOutcome,
				convexUrl: syncAuth.convexUrl,
				generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
				fetchImpl
			});
			yield* mutateEffect(refCompleteExec, payload);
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
		const payload = yield* prepareCompleteExecPayloadEffect({
			execId,
			result: yield* acquireUseRelease(sync(() => {
				activeExecCount += 1;
				if (!opts.once) runFork(publishHeartbeatEffect());
			}), () => gen(function* () {
				yield* logInfo(`[desktop-bridge] EXEC (convex) exec=${execId} active=${activeExecCount}/${maxRuns} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`);
				const cmdResult = runCommandImpl === runBoundedCommand ? yield* runBoundedCommandEffect(reqCommand, pathCheck.realTarget, reqTimeoutMs, MAX_CONVEX_CAPTURE_BYTES) : yield* tryPromise({
					try: () => runCommandImpl(reqCommand, pathCheck.realTarget, reqTimeoutMs, MAX_CONVEX_CAPTURE_BYTES),
					catch: toBridgeError
				});
				yield* logInfo(`[desktop-bridge] DONE (convex) exec=${execId} status=${cmdResult.status} exit=${String(cmdResult.exitCode)} duration=${cmdResult.durationMs}ms`);
				return cmdResult;
			}), () => sync(() => {
				activeExecCount = Math.max(0, activeExecCount - 1);
				if (!opts.once) runFork(publishHeartbeatEffect());
			})),
			convexUrl: syncAuth.convexUrl,
			generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
			fetchImpl
		});
		yield* mutateEffect(refCompleteExec, payload);
	});
	unsubPending = client.onUpdate(refPendingForHost, {
		hostId,
		limit: 20
	}, (pendingList) => {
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
		for (const { execId, exec } of newlyQueued) runFork(run(execFibers, execId, execSemaphore.withPermits(1)(processExecEffect(exec)).pipe(catch_((err) => logError(`[desktop-bridge] exec processing error: ${formatBridgeError(err)}`)), ensuring(suspend(() => {
			pendingExecCount = Math.max(0, pendingExecCount - 1);
			if (opts.once && pendingExecCount === 0) return cleanupAndStopEffect("desktop-bridge --once completed", false);
			return void_;
		})))));
		if (opts.once && items.length === 0 && pendingExecCount === 0) runFork(cleanupAndStopEffect("desktop-bridge --once idle", false));
	}, (err) => {
		if (!stopping) runFork(logError(`[desktop-bridge] pendingForHost subscription error: ${formatBridgeError(err)}`));
	});
	yield* _await(doneDeferred);
	return {
		started: true,
		hostId,
		grantId: activeGrantId,
		epoch: currentEpoch
	};
}));
var runConvexRelay = (options) => runPromise(runConvexRelayEffect(options));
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
	const admittedWorktreeRoots = /* @__PURE__ */ new Set();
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
var runHttpLongPollRelay = (options) => runPromise(runHttpLongPollRelayEffect(options));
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
		if (syncAuth.ok && typeof syncAuth.token === "string" && typeof syncAuth.convexUrl === "string") {
			const nowMs = yield* currentTimeMillis;
			const convexOutcome = yield* runConvexRelayEffect({
				opts,
				syncAuth: {
					token: syncAuth.token,
					expiresAtMs: typeof syncAuth.expiresAtMs === "number" ? syncAuth.expiresAtMs : nowMs + 54e4,
					convexUrl: syncAuth.convexUrl,
					...typeof syncAuth.accountId === "string" ? { accountId: syncAuth.accountId } : {},
					...typeof syncAuth.sid === "string" ? { sid: syncAuth.sid } : {}
				},
				hostId,
				realRoots,
				generation,
				fetchImpl,
				createClientImpl: deps.createClientImpl || null,
				makeFunctionRefImpl: deps.makeFunctionRefImpl || null,
				runCommandImpl,
				chatHistoryOpts: deps.chatHistoryOpts,
				worktreeOpts: deps.worktreeOpts
			});
			if (convexOutcome.started) return {
				transport: "convex",
				...convexOutcome
			};
			yield* logInfo(`[desktop-bridge] Convex reactive relay unavailable (${convexOutcome.reason}); falling back to HTTP long-poll.`);
		} else if (!syncAuth.ok && syncAuth.reason !== "http_only_requested") yield* logInfo(`[desktop-bridge] sync-token did not return Convex endpoint (${syncAuth.reason}); falling back to HTTP long-poll.`);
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
var startDesktopHostBridge = (opts, deps = {}) => runPromise(startDesktopHostBridgeEffect(opts, deps));
// src/standalone/desktop-host-bridge.ts
if (Boolean(process.argv[1]) && nodePath.resolve(process.argv[1]) === nodePath.resolve(new URL(import.meta.url).pathname)) startDesktopHostBridge(parseArgs(process.argv.slice(2))).catch((err) => {
	console.error("[desktop-bridge] fatal:", err);
	process.exit(1);
});
export { DESKTOP_ACP_RUNTIME_CAPABILITY, DESKTOP_ACP_RUNTIME_COMMAND_PREFIX, DESKTOP_CHATS_CAPABILITY, DESKTOP_CHATS_COMMAND_PREFIX, DESKTOP_CHATS_DISABLED_ERROR, DESKTOP_CHATS_REFUSAL_CODE, DESKTOP_CONSULT_READ_CAPABILITY, DESKTOP_CONSULT_READ_COMMAND_PREFIX, DESKTOP_HANDOFF_CAPABILITY, DESKTOP_HANDOFF_COMMAND_PREFIX, DESKTOP_PREVIEW_CAPABILITY, DESKTOP_PREVIEW_COMMAND_PREFIX, DESKTOP_PROVIDER_TURN_CAPABILITY, DESKTOP_PROVIDER_TURN_COMMAND_PREFIX, DESKTOP_SENSITIVE_ENV_KEYS, DESKTOP_SENSITIVE_ENV_PATTERN, DESKTOP_WORKSPACE_CAPABILITY, DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY, DESKTOP_WORKSPACE_COMMAND_PREFIX, DESKTOP_WORKSPACE_GIT_CAPABILITY, DESKTOP_WORKSPACE_WRITE_CAPABILITY, DESKTOP_WORKTREE_CAPABILITY, DESKTOP_WORKTREE_COMMAND_PREFIX, LOCAL_LLM_CAPABILITY_PREFIX, MAX_CONVEX_CAPTURE_BYTES, MAX_OUTPUT_BYTES, acquireSyncToken, apiJson, buildSanitizedDesktopChildEnv, createDesktopLoopbackProviderServer, createHostTelemetryCollector, detectDesktopAcpPlatformTarget, discoverDesktopListeningPorts, discoverLocalRepos, executeDesktopAcpRuntimeCommand, executeDesktopChatsCommand, executeDesktopHandoffCommand, executeDesktopPreviewCommand, executeDesktopProviderTurnCommand, executeDesktopWorkspaceCommand, executeDesktopWorktreeCommand, handleDesktopChatsRequest, handleDesktopHandoffRequest, handleDesktopPreviewRequest, handleDesktopWorkspaceRequest, handleDesktopWorktreeRequest, installDesktopAcpDistribution, isRealPathAllowed, isSymlinkOrDangling, materializeWorktreeProjectContext, parseArgs, prepareCompleteExecPayload, probeLocalAcpRuntimes, probeLocalOpenWeightModels, probeLocalProviderClis, redactDesktopSecrets, resolveManagedWorktreeRoot, runBoundedCommand, runConvexRelay, runHttpLongPollRelay, scrubChatSecrets, startDesktopHostBridge, uploadDesktopBlobToConvex, validateDesktopPreviewTarget, verifyDesktopArchiveSha256 };
