/**
 * Deterministic fixed-step simulation clock, seeded PRNG, canonical hashing,
 * and cross-platform 2D/3D procedural noise for `@openagentsinc/effect-3d/sim`.
 *
 * Pure TypeScript with zero `Math.random()`, `Date.now()`, DOM, or GPU dependencies
 * so simulation ticks produce identical bits across Chrome, Safari, iOS, and Node.
 */

export const DEFAULT_SIM_HZ = 60
export const DEFAULT_MAX_SUBSTEPS = 8

// ---- Canonical Hashing & Seed Derivation ----

const FNV32_OFFSET = 0x811c9dc5
const FNV32_PRIME = 0x01000193

/** Deterministic 32-bit FNV-1a hash of a UTF-8 string. */
export const fnv1a32 = (input: string, seed = FNV32_OFFSET): number => {
  let h = seed >>> 0
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, FNV32_PRIME) >>> 0
  }
  return h >>> 0
}

/** Deterministic 64-bit FNV-1a hash encoded as 16-char lowercase hex. */
export const fnv1a64Hex = (input: string): string => {
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i))
    h = (h * prime) & mask
  }
  return h.toString(16).padStart(16, "0")
}

export type SeedInput = string | number | bigint

/** Normalizes any string, number, or bigint seed into a deterministic unsigned 64-bit bigint. */
export const hashSeed = (seed: SeedInput): bigint => {
  const mask = 0xffffffffffffffffn
  if (typeof seed === "bigint") {
    return seed & mask
  }
  if (typeof seed === "number") {
    const n = Number.isFinite(seed) ? Math.trunc(seed) : 0
    return BigInt.asUintN(64, BigInt(n))
  }
  return BigInt("0x" + fnv1a64Hex(seed))
}

/** Derives a deterministic child seed from a base seed and arbitrary domain parts. */
export const deriveSeed = (base: SeedInput, ...parts: ReadonlyArray<string | number | bigint>): bigint => {
  let state = hashSeed(base)
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < parts.length; i++) {
    const partHash = hashSeed(parts[i]!)
    state = ((state ^ (partHash + 0x9e3779b97f4a7c15n + ((state << 6n) & mask) + (state >> 2n))) & mask)
  }
  return state
}

// ---- SplitMix64 Seeded PRNG ----

const MASK64 = 0xffffffffffffffffn
const GOLDEN64 = 0x9e3779b97f4a7c15n
const MUL1 = 0xbf58476d1ce4e5b9n
const MUL2 = 0x94d049bb133111ebn

/**
 * Deterministic SplitMix64 PRNG. Identical output across every JS engine & platform.
 */
export class SeededRng {
  private state: bigint

  constructor(seed: SeedInput) {
    this.state = hashSeed(seed)
  }

  /** Returns the current internal 64-bit state (for checkpointing / serialization). */
  getState(): bigint {
    return this.state
  }

  /** Restores the internal 64-bit state. */
  setState(state: bigint): void {
    this.state = state & MASK64
  }

  /** Produces the next unsigned 64-bit integer. */
  nextU64(): bigint {
    this.state = (this.state + GOLDEN64) & MASK64
    let z = this.state
    z = ((z ^ (z >> 30n)) * MUL1) & MASK64
    z = ((z ^ (z >> 27n)) * MUL2) & MASK64
    return (z ^ (z >> 31n)) & MASK64
  }

  /** Produces the next unsigned 32-bit integer in `[0, 0xffffffff]`. */
  nextU32(): number {
    return Number((this.nextU64() >> 32n) & 0xffffffffn) >>> 0
  }

  /** Produces a uniform float in `[0, 1)`. */
  nextFloat(): number {
    // 53-bit IEEE-754 mantissa precision from upper 53 bits
    const top53 = Number((this.nextU64() >> 11n) & 0x1fffffffffffffn)
    return top53 / 9007199254740992 // 2^53
  }

  /** Uniform float in `[min, max)`. */
  range(min: number, max: number): number {
    return min + (max - min) * this.nextFloat()
  }

  /** Uniform integer in `[min, maxInclusive]`. */
  int(min: number, maxInclusive: number): number {
    const lo = Math.ceil(min)
    const hi = Math.floor(maxInclusive)
    if (hi <= lo) return lo
    const span = hi - lo + 1
    return lo + (this.nextU32() % span)
  }

  /** Picks one element from a non-empty readonly array. */
  pick<T>(items: ReadonlyArray<T>): T {
    if (items.length === 0) {
      throw new Error("SeededRng.pick called with empty array")
    }
    return items[this.nextU32() % items.length]!
  }

  /** Returns `true` with probability `p` in `[0, 1]`. */
  chance(p: number): boolean {
    return this.nextFloat() < p
  }

  /** Forks a deterministic independent child RNG keyed by `salt`. */
  fork(salt: SeedInput): SeededRng {
    return new SeededRng(deriveSeed(this.state, salt))
  }
}

// ---- Deterministic 2D / 3D Value Noise & fBM ----

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)
const lerpNum = (a: number, b: number, t: number): number => a + (b - a) * t

const hashLattice2 = (seedLo: number, ix: number, iz: number): number => {
  let h = (seedLo ^ Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  h = (h ^ (h >>> 16)) >>> 0
  return (h / 4294967296) * 2 - 1 // [-1, 1)
}

const hashLattice3 = (seedLo: number, ix: number, iy: number, iz: number): number => {
  let h =
    (seedLo ^
      Math.imul(ix | 0, 0x27d4eb2d) ^
      Math.imul(iy | 0, 0x165667b1) ^
      Math.imul(iz | 0, 0x2c1b3c6d)) >>>
    0
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  h = (h ^ (h >>> 16)) >>> 0
  return (h / 4294967296) * 2 - 1 // [-1, 1)
}

const seedToU32 = (seed: SeedInput): number => {
  const s = hashSeed(seed)
  return Number((s ^ (s >> 32n)) & 0xffffffffn) >>> 0
}

/** Deterministic smooth 2D noise in `[-1, 1]`. */
export const noise2D = (seed: SeedInput, x: number, z: number): number => {
  const s = seedToU32(seed)
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const fx = x - ix
  const fz = z - iz
  const u = fade(fx)
  const v = fade(fz)

  const n00 = hashLattice2(s, ix, iz)
  const n10 = hashLattice2(s, ix + 1, iz)
  const n01 = hashLattice2(s, ix, iz + 1)
  const n11 = hashLattice2(s, ix + 1, iz + 1)

  const nx0 = lerpNum(n00, n10, u)
  const nx1 = lerpNum(n01, n11, u)
  return lerpNum(nx0, nx1, v)
}

/** Deterministic 2D fractal Brownian motion (fBM) normalized roughly to `[-1, 1]`. */
export const fbm2D = (
  seed: SeedInput,
  x: number,
  z: number,
  octaves = 4,
  lacunarity = 2.0,
  gain = 0.5
): number => {
  const base = seedToU32(seed)
  let total = 0
  let amp = 1
  let freq = 1
  let norm = 0
  const count = Math.max(1, Math.floor(octaves))
  for (let i = 0; i < count; i++) {
    const octSeed = (base + Math.imul(i + 1, 0x9e3779b1)) >>> 0
    total += noise2D(octSeed, x * freq, z * freq) * amp
    norm += amp
    amp *= gain
    freq *= lacunarity
  }
  return norm > 0 ? total / norm : 0
}

/** Deterministic smooth 3D noise in `[-1, 1]`. */
export const noise3D = (seed: SeedInput, x: number, y: number, z: number): number => {
  const s = seedToU32(seed)
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = x - ix
  const fy = y - iy
  const fz = z - iz
  const u = fade(fx)
  const v = fade(fy)
  const w = fade(fz)

  const n000 = hashLattice3(s, ix, iy, iz)
  const n100 = hashLattice3(s, ix + 1, iy, iz)
  const n010 = hashLattice3(s, ix, iy + 1, iz)
  const n110 = hashLattice3(s, ix + 1, iy + 1, iz)
  const n001 = hashLattice3(s, ix, iy, iz + 1)
  const n101 = hashLattice3(s, ix + 1, iy, iz + 1)
  const n011 = hashLattice3(s, ix, iy + 1, iz + 1)
  const n111 = hashLattice3(s, ix + 1, iy + 1, iz + 1)

  const nx00 = lerpNum(n000, n100, u)
  const nx10 = lerpNum(n010, n110, u)
  const nx01 = lerpNum(n001, n101, u)
  const nx11 = lerpNum(n011, n111, u)

  const nxy0 = lerpNum(nx00, nx10, v)
  const nxy1 = lerpNum(nx01, nx11, v)
  return lerpNum(nxy0, nxy1, w)
}

// ---- Fixed-Step Simulation Clock ----

export interface FixedClockStep {
  readonly ticks: number
  readonly alpha: number
  readonly fixedDt: number
  readonly tickAfter: number
}

export interface FixedClockOptions {
  readonly hz?: number | undefined
  readonly maxSubsteps?: number | undefined
  readonly initialTick?: number | undefined
}

/**
 * Deterministic fixed-timestep accumulator clock (`Clock.hz(30)` / `Clock.hz(60)`).
 */
export class FixedClock {
  readonly hz: number
  readonly fixedDt: number
  readonly maxSubsteps: number
  private accumulator = 0
  private _tick: number

  constructor(options: FixedClockOptions = {}) {
    this.hz = options.hz !== undefined && Number.isFinite(options.hz) && options.hz > 0
      ? options.hz
      : DEFAULT_SIM_HZ
    this.fixedDt = 1 / this.hz
    this.maxSubsteps = options.maxSubsteps !== undefined && options.maxSubsteps >= 1
      ? Math.floor(options.maxSubsteps)
      : DEFAULT_MAX_SUBSTEPS
    this._tick = options.initialTick !== undefined ? Math.max(0, Math.floor(options.initialTick)) : 0
  }

  get tick(): number {
    return this._tick
  }

  get elapsedSimSeconds(): number {
    return this._tick * this.fixedDt
  }

  /**
   * Advances accumulator by `dtSec` and invokes `onTick(tick, fixedDt)` for each whole fixed step.
   */
  advance(dtSec: number, onTick?: (tick: number, fixedDt: number) => void): FixedClockStep {
    const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, this.fixedDt * this.maxSubsteps) : 0
    this.accumulator += safeDt
    let ticks = 0
    while (this.accumulator + 1e-12 >= this.fixedDt && ticks < this.maxSubsteps) {
      this.accumulator = Math.max(0, this.accumulator - this.fixedDt)
      this._tick += 1
      ticks += 1
      onTick?.(this._tick, this.fixedDt)
    }
    const alpha = Math.max(0, Math.min(1, this.accumulator / this.fixedDt))
    return {
      ticks,
      alpha,
      fixedDt: this.fixedDt,
      tickAfter: this._tick
    }
  }

  /** Advances exactly `count` deterministic ticks (for headless tests & replay). */
  stepExact(count: number, onTick?: (tick: number, fixedDt: number) => void): number {
    const n = Math.max(0, Math.floor(count))
    for (let i = 0; i < n; i++) {
      this._tick += 1
      onTick?.(this._tick, this.fixedDt)
    }
    return this._tick
  }

  reset(tick = 0): void {
    this.accumulator = 0
    this._tick = Math.max(0, Math.floor(tick))
  }
}

export const SimClock = {
  hz: (hz: number, maxSubsteps = DEFAULT_MAX_SUBSTEPS): FixedClock =>
    new FixedClock({ hz, maxSubsteps })
} as const
