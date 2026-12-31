import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalBridgeCandidateRoute } from "@openagentsinc/app-contracts";
import { PAIRING_ALPHABET, type PersistedBridgeIdentity } from "./types.ts";

export function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function computeFingerprint(rawPub32: Uint8Array): string {
  const digest = crypto.createHash("sha256").update(rawPub32).digest();
  return Array.from(digest.subarray(0, 16))
    .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
    .join(":");
}

export function generatePairingCode(): string {
  const bytes = crypto.randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += PAIRING_ALPHABET[bytes[i]! % PAIRING_ALPHABET.length]!;
  }
  return out;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function writeJson0600(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Ignore secondary cleanup failure.
    }
  }
}

export interface LoadedBridgeIdentity {
  readonly serverId: string;
  readonly privateKey: crypto.KeyObject;
  readonly publicKeyBase64Url: string;
  readonly fingerprint: string;
}

export function loadOrCreateIdentity(filePath?: string): LoadedBridgeIdentity {
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(filePath, "utf8"),
      ) as Partial<PersistedBridgeIdentity>;
      if (
        parsed.serverId &&
        parsed.privateKeyPem &&
        parsed.publicKeyBase64Url &&
        parsed.fingerprint
      ) {
        const privateKey = crypto.createPrivateKey(parsed.privateKeyPem);
        return {
          serverId: parsed.serverId,
          privateKey,
          publicKeyBase64Url: parsed.publicKeyBase64Url,
          fingerprint: parsed.fingerprint,
        };
      }
    } catch {
      // Regenerate below if corrupted.
    }
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const rawPub32 = spkiDer.subarray(spkiDer.length - 32);
  const publicKeyBase64Url = toBase64Url(rawPub32);
  const fingerprint = computeFingerprint(rawPub32);
  const serverId = `oa_desk_${crypto.randomBytes(8).toString("hex")}`;

  if (filePath) {
    const payload: PersistedBridgeIdentity = {
      serverId,
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      publicKeyBase64Url,
      fingerprint,
    };
    writeJson0600(filePath, payload);
  }

  return { serverId, privateKey, publicKeyBase64Url, fingerprint };
}

function classifyIpv4(ip: string): "lan" | "tailscale" | null {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  if (a === 192 && b === 168) return "lan";
  return null;
}

/**
 * Discovers this host's Tailscale MagicDNS hostname (e.g. `macbook-pro-m5.tailaeab8f.ts.net`)
 * so paired iPhones on cellular can reach Desktop over Tailscale without violating iOS ATS.
 */
export async function discoverTailscaleDnsName(): Promise<string | null> {
  const binaries =
    process.platform === "darwin"
      ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "tailscale"]
      : ["tailscale"];

  for (const bin of binaries) {
    if (bin.startsWith("/") && !fs.existsSync(bin)) continue;
    const dnsName = await new Promise<string | null>((resolve) => {
      execFile(bin, ["status", "--json"], { timeout: 1800 }, (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout)) as {
            BackendState?: string;
            Self?: { DNSName?: string; Online?: boolean };
          };
          if (parsed.BackendState && parsed.BackendState !== "Running") {
            resolve(null);
            return;
          }
          const raw = parsed.Self?.DNSName?.trim().replace(/\.$/, "");
          resolve(raw && raw.includes(".") ? raw.toLowerCase() : null);
        } catch {
          resolve(null);
        }
      });
    });
    if (dnsName) return dnsName;
  }
  return null;
}

export function discoverCandidateRoutes(
  port: number,
  tailscaleDnsName: string | null,
  tunnelPublicUrl: string | null,
): {
  readonly loopbackUrl: string;
  readonly lanUrl: string | null;
  readonly tailscaleUrl: string | null;
  readonly tunnelUrl: string | null;
  readonly candidateUrls: readonly LocalBridgeCandidateRoute[];
} {
  const loopbackUrl = `http://127.0.0.1:${port}`;
  const candidates: LocalBridgeCandidateRoute[] = [];
  const seen = new Set<string>();
  const pushUnique = (kind: LocalBridgeCandidateRoute["kind"], url: string) => {
    const clean = url.replace(/\/+$/, "");
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    candidates.push({ kind, url: clean });
  };

  let firstLan: string | null = null;
  let firstTailscaleIp: string | null = null;

  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.internal || entry.family !== "IPv4") continue;
        const kind = classifyIpv4(entry.address);
        if (!kind) continue;
        const url = `http://${entry.address}:${port}`;
        if (kind === "lan") {
          pushUnique("lan", url);
          if (!firstLan) firstLan = url;
        } else if (kind === "tailscale" && !firstTailscaleIp) {
          firstTailscaleIp = url;
        }
      }
    }
  } catch {
    // Ignore interface lookup failures.
  }

  const tailscaleDnsUrl = tailscaleDnsName ? `http://${tailscaleDnsName}:${port}` : null;
  const tailscaleUrl = tailscaleDnsUrl ?? firstTailscaleIp;
  if (tailscaleDnsUrl) {
    pushUnique("tailscale", tailscaleDnsUrl);
  }
  if (firstTailscaleIp) {
    pushUnique("tailscale", firstTailscaleIp);
  }

  const cleanTunnelUrl = tunnelPublicUrl ? tunnelPublicUrl.replace(/\/+$/, "") : null;
  if (cleanTunnelUrl) {
    pushUnique("public", cleanTunnelUrl);
  }

  pushUnique("loopback", loopbackUrl);

  return {
    loopbackUrl,
    lanUrl: firstLan,
    tailscaleUrl,
    tunnelUrl: cleanTunnelUrl,
    candidateUrls: candidates,
  };
}
