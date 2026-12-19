import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertLinuxSidecarGlibcCompatibility,
  compareDotVersions,
  inspectLinuxElfSymbolVersions,
} from "../binaryResolver.ts";

interface SyntheticVerneedGroup {
  readonly file: string;
  readonly versions: readonly string[];
}

interface SyntheticDynSym {
  readonly name: string;
  readonly defined: boolean;
}

function buildSyntheticElf64(opts: {
  readonly endianness?: "little" | "big";
  readonly machineCode?: number;
  readonly interpreter?: string;
  readonly needed?: readonly string[];
  readonly verneed?: readonly SyntheticVerneedGroup[];
  readonly dynsyms?: readonly SyntheticDynSym[];
  readonly stripSectionHeaders?: boolean;
}): Buffer {
  const le = (opts.endianness ?? "little") === "little";
  const machineCode = opts.machineCode ?? 62; // EM_X86_64
  const verneedGroups = opts.verneed ?? [];
  const needed = opts.needed ?? [];
  const dynsyms = opts.dynsyms ?? [];

  const writeU16 = (b: Buffer, v: number, off: number) =>
    le ? b.writeUInt16LE(v, off) : b.writeUInt16BE(v, off);
  const writeU32 = (b: Buffer, v: number, off: number) =>
    le ? b.writeUInt32LE(v, off) : b.writeUInt32BE(v, off);
  const writeU64 = (b: Buffer, v: bigint, off: number) =>
    le ? b.writeBigUInt64LE(v, off) : b.writeBigUInt64BE(v, off);
  const writeI64 = (b: Buffer, v: bigint, off: number) =>
    le ? b.writeBigInt64LE(v, off) : b.writeBigInt64BE(v, off);

  // Build .dynstr table starting with leading NUL byte
  const strChunks: Buffer[] = [Buffer.from([0])];
  let strCursor = 1;
  const strOffsets = new Map<string, number>();
  const internStr = (s: string): number => {
    const existing = strOffsets.get(s);
    if (existing !== undefined) return existing;
    const off = strCursor;
    const encoded = Buffer.from(`${s}\0`, "utf8");
    strChunks.push(encoded);
    strCursor += encoded.length;
    strOffsets.set(s, off);
    return off;
  };

  for (const lib of needed) internStr(lib);
  for (const grp of verneedGroups) {
    internStr(grp.file);
    for (const v of grp.versions) internStr(v);
  }
  for (const sym of dynsyms) internStr(sym.name);
  const dynstrBuf = Buffer.concat(strChunks);

  // Build .gnu.version_r (Elf64_Verneed + Elf64_Vernaux)
  const verneedParts: Buffer[] = [];
  for (let g = 0; g < verneedGroups.length; g += 1) {
    const grp = verneedGroups[g]!;
    const vnSize = 16 + grp.versions.length * 16;
    const vnBuf = Buffer.alloc(vnSize, 0);
    writeU16(vnBuf, 1, 0); // vn_version = 1
    writeU16(vnBuf, grp.versions.length, 2); // vn_cnt
    writeU32(vnBuf, internStr(grp.file), 4); // vn_file
    writeU32(vnBuf, grp.versions.length > 0 ? 16 : 0, 8); // vn_aux
    writeU32(vnBuf, g + 1 < verneedGroups.length ? vnSize : 0, 12); // vn_next
    for (let a = 0; a < grp.versions.length; a += 1) {
      const auxOff = 16 + a * 16;
      writeU32(vnBuf, 0x12345678, auxOff + 0); // vna_hash
      writeU16(vnBuf, 0, auxOff + 4); // vna_flags
      writeU16(vnBuf, a + 2, auxOff + 6); // vna_other
      writeU32(vnBuf, internStr(grp.versions[a]!), auxOff + 8); // vna_name
      writeU32(vnBuf, a + 1 < grp.versions.length ? 16 : 0, auxOff + 12); // vna_next
    }
    verneedParts.push(vnBuf);
  }
  const verneedBuf = Buffer.concat(verneedParts);

  // Build .dynsym (null entry + symbols, 24 bytes each)
  const dynsymBuf = Buffer.alloc((1 + dynsyms.length) * 24, 0);
  for (let i = 0; i < dynsyms.length; i += 1) {
    const sym = dynsyms[i]!;
    const off = (i + 1) * 24;
    writeU32(dynsymBuf, internStr(sym.name), off + 0); // st_name
    dynsymBuf[off + 4] = 0x12; // STB_GLOBAL | STT_FUNC
    writeU16(dynsymBuf, sym.defined ? 14 : 0, off + 6); // st_shndx (0 = SHN_UNDEF)
  }

  const interpBuf = opts.interpreter ? Buffer.from(`${opts.interpreter}\0`, "utf8") : Buffer.alloc(0);

  // Layout offsets (8-byte aligned)
  const align8 = (n: number) => (n + 7) & ~7;
  const ehdrSize = 64;
  const phdrCount = (opts.interpreter ? 1 : 0) + 2; // [PT_INTERP], PT_LOAD, PT_DYNAMIC
  const phdrOffset = ehdrSize;
  const phdrSize = phdrCount * 56;

  const baseVaddr = 0x400000;
  let cursor = align8(phdrOffset + phdrSize);

  const interpOffset = cursor;
  cursor = align8(cursor + interpBuf.length);

  const dynstrOffset = cursor;
  cursor = align8(cursor + dynstrBuf.length);

  const verneedOffset = cursor;
  cursor = align8(cursor + verneedBuf.length);

  const dynsymOffset = cursor;
  cursor = align8(cursor + dynsymBuf.length);

  // Build .dynamic entries (DT_NEEDED..., DT_STRTAB, DT_STRSZ, DT_VERNEED, DT_VERNEEDNUM, DT_NULL)
  const dynEntries: Array<readonly [bigint, bigint]> = [];
  for (const lib of needed) {
    dynEntries.push([1n, BigInt(internStr(lib))]); // DT_NEEDED
  }
  dynEntries.push([5n, BigInt(baseVaddr + dynstrOffset)]); // DT_STRTAB
  dynEntries.push([10n, BigInt(dynstrBuf.length)]); // DT_STRSZ
  if (verneedBuf.length > 0) {
    dynEntries.push([0x6ffffffen, BigInt(baseVaddr + verneedOffset)]); // DT_VERNEED
    dynEntries.push([0x6fffffffn, BigInt(verneedGroups.length)]); // DT_VERNEEDNUM
  }
  dynEntries.push([0n, 0n]); // DT_NULL

  const dynamicBuf = Buffer.alloc(dynEntries.length * 16, 0);
  for (let i = 0; i < dynEntries.length; i += 1) {
    const [tag, val] = dynEntries[i]!;
    writeI64(dynamicBuf, tag, i * 16);
    writeU64(dynamicBuf, val, i * 16 + 8);
  }

  const dynamicOffset = cursor;
  cursor = align8(cursor + dynamicBuf.length);
  const loadEndOffset = cursor;

  // Section headers: 0=NULL, 1=.dynstr, 2=.dynamic, 3=.gnu.version_r, 4=.dynsym
  const shnum = opts.stripSectionHeaders ? 0 : 5;
  const shdrOffset = opts.stripSectionHeaders ? 0 : cursor;
  const totalSize = cursor + shnum * 64;

  const out = Buffer.alloc(totalSize, 0);
  // ELF64 magic
  out[0] = 0x7f;
  out[1] = 0x45;
  out[2] = 0x4c;
  out[3] = 0x46;
  out[4] = 2; // ELFCLASS64
  out[5] = le ? 1 : 2;
  out[6] = 1; // EV_CURRENT
  writeU16(out, 3, 16); // ET_DYN
  writeU16(out, machineCode, 18);
  writeU32(out, 1, 20);
  writeU64(out, BigInt(phdrOffset), 32);
  writeU64(out, BigInt(shdrOffset), 40);
  writeU16(out, ehdrSize, 52);
  writeU16(out, 56, 54);
  writeU16(out, phdrCount, 56);
  writeU16(out, 64, 58);
  writeU16(out, shnum, 60);

  // Write Program Headers
  let phIdx = 0;
  const writePhdr = (pType: number, pOff: number, pVaddr: number, pSz: number) => {
    const off = phdrOffset + phIdx * 56;
    phIdx += 1;
    writeU32(out, pType, off + 0);
    writeU32(out, 4, off + 4); // PF_R
    writeU64(out, BigInt(pOff), off + 8);
    writeU64(out, BigInt(pVaddr), off + 16);
    writeU64(out, BigInt(pVaddr), off + 24);
    writeU64(out, BigInt(pSz), off + 32);
    writeU64(out, BigInt(pSz), off + 40);
    writeU64(out, 8n, off + 48);
  };
  if (opts.interpreter) {
    writePhdr(3, interpOffset, baseVaddr + interpOffset, interpBuf.length); // PT_INTERP
  }
  writePhdr(1, 0, baseVaddr, loadEndOffset); // PT_LOAD covering headers + tables
  writePhdr(2, dynamicOffset, baseVaddr + dynamicOffset, dynamicBuf.length); // PT_DYNAMIC

  // Copy payloads
  interpBuf.copy(out, interpOffset);
  dynstrBuf.copy(out, dynstrOffset);
  verneedBuf.copy(out, verneedOffset);
  dynsymBuf.copy(out, dynsymOffset);
  dynamicBuf.copy(out, dynamicOffset);

  if (!opts.stripSectionHeaders) {
    const writeShdr = (
      idx: number,
      shType: number,
      shOff: number,
      shSz: number,
      shLink: number,
      shInfo: number,
      shEntsize: number,
    ) => {
      const off = shdrOffset + idx * 64;
      writeU32(out, shType, off + 4);
      writeU64(out, BigInt(baseVaddr + shOff), off + 16);
      writeU64(out, BigInt(shOff), off + 24);
      writeU64(out, BigInt(shSz), off + 32);
      writeU32(out, shLink, off + 40);
      writeU32(out, shInfo, off + 44);
      writeU64(out, 8n, off + 48);
      writeU64(out, BigInt(shEntsize), off + 56);
    };
    writeShdr(1, 3, dynstrOffset, dynstrBuf.length, 0, 0, 0); // .dynstr
    writeShdr(2, 6, dynamicOffset, dynamicBuf.length, 1, 0, 16); // .dynamic
    writeShdr(3, 0x6ffffffe, verneedOffset, verneedBuf.length, 1, verneedGroups.length, 0); // .gnu.version_r
    writeShdr(4, 11, dynsymOffset, dynsymBuf.length, 1, 1, 24); // .dynsym
  }

  return out;
}

describe("ELF64 VERNEED symbol-version inspector & glibc 2.34 release gate", () => {
  it("compares dotted symbol versions numerically", () => {
    expect(compareDotVersions("2.2.5", "2.17")).toBeLessThan(0);
    expect(compareDotVersions("2.17", "2.34")).toBeLessThan(0);
    expect(compareDotVersions("2.34", "2.34")).toBe(0);
    expect(compareDotVersions("2.34", "2.34.0")).toBe(0);
    expect(compareDotVersions("2.38", "2.34")).toBeGreaterThan(0);
    expect(compareDotVersions("3.4.32", "3.4.29")).toBeGreaterThan(0);
  });

  it("passes portable x86_64 ELF64 binaries capped at GLIBC_2.34 with weak defined __isoc23_* shims", () => {
    const elf = buildSyntheticElf64({
      endianness: "little",
      machineCode: 62,
      interpreter: "/lib64/ld-linux-x86-64.so.2",
      needed: ["libdl.so.2", "libpthread.so.0", "libm.so.6", "libc.so.6"],
      verneed: [
        { file: "libm.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.29"] },
        { file: "libc.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.17", "GLIBC_2.25", "GLIBC_2.34"] },
      ],
      dynsyms: [
        { name: "__isoc23_strtol", defined: true },
        { name: "__isoc23_sscanf", defined: true },
        { name: "arc4random", defined: true },
      ],
    });

    const report = assertLinuxSidecarGlibcCompatibility(elf, {
      maxGlibc: "2.34",
      allowLibstdcxxDynamic: false,
    });
    expect(report.isElf64).toBe(true);
    expect(report.endianness).toBe("little");
    expect(report.machine).toBe("x86_64");
    expect(report.interpreter).toBe("/lib64/ld-linux-x86-64.so.2");
    expect(report.glibcVersions).toEqual(["2.2.5", "2.17", "2.25", "2.29", "2.34"]);
    expect(report.maxGlibcVersion).toBe("2.34");
    expect(report.hasDynamicLibstdcxx).toBe(false);
    expect(report.undefinedIsoc23Symbols).toEqual([]);
  });

  it("parses big-endian and aarch64 ELF64 SHT_GNU_verneed tables accurately", () => {
    const elf = buildSyntheticElf64({
      endianness: "big",
      machineCode: 183, // EM_AARCH64
      interpreter: "/lib/ld-linux-aarch64.so.1",
      needed: ["libm.so.6", "libc.so.6"],
      verneed: [
        { file: "libm.so.6", versions: ["GLIBC_2.17"] },
        { file: "libc.so.6", versions: ["GLIBC_2.17", "GLIBC_2.34"] },
      ],
    });

    const report = inspectLinuxElfSymbolVersions(elf);
    expect(report.isElf64).toBe(true);
    expect(report.endianness).toBe("big");
    expect(report.machine).toBe("aarch64");
    expect(report.maxGlibcVersion).toBe("2.34");
    expect(() =>
      assertLinuxSidecarGlibcCompatibility(elf, {
        maxGlibc: "2.34",
        allowLibstdcxxDynamic: false,
      }),
    ).not.toThrow();
  });

  it("rejects binaries requiring GLIBC_2.38 or GLIBC_2.36 above maxGlibc 2.34", () => {
    const elf = buildSyntheticElf64({
      verneed: [
        { file: "libm.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.38"] },
        { file: "libc.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.34", "GLIBC_2.36", "GLIBC_2.38"] },
      ],
    });

    const report = inspectLinuxElfSymbolVersions(elf);
    expect(report.maxGlibcVersion).toBe("2.38");
    expect(() =>
      assertLinuxSidecarGlibcCompatibility(elf, {
        maxGlibc: "2.34",
        allowLibstdcxxDynamic: false,
        label: "psionic-qwen4-serve",
      }),
    ).toThrow(/GLIBC_2\.36, GLIBC_2\.38 > max allowed GLIBC_2\.34/);
  });

  it("rejects dynamic libstdc++.so.6 unless allowLibstdcxxDynamic is true and extracts GLIBCXX/CXXABI", () => {
    const elf = buildSyntheticElf64({
      needed: ["libstdc++.so.6", "libc.so.6"],
      verneed: [
        { file: "libstdc++.so.6", versions: ["GLIBCXX_3.4", "GLIBCXX_3.4.29", "CXXABI_1.3.13"] },
        { file: "libc.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.34"] },
      ],
    });

    const report = inspectLinuxElfSymbolVersions(elf);
    expect(report.hasDynamicLibstdcxx).toBe(true);
    expect(report.maxGlibcxxVersion).toBe("3.4.29");
    expect(report.maxCxxabiVersion).toBe("1.3.13");

    expect(() =>
      assertLinuxSidecarGlibcCompatibility(elf, {
        maxGlibc: "2.34",
        allowLibstdcxxDynamic: false,
      }),
    ).toThrow(/dynamically links libstdc\+\+\.so/);

    expect(() =>
      assertLinuxSidecarGlibcCompatibility(elf, {
        maxGlibc: "2.34",
        allowLibstdcxxDynamic: true,
      }),
    ).not.toThrow();
  });

  it("rejects unshimmed undefined __isoc23_* symbols and GLIBC_PRIVATE", () => {
    const isocElf = buildSyntheticElf64({
      verneed: [{ file: "libc.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.34"] }],
      dynsyms: [{ name: "__isoc23_sscanf", defined: false }],
    });
    expect(() => assertLinuxSidecarGlibcCompatibility(isocElf)).toThrow(
      /unshimmed C23 glibc 2\.38\+ symbols: __isoc23_sscanf/,
    );

    const privElf = buildSyntheticElf64({
      verneed: [{ file: "libc.so.6", versions: ["GLIBC_2.34", "GLIBC_PRIVATE"] }],
    });
    expect(() => assertLinuxSidecarGlibcCompatibility(privElf)).toThrow(/GLIBC_PRIVATE/);
  });

  it("falls back to PT_DYNAMIC DT_VERNEED when section headers are stripped", () => {
    const strippedOk = buildSyntheticElf64({
      stripSectionHeaders: true,
      needed: ["libc.so.6"],
      verneed: [{ file: "libc.so.6", versions: ["GLIBC_2.17", "GLIBC_2.34"] }],
    });
    const okReport = inspectLinuxElfSymbolVersions(strippedOk);
    expect(okReport.maxGlibcVersion).toBe("2.34");
    expect(() => assertLinuxSidecarGlibcCompatibility(strippedOk)).not.toThrow();

    const strippedBad = buildSyntheticElf64({
      stripSectionHeaders: true,
      needed: ["libc.so.6"],
      verneed: [{ file: "libc.so.6", versions: ["GLIBC_2.17", "GLIBC_2.39"] }],
    });
    expect(() => assertLinuxSidecarGlibcCompatibility(strippedBad)).toThrow(/GLIBC_2\.39/);
  });

  it("handles non-ELF and truncated buffers safely without throwing in inspect", () => {
    const nonElf = inspectLinuxElfSymbolVersions(Buffer.from("not an elf binary"));
    expect(nonElf.isElf64).toBe(false);
    expect(nonElf.maxGlibcVersion).toBeNull();
    expect(() => assertLinuxSidecarGlibcCompatibility(Buffer.from("nope"))).toThrow(
      /Expected an ELF64 Linux binary/,
    );
  });

  const podmanConn = process.env["OA_TEST_PODMAN_CONN"]?.trim();
  it.skipIf(!podmanConn)(
    "verifies real Linux binaries compiled on Ubuntu 24.04 (glibc 2.39) via Podman",
    () => {
      const repoRoot = path.resolve(import.meta.dirname, "../../../../..");
      const shimPath = path.join(repoRoot, "runtime/local/linux-glibc-compat.c");
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-elf-podman-"));
      try {
        const authPath = path.join(tmpDir, "auth.json");
        fs.writeFileSync(authPath, "{}\n", "utf8");
        const localShimPath = path.join(tmpDir, "linux-glibc-compat.c");
        fs.copyFileSync(shimPath, localShimPath);
        const probeSrc = path.join(tmpDir, "probe.c");
        fs.writeFileSync(
          probeSrc,
          [
            "#define _GNU_SOURCE 1",
            "#include <math.h>",
            "#include <stdint.h>",
            "#include <stdio.h>",
            "#include <stdlib.h>",
            "int main(int argc, char **argv) {",
            "  const char *s = argc > 1 ? argv[1] : \"42 7.5\";",
            "  long a = strtol(s, NULL, 10);",
            "  unsigned long long u = strtoull(\"123\", NULL, 10);",
            "  int x = 0; double y = 0.0;",
            "  sscanf(s, \"%d %lf\", &x, &y);",
            "  double m = fmod(y, 2.0) + (double)fmodf((float)y, 2.0f) + hypot(3.0, 4.0);",
            "  uint32_t r = arc4random();",
            "  printf(\"ok a=%ld u=%llu x=%d m=%.1f r=%u\\n\", a, u, x, m, r != 0 ? 1u : 1u);",
            "  return (a == 42 && u == 123 && x == 42 && m > 6.4) ? 0 : 1;",
            "}",
          ].join("\n"),
        );

        execFileSync(
          "podman",
          [
            "-c",
            podmanConn!,
            "run",
            "--rm",
            "-v",
            `${tmpDir}:/work`,
            "docker.io/library/ubuntu:24.04",
            "bash",
            "-lc",
            [
              "set -euo pipefail",
              "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq gcc libc6-dev >/dev/null",
              "gcc -O2 -D_GNU_SOURCE /work/probe.c -lm -o /work/probe-unshimmed",
              "gcc -std=gnu17 -U_GNU_SOURCE -O2 -Wall -Wextra -Werror -c /work/linux-glibc-compat.c -o /work/compat.o",
              "gcc -O2 -D_GNU_SOURCE /work/probe.c /work/compat.o -Wl,--wrap=fmod -Wl,--wrap=fmodf -Wl,--wrap=hypot -Wl,--wrap=hypotf -lm -o /work/probe-shimmed",
            ].join(" && "),
          ],
          {
            timeout: 120_000,
            stdio: "pipe",
            env: { ...process.env, REGISTRY_AUTH_FILE: authPath },
          },
        );

        const unshimmedBuf = fs.readFileSync(path.join(tmpDir, "probe-unshimmed"));
        const shimmedBuf = fs.readFileSync(path.join(tmpDir, "probe-shimmed"));

        expect(() =>
          assertLinuxSidecarGlibcCompatibility(unshimmedBuf, { maxGlibc: "2.34" }),
        ).toThrow(/GLIBC_2\.3[5-9]/);

        const shimmedReport = assertLinuxSidecarGlibcCompatibility(shimmedBuf, {
          maxGlibc: "2.34",
          allowLibstdcxxDynamic: false,
        });
        expect(compareDotVersions(shimmedReport.maxGlibcVersion ?? "0.0", "2.34")).toBeLessThanOrEqual(
          0,
        );
        expect(shimmedReport.undefinedIsoc23Symbols).toEqual([]);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    150_000,
  );
});
