import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RemoteTunnelState } from "@openagentsinc/app-contracts";
import {
  create as createOpenTunnelClient,
  type OpenTunnelConnection,
  type OpenTunnelIdentity,
  type OpenTunnelPendingIdentity,
  type OpenTunnelPromiseClient,
  type OpenTunnelStorage,
  type OpenTunnelStoredTunnel,
} from "@opentunnel/client";

const PROFILE_NAME = "openagents-desktop";
const PROFILE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const ROUTE_HEX_PATTERN = /^[a-f0-9]{16}$/;

interface PersistedRemoteTunnelConfig {
  readonly enabled: boolean;
  readonly routeLabel: string;
}

function assertValidProfile(profile: string): string {
  if (!PROFILE_PATTERN.test(profile)) {
    throw new Error(`Invalid OpenTunnel profile name: ${profile}`);
  }
  return profile;
}

/**
 * Atomic, `0600`-hardened file storage for OpenTunnel credentials (`OT-15` fix):
 * - Enforces strict profile regex (`^[a-z0-9][a-z0-9_-]{0,62}$`) to block path traversal.
 * - Writes `<file>.tmp.<pid>.<rand>` with `0600` + `fchmod` + `fsync` + `rename`,
 *   writing `tunnel.json` strictly last so readers never observe half-written PEMs.
 */
function writeFileAtomic0600(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  const fd = fs.openSync(tmpPath, "w", 0o600);
  try {
    fs.writeFileSync(fd, content, { encoding: "utf8" });
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

function readOptionalUtf8(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function createHardenedOpenTunnelStorage(baseDir: string): OpenTunnelStorage {
  const root = path.resolve(baseDir);

  const profileDir = (profile: string): string => {
    const safe = assertValidProfile(profile);
    const resolved = path.resolve(root, safe);
    if (!resolved.startsWith(`${root}${path.sep}`)) {
      throw new Error(`OpenTunnel profile escaped root directory: ${profile}`);
    }
    return resolved;
  };

  const load = async (profile: string): Promise<OpenTunnelIdentity | undefined> => {
    const dir = profileDir(profile);
    const metaRaw = readOptionalUtf8(path.join(dir, "tunnel.json"));
    if (!metaRaw) return undefined;
    try {
      const meta = JSON.parse(metaRaw) as {
        id?: string;
        hostname?: string;
        certificateExpiry?: string;
      };
      const token = readOptionalUtf8(path.join(dir, "token"))?.trim();
      const privateKey = readOptionalUtf8(path.join(dir, "private-key.pem"));
      const certificate = readOptionalUtf8(path.join(dir, "certificate.pem"));
      const chain = readOptionalUtf8(path.join(dir, "chain.pem")) ?? "";
      if (!meta.id || !meta.hostname || !meta.certificateExpiry || !token || !privateKey || !certificate) {
        return undefined;
      }
      const expiry = new Date(meta.certificateExpiry);
      if (Number.isNaN(expiry.getTime())) return undefined;
      return {
        id: meta.id,
        hostname: meta.hostname,
        token,
        privateKey,
        certificate,
        chain,
        certificateExpiry: expiry,
      };
    } catch {
      return undefined;
    }
  };

  return {
    async profiles(): Promise<ReadonlyArray<string>> {
      if (!fs.existsSync(root)) return [];
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && PROFILE_PATTERN.test(d.name))
        .map((d) => d.name);
    },
    load,
    async save(profile: string, tunnel: OpenTunnelIdentity): Promise<void> {
      const dir = profileDir(profile);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // Ignore non-POSIX chmod errors.
      }
      writeFileAtomic0600(path.join(dir, "private-key.pem"), tunnel.privateKey);
      writeFileAtomic0600(path.join(dir, "certificate.pem"), tunnel.certificate);
      writeFileAtomic0600(path.join(dir, "chain.pem"), tunnel.chain);
      writeFileAtomic0600(path.join(dir, "token"), `${tunnel.token}\n`);
      // Write tunnel.json strictly last as the atomic commit marker.
      writeFileAtomic0600(
        path.join(dir, "tunnel.json"),
        JSON.stringify(
          {
            id: tunnel.id,
            hostname: tunnel.hostname,
            certificateExpiry: tunnel.certificateExpiry.toISOString(),
          },
          null,
          2,
        ),
      );
      try {
        fs.rmSync(path.join(dir, "pending.json"), { force: true });
      } catch {
        // Ignore missing pending file.
      }
    },
    async loadPending(profile: string): Promise<OpenTunnelPendingIdentity | undefined> {
      const dir = profileDir(profile);
      const raw = readOptionalUtf8(path.join(dir, "pending.json"));
      if (!raw) return undefined;
      try {
        const parsed = JSON.parse(raw) as Partial<OpenTunnelPendingIdentity>;
        if (!parsed.id || !parsed.hostname || !parsed.token || !parsed.privateKey || !parsed.csr) {
          return undefined;
        }
        return {
          id: parsed.id,
          hostname: parsed.hostname,
          token: parsed.token,
          privateKey: parsed.privateKey,
          csr: parsed.csr,
        };
      } catch {
        return undefined;
      }
    },
    async savePending(profile: string, pending: OpenTunnelPendingIdentity): Promise<void> {
      const dir = profileDir(profile);
      writeFileAtomic0600(path.join(dir, "pending.json"), JSON.stringify(pending, null, 2));
    },
    async remove(profile: string): Promise<void> {
      const dir = profileDir(profile);
      fs.rmSync(dir, { recursive: true, force: true });
    },
    async list(): Promise<ReadonlyArray<OpenTunnelStoredTunnel>> {
      const names = await this.profiles();
      const out: OpenTunnelStoredTunnel[] = [];
      for (const name of names) {
        const tunnel = await load(name);
        if (tunnel) out.push({ profile: name, tunnel });
      }
      return out;
    },
  };
}

function loadOrCreateConfig(configPath: string): PersistedRemoteTunnelConfig {
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Partial<PersistedRemoteTunnelConfig>;
      const routeLabel =
        typeof parsed.routeLabel === "string" && ROUTE_HEX_PATTERN.test(parsed.routeLabel)
          ? parsed.routeLabel
          : crypto.randomBytes(8).toString("hex");
      return {
        enabled: parsed.enabled === true,
        routeLabel,
      };
    }
  } catch {
    // Recreate clean config below.
  }
  const initial: PersistedRemoteTunnelConfig = {
    enabled: false,
    routeLabel: crypto.randomBytes(8).toString("hex"),
  };
  try {
    writeFileAtomic0600(configPath, JSON.stringify(initial, null, 2));
  } catch {
    // Ignore persistence failure on read-only paths.
  }
  return initial;
}

/**
 * Supervises an opt-in blind-TLS OpenTunnel (`https://<16-hex>.<id>.opentunnel.xyz`)
 * forwarding directly into Desktop's local bridge port (`127.0.0.1:<port>`).
 *
 * - Private P-256 key is generated locally and never leaves `userData/opentunnel/`.
 * - Uses a 64-bit CT-private 16-hex subdomain route so the active endpoint never
 *   appears in public Certificate Transparency logs.
 * - Runs alongside LAN and Tailscale routes so Mobile races LAN -> Tailscale -> OpenTunnel.
 */
export class DesktopOpenTunnelManager {
  readonly #configPath: string;
  readonly #storageDir: string;
  readonly #onStateChange?: (state: RemoteTunnelState) => void;

  #config: PersistedRemoteTunnelConfig;
  #client: OpenTunnelPromiseClient | null = null;
  #connection: OpenTunnelConnection | null = null;
  #abortController: AbortController | null = null;
  #targetPort = 0;
  #state: RemoteTunnelState;

  constructor(options: {
    readonly configPath: string;
    readonly storageDir: string;
    readonly onStateChange?: (state: RemoteTunnelState) => void;
  }) {
    this.#configPath = options.configPath;
    this.#storageDir = options.storageDir;
    this.#onStateChange = options.onStateChange;
    this.#config = loadOrCreateConfig(this.#configPath);
    this.#state = {
      enabled: this.#config.enabled,
      status: "disabled",
      publicUrl: null,
      routeLabel: this.#config.routeLabel,
    };
  }

  getState(): RemoteTunnelState {
    return this.#state;
  }

  getPublicUrl(): string | null {
    return this.#state.status === "connected" ? this.#state.publicUrl : null;
  }

  #setState(next: RemoteTunnelState): void {
    this.#state = next;
    this.#onStateChange?.(next);
  }

  #saveConfig(next: PersistedRemoteTunnelConfig): void {
    this.#config = next;
    try {
      writeFileAtomic0600(this.#configPath, JSON.stringify(next, null, 2));
    } catch {
      // Ignore persistence failures.
    }
  }

  async startIfEnabled(targetPort: number): Promise<RemoteTunnelState> {
    this.#targetPort = targetPort;
    if (!this.#config.enabled) {
      return this.#state;
    }
    return this.enable(targetPort);
  }

  async enable(targetPort: number): Promise<RemoteTunnelState> {
    this.#targetPort = targetPort;
    this.#saveConfig({ ...this.#config, enabled: true });

    if (this.#connection && this.#state.status === "connected") {
      try {
        await this.#connection.setRoutes({
          [this.#config.routeLabel]: `127.0.0.1:${targetPort}`,
        });
        return this.#state;
      } catch {
        // Fall through to full reconnect.
      }
    }

    await this.#teardownConnection();

    const controller = new AbortController();
    this.#abortController = controller;
    this.#setState({
      enabled: true,
      status: "provisioning",
      stage: "connecting",
      publicUrl: null,
      routeLabel: this.#config.routeLabel,
    });

    try {
      const store = createHardenedOpenTunnelStorage(this.#storageDir);
      const client = createOpenTunnelClient({ store });
      this.#client = client;

      await client.tunnel.ensure({
        profile: PROFILE_NAME,
        onProgress: (stage) => {
          if (this.#abortController !== controller) return;
          this.#setState({
            enabled: true,
            status: "provisioning",
            stage,
            publicUrl: null,
            routeLabel: this.#config.routeLabel,
          });
        },
      });

      if (this.#abortController !== controller || controller.signal.aborted) {
        return this.#state;
      }

      const conn = await client.tunnel.connect({
        profile: PROFILE_NAME,
        routes: {
          [this.#config.routeLabel]: `127.0.0.1:${targetPort}`,
        },
        signal: controller.signal,
      });

      if (this.#abortController !== controller) {
        await conn.close().catch(() => {});
        return this.#state;
      }

      this.#connection = conn;
      const publicUrl = conn.urls[this.#config.routeLabel] ?? null;
      this.#setState({
        enabled: true,
        status: publicUrl ? "connected" : "error",
        stage: "ready",
        publicUrl,
        routeLabel: this.#config.routeLabel,
        ...(publicUrl ? {} : { error: "OpenTunnel connected without a route URL." }),
      });

      void this.#watchEvents(conn, controller);
      return this.#state;
    } catch (err) {
      if (this.#abortController !== controller) {
        return this.#state;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.#setState({
        enabled: true,
        status: "error",
        publicUrl: null,
        routeLabel: this.#config.routeLabel,
        error: message,
      });
      return this.#state;
    }
  }

  async disable(): Promise<RemoteTunnelState> {
    this.#saveConfig({ ...this.#config, enabled: false });
    await this.#teardownConnection();
    this.#setState({
      enabled: false,
      status: "disabled",
      publicUrl: null,
      routeLabel: this.#config.routeLabel,
    });
    return this.#state;
  }

  async stop(): Promise<void> {
    await this.#teardownConnection();
  }

  async #teardownConnection(): Promise<void> {
    const ac = this.#abortController;
    this.#abortController = null;
    if (ac) {
      try {
        ac.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    const conn = this.#connection;
    this.#connection = null;
    if (conn) {
      await conn.close().catch(() => {});
    }
    const client = this.#client;
    this.#client = null;
    if (client) {
      await client.dispose().catch(() => {});
    }
  }

  async #watchEvents(conn: OpenTunnelConnection, controller: AbortController): Promise<void> {
    try {
      for await (const ev of conn.events) {
        if (this.#abortController !== controller) break;
        if (ev.type === "connected") {
          const publicUrl = conn.urls[this.#config.routeLabel] ?? this.#state.publicUrl;
          this.#setState({
            enabled: true,
            status: "connected",
            stage: "ready",
            publicUrl,
            routeLabel: this.#config.routeLabel,
          });
        } else if (ev.type === "reconnecting" || ev.type === "disconnected") {
          this.#setState({
            enabled: true,
            status: "provisioning",
            stage: ev.type,
            publicUrl: this.#state.publicUrl,
            routeLabel: this.#config.routeLabel,
          });
        } else if (ev.type === "route-conflict") {
          // Rotate CT-private route label cleanly if another process claimed it.
          const nextRoute = crypto.randomBytes(8).toString("hex");
          this.#saveConfig({ ...this.#config, routeLabel: nextRoute });
          if (this.#targetPort > 0) {
            await conn.setRoutes({ [nextRoute]: `127.0.0.1:${this.#targetPort}` }).catch(() => {});
          }
        }
      }
    } catch {
      // Closed or aborted.
    }
  }
}
