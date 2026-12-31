/**
 * Pure TypeScript ISO/IEC 18004 QR Code matrix generator (Byte mode, ECC-L/M, versions 1–12).
 *
 * Powers crisp, razor-sharp pixel-exact QR rendering in `<WalletQrCard>` on both iOS and
 * Android with zero blurry bitmap scaling and zero native image dependencies.
 */

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly modules: ReadonlyArray<ReadonlyArray<boolean>>;
}

// Capacity (byte mode, ECC-L) & RS block specs for versions 1..12.
// Each tuple: [version, totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCw, group2Blocks, group2DataCw]
interface VersionSpec {
  readonly version: number;
  readonly ecPerBlock: number;
  readonly g1Blocks: number;
  readonly g1Data: number;
  readonly g2Blocks: number;
  readonly g2Data: number;
  readonly alignment: ReadonlyArray<number>;
}

const VERSION_SPECS: ReadonlyArray<VersionSpec> = [
  { version: 1, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0, alignment: [] },
  { version: 2, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0, alignment: [6, 18] },
  { version: 3, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0, alignment: [6, 22] },
  { version: 4, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0, alignment: [6, 26] },
  { version: 5, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0, alignment: [6, 30] },
  { version: 6, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0, alignment: [6, 34] },
  { version: 7, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0, alignment: [6, 22, 38] },
  { version: 8, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0, alignment: [6, 24, 42] },
  { version: 9, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0, alignment: [6, 26, 46] },
  { version: 10, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69, alignment: [6, 28, 50] },
  { version: 11, ecPerBlock: 20, g1Blocks: 4, g1Data: 81, g2Blocks: 0, g2Data: 0, alignment: [6, 30, 54] },
  { version: 12, ecPerBlock: 24, g1Blocks: 2, g1Data: 92, g2Blocks: 2, g2Data: 93, alignment: [6, 32, 58] },
  { version: 13, ecPerBlock: 26, g1Blocks: 4, g1Data: 107, g2Blocks: 0, g2Data: 0, alignment: [6, 34, 62] },
  { version: 14, ecPerBlock: 30, g1Blocks: 3, g1Data: 115, g2Blocks: 1, g2Data: 116, alignment: [6, 26, 46, 66] },
  { version: 15, ecPerBlock: 22, g1Blocks: 5, g1Data: 87, g2Blocks: 1, g2Data: 88, alignment: [6, 26, 48, 70] },
];

// GF(256) lookup tables for Reed-Solomon (primitive polynomial 0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1]!;
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function encodeUtf8Bytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function selectSpec(byteLen: number): VersionSpec | null {
  for (const spec of VERSION_SPECS) {
    const totalDataCw = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const countBits = spec.version <= 9 ? 8 : 16;
    const capacityBits = totalDataCw * 8;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= capacityBits) return spec;
  }
  return null;
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCw = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + length
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i]!, 8);
  }

  // Terminator + byte alignment
  const maxBits = totalDataCw * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]!;
    dataCw[i] = b;
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  for (let i = bits.length / 8; i < totalDataCw; i++) {
    dataCw[i] = padBytes[padIdx % 2]!;
    padIdx++;
  }

  // Split into RS blocks & interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const blk = dataCw.subarray(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const blk = dataCw.subarray(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, spec.ecPerBlock));
  }

  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  const totalOut = totalDataCw + (spec.g1Blocks + spec.g2Blocks) * spec.ecPerBlock;
  const out = new Uint8Array(totalOut);
  let outPos = 0;

  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out[outPos++] = blk[i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out[outPos++] = ec[i]!;
    }
  }
  return out;
}

function computeFormatBits(mask: number): number {
  // ECC-L indicator = 01
  const data = (0b01 << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if ((rem >>> (i + 10)) & 1) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if ((rem >>> (i + 12)) & 1) {
      rem ^= 0x1f25 << i;
    }
  }
  return (version << 12) | rem;
}

/**
 * Generates a scannable ISO 18004 QR matrix for any Bitcoin/Lightning/Spark address
 * or invoice up to ~367 UTF-8 bytes (Version 12 ECC-L). Returns `null` if input exceeds capacity.
 */
export function generateQrMatrix(content: string): QrMatrix | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const bytes = encodeUtf8Bytes(trimmed);
  const spec = selectSpec(bytes.length);
  if (!spec) return null;

  const size = spec.version * 4 + 17;
  const grid: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );
  const isFunc: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r]![c] = dark;
    isFunc[r]![c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onOuterBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onOuterBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = spec.alignment;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const r0 = centers[i]!;
      const c0 = centers[j]!;
      if (isFunc[r0]![c0]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r0 + dr, c0 + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info & dark module
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFunc(size - 1 - i, 8, false);
  }

  // Version info for v >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place interleaved codewords (zigzag upward/downward)
  const codewords = buildCodewords(bytes, spec);
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r]![c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3]!;
          dark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        grid[r]![c] = dark;
      }
    }
    upward = !upward;
  }

  // Apply mask 0 `(r + c) % 2 === 0` (clean, uniform contrast across short & long URIs)
  const mask = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r]![c] && (r + c) % 2 === 0) {
        grid[r]![c] = !grid[r]![c];
      }
    }
  }

  // Write format bits for mask 0
  const fmt = computeFormatBits(mask);
  const topRowCols = [0, 1, 2, 3, 4, 5, 7, 8];
  const leftColRows = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 8; i++) {
    grid[8]![topRowCols[i]!] = ((fmt >>> (14 - i)) & 1) === 1;
  }
  for (let i = 0; i < 7; i++) {
    grid[leftColRows[i]!]![8] = ((fmt >>> (6 - i)) & 1) === 1;
  }
  for (let i = 0; i < 7; i++) {
    grid[size - 1 - i]![8] = ((fmt >>> (14 - i)) & 1) === 1;
  }
  for (let i = 0; i < 8; i++) {
    grid[8]![size - 8 + i] = ((fmt >>> (7 - i)) & 1) === 1;
  }

  return { version: spec.version, size, modules: grid };
}
