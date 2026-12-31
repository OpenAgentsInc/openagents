import { describe, expect, it, vi } from "vitest";
import {
  classifyIpAddress,
  isPrivateOrReservedIp,
  parseCanonicalIpv4,
  parseIpv6,
  parseObfuscatedIpv4,
  validateExternalFetchUrl,
  validateExternalUrl,
  type DnsLookupFn,
} from "./urlGuard.ts";

describe("IP parsing & classification", () => {
  it("parses canonical IPv4 and rejects leading-zero octal", () => {
    expect(parseCanonicalIpv4("127.0.0.1")).toBe(0x7f000001);
    expect(parseCanonicalIpv4("0.0.0.0")).toBe(0);
    expect(parseCanonicalIpv4("255.255.255.255")).toBe(0xffffffff);
    expect(parseCanonicalIpv4("0177.0.0.1")).toBeNull();
    expect(parseCanonicalIpv4("127.00.0.1")).toBeNull();
    expect(parseCanonicalIpv4("256.0.0.1")).toBeNull();
    expect(parseCanonicalIpv4("127.1")).toBeNull();
  });

  it("parses obfuscated IPv4 literals (hex, octal, integer, short form)", () => {
    expect(parseObfuscatedIpv4("0x7f000001")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("2130706433")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("0177.0.0.1")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("017700000001")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("127.1")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("127.0.1")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("0x7f.0.0.1")).toBe(0x7f000001);
    expect(parseObfuscatedIpv4("example.com")).toBeNull();
    expect(parseObfuscatedIpv4("123.example.com")).toBeNull();
  });

  it("parses IPv6 including compressed and IPv4-embedded forms", () => {
    expect(Array.from(parseIpv6("::") ?? [])).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(parseIpv6("::1") ?? [])).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(Array.from(parseIpv6("::ffff:127.0.0.1") ?? [])).toEqual([
      0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001,
    ]);
    expect(Array.from(parseIpv6("[::ffff:7f00:1]") ?? [])).toEqual([
      0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001,
    ]);
    expect(parseIpv6("1::2::3")).toBeNull();
    expect(parseIpv6("::ffff:999.0.0.1")).toBeNull();
    expect(parseIpv6("not-an-ip")).toBeNull();
  });

  it("classifies all private, CGNAT, metadata, multicast, reserved, and public IPv4 ranges", () => {
    expect(classifyIpAddress("0.0.0.0")?.category).toBe("unspecified");
    expect(classifyIpAddress("0.1.2.3")?.category).toBe("unspecified");
    expect(classifyIpAddress("10.0.0.1")?.category).toBe("private");
    expect(classifyIpAddress("10.255.255.254")?.category).toBe("private");
    expect(classifyIpAddress("100.64.0.1")?.category).toBe("cgnat");
    expect(classifyIpAddress("100.127.255.254")?.category).toBe("cgnat");
    expect(classifyIpAddress("100.63.255.255")?.category).toBe("public");
    expect(classifyIpAddress("100.128.0.1")?.category).toBe("public");
    expect(classifyIpAddress("127.0.0.1")?.category).toBe("loopback");
    expect(classifyIpAddress("127.255.255.254")?.category).toBe("loopback");
    expect(classifyIpAddress("169.254.169.254")?.category).toBe("link-local");
    expect(classifyIpAddress("169.254.0.1")?.category).toBe("link-local");
    expect(classifyIpAddress("172.16.0.1")?.category).toBe("private");
    expect(classifyIpAddress("172.31.255.254")?.category).toBe("private");
    expect(classifyIpAddress("172.15.255.255")?.category).toBe("public");
    expect(classifyIpAddress("172.32.0.1")?.category).toBe("public");
    expect(classifyIpAddress("192.168.0.1")?.category).toBe("private");
    expect(classifyIpAddress("224.0.0.1")?.category).toBe("multicast");
    expect(classifyIpAddress("239.255.255.255")?.category).toBe("multicast");
    expect(classifyIpAddress("240.0.0.1")?.category).toBe("reserved");
    expect(classifyIpAddress("255.255.255.255")?.category).toBe("reserved");
    expect(classifyIpAddress("93.184.216.34")?.category).toBe("public");
    expect(classifyIpAddress("1.1.1.1")?.category).toBe("public");
  });

  it("classifies IPv6 private/reserved ranges and IPv4-mapped IPv6 bypasses", () => {
    expect(classifyIpAddress("::")?.category).toBe("unspecified");
    expect(classifyIpAddress("::1")?.category).toBe("loopback");
    expect(classifyIpAddress("fc00::1")?.category).toBe("private");
    expect(classifyIpAddress("fd12:3456:789a::1")?.category).toBe("private");
    expect(classifyIpAddress("fe80::1")?.category).toBe("link-local");
    expect(classifyIpAddress("fe80::1%en0")?.category).toBe("link-local");
    expect(classifyIpAddress("ff02::1")?.category).toBe("multicast");
    expect(classifyIpAddress("2606:2800:220:1:248:1893:25c8:1946")?.category).toBe("public");

    // IPv4-mapped IPv6
    expect(classifyIpAddress("::ffff:127.0.0.1")).toEqual({
      version: 6,
      category: "loopback",
      isIpv4Mapped: true,
    });
    expect(classifyIpAddress("::ffff:7f00:1")).toEqual({
      version: 6,
      category: "loopback",
      isIpv4Mapped: true,
    });
    expect(classifyIpAddress("::ffff:169.254.169.254")).toEqual({
      version: 6,
      category: "link-local",
      isIpv4Mapped: true,
    });
    expect(classifyIpAddress("::ffff:100.64.0.1")).toEqual({
      version: 6,
      category: "cgnat",
      isIpv4Mapped: true,
    });
    expect(classifyIpAddress("::ffff:10.0.0.1")?.category).toBe("private");
    expect(classifyIpAddress("64:ff9b::169.254.169.254")?.category).toBe("link-local");
    expect(classifyIpAddress("2002:7f00:0001::")?.category).toBe("loopback");
  });

  it("evaluates isPrivateOrReservedIp with opt-in flags", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("127.0.0.1", { allowLoopback: true })).toBe(false);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1", { allowLoopback: true })).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1", { allowCgnat: true })).toBe(false);
    expect(isPrivateOrReservedIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.1", { allowPrivateNetwork: true })).toBe(false);
    expect(isPrivateOrReservedIp("169.254.169.254", { allowPrivateNetwork: true })).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
  });
});

describe("validateExternalUrl (synchronous)", () => {
  it("allows valid public HTTPS/HTTP URLs and preserves backward-compatible loopback", () => {
    expect(validateExternalUrl("https://openagents.com/docs")?.hostname).toBe("openagents.com");
    expect(validateExternalUrl("http://openagents.com/docs")?.protocol).toBe("http:");
    expect(validateExternalUrl("http://127.0.0.1:49375/api/info")?.port).toBe("49375");
    expect(validateExternalUrl("http://localhost:5173")?.hostname).toBe("localhost");
    expect(validateExternalUrl("http://[::1]:49375/health")?.port).toBe("49375");
  });

  it("respects allowHttp: false and allowLoopback: false options", () => {
    expect(validateExternalUrl("http://openagents.com/docs", { allowHttp: false })).toBeNull();
    expect(validateExternalUrl("https://openagents.com/docs", { allowHttp: false })?.hostname).toBe(
      "openagents.com",
    );
    expect(
      validateExternalUrl("http://127.0.0.1:49375/api/info", { allowLoopback: false }),
    ).toBeNull();
    expect(validateExternalUrl("http://localhost:3000", { allowLoopback: false })).toBeNull();
    expect(validateExternalUrl("http://[::1]:3000", { allowLoopback: false })).toBeNull();
  });

  it("strictly blocks unsafe schemes, credentials, control chars, and malformed inputs", () => {
    const blocked = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "smb://evil.local/share",
      "ftp://example.com/file.txt",
      "ssh://user@example.com",
      "blob:https://openagents.com/1234",
      "https://user:pass@openagents.com/",
      "https://user@openagents.com/",
      "https://openagents.com/\r\nX-Injected: 1",
      "https://openagents.com/\tfoo",
      "https://openagents.com/\0foo",
      "",
      "   ",
      `https://openagents.com/${"a".repeat(5000)}`,
    ];

    for (const url of blocked) {
      expect(validateExternalUrl(url), `expected blocked: ${url}`).toBeNull();
    }

    expect(
      validateExternalUrl("https://user:pass@openagents.com/", { allowCredentials: true })
        ?.username,
    ).toBe("user");
  });

  it("blocks private, CGNAT, cloud metadata, multicast, reserved, IPv4-mapped IPv6, and obfuscated IPs", () => {
    const blocked = [
      // Private & reserved IPv4
      "http://0.0.0.0/",
      "http://0.1.2.3/",
      "http://10.0.0.1/",
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://169.254.169.254/latest/meta-data/",
      "http://172.16.0.1/",
      "http://172.31.255.254/",
      "http://192.168.1.1/",
      "http://224.0.0.1/",
      "http://240.0.0.1/",
      "http://255.255.255.255/",
      // Private & reserved IPv6
      "http://[::]/",
      "http://[fc00::1]/",
      "http://[fd00::1]/",
      "http://[fe80::1]/",
      "http://[ff02::1]/",
      // IPv4-mapped IPv6 bypasses
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://[::ffff:a9fe:a9fe]/",
      "http://[::ffff:100.64.0.1]/",
      "http://[::ffff:6440:1]/",
      "http://[::ffff:10.0.0.1]/",
      "http://[::ffff:192.168.1.1]/",
      // Obfuscated IPv4 literals
      "http://0x7f000001/",
      "http://2130706433/",
      "http://0177.0.0.1/",
      "http://017700000001/",
      "http://127.1/",
      "http://127.0.1/",
      "http://0x7f.0.0.1/",
      "http://0xa9fea9fe/",
      // Cloud metadata & local hostnames
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://printer.local/",
    ];

    for (const url of blocked) {
      expect(validateExternalUrl(url), `expected blocked: ${url}`).toBeNull();
    }

    // Explicit opt-in for Tailscale CGNAT works when requested.
    expect(
      validateExternalUrl("https://100.64.0.1:49375/api/info", { allowCgnat: true })?.hostname,
    ).toBe("100.64.0.1");
  });

  it("is crash-safe on non-string inputs", () => {
    expect(validateExternalUrl(null as unknown as string)).toBeNull();
    expect(validateExternalUrl(undefined as unknown as string)).toBeNull();
    expect(validateExternalUrl(12345 as unknown as string)).toBeNull();
  });
});

describe("validateExternalFetchUrl (async with DNS verification)", () => {
  it("allows URLs whose A and AAAA records all resolve to public IPs", async () => {
    const lookup: DnsLookupFn = vi.fn(async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ]);

    const res = await validateExternalFetchUrl("https://example.com/api", { lookup });
    expect(res?.hostname).toBe("example.com");
    expect(lookup).toHaveBeenCalledWith("example.com", { all: true, verbatim: true });
  });

  it("blocks loopback by default without even performing DNS lookup", async () => {
    const lookup = vi.fn<DnsLookupFn>();
    expect(await validateExternalFetchUrl("http://127.0.0.1:49375/api/info", { lookup })).toBeNull();
    expect(await validateExternalFetchUrl("http://localhost:3000/", { lookup })).toBeNull();
    expect(await validateExternalFetchUrl("http://[::1]:3000/", { lookup })).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("allows public IP literals directly without DNS lookup", async () => {
    const lookup = vi.fn<DnsLookupFn>();
    const res = await validateExternalFetchUrl("https://93.184.216.34/data", { lookup });
    expect(res?.hostname).toBe("93.184.216.34");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects DNS rebinding to loopback, private, CGNAT, metadata, or IPv4-mapped IPv6", async () => {
    const maliciousAddresses = [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.10",
      "192.168.1.50",
      "100.64.0.12",
      "169.254.169.254",
      "0.0.0.0",
      "224.0.0.1",
      "240.0.0.1",
      "::1",
      "::",
      "fc00::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:100.64.0.1",
    ];

    for (const addr of maliciousAddresses) {
      const lookup: DnsLookupFn = vi.fn(async () => [
        { address: "93.184.216.34", family: 4 },
        { address: addr, family: addr.includes(":") ? 6 : 4 },
      ]);
      const res = await validateExternalFetchUrl("https://rebind.attacker.example/hook", {
        lookup,
      });
      expect(res, `expected DNS record ${addr} to be rejected`).toBeNull();
    }
  });

  it("allows Tailscale MagicDNS hostname resolving to CGNAT only when allowCgnat: true", async () => {
    const lookup: DnsLookupFn = vi.fn(async () => [{ address: "100.100.10.2", family: 4 }]);

    expect(
      await validateExternalFetchUrl("https://macbook.tail1234.ts.net:49375/api/health", {
        lookup,
      }),
    ).toBeNull();

    const allowed = await validateExternalFetchUrl(
      "https://macbook.tail1234.ts.net:49375/api/health",
      { lookup, allowCgnat: true },
    );
    expect(allowed?.hostname).toBe("macbook.tail1234.ts.net");
  });

  it("fails closed on DNS errors or empty DNS responses", async () => {
    const failingLookup: DnsLookupFn = vi.fn(async () => {
      throw new Error("ENOTFOUND");
    });
    const emptyLookup: DnsLookupFn = vi.fn(async () => []);

    expect(
      await validateExternalFetchUrl("https://missing.example.com", { lookup: failingLookup }),
    ).toBeNull();
    expect(
      await validateExternalFetchUrl("https://empty.example.com", { lookup: emptyLookup }),
    ).toBeNull();
  });
});
