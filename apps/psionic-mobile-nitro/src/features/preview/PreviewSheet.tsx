import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  registerView,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  viewPropsSetters,
  type SharedViewProps,
  type TextInputRef,
} from "nitro-ui-renderer";
import { WebView, type WebViewSource } from "psi-uikit";
import { hostLink } from "../../runtime/hostLink.ts";
import { activeHostIdAtom, pairedHostsAtom } from "../../state/atoms.ts";
import {
  activeSessionIdAtom,
  PREVIEW_HOST_ID,
  PREVIEW_SESSION_ID,
  previewModeAtom,
} from "../../state/workbenchAtoms.ts";

export interface NativeWebViewProps extends SharedViewProps {
  source?: WebViewSource;
  allowedURLs?: string[];
  opensLinksExternally?: boolean;
  javaScriptEnabled?: boolean;
  ephemeral?: boolean;
  nested?: boolean;
  scrollEnabled?: boolean;
  injectedScript?: string;
  mediaPlaybackRequiresUserAction?: boolean;
  onMessage?: (data: string) => void;
  onLoadEnd?: (url: string) => void;
  onLoadError?: (status: number, description: string) => void;
  onTerminate?: () => void;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    PsiWebView: { view: WebView; props: NativeWebViewProps };
  }
}

/**
 * Hardened `WKWebView` / Android `WebView` registered directly on `nitro-ui-renderer`.
 * Top-frame navigation is pinned to `allowedURLs` (`https://` or safe `data:text/html`),
 * ephemeral storage is enabled by default, and external links stay blocked unless opted in.
 */
export const NativeWebView = registerView("PsiWebView", () => new WebView(), {
  ...viewPropsSetters,
  allowedURLs: (view, value) => {
    view.allowedURLs = value ?? [];
  },
  opensLinksExternally: (view, value) => {
    view.opensLinksExternally = value ?? false;
  },
  javaScriptEnabled: (view, value) => {
    view.javaScriptEnabled = value ?? true;
  },
  ephemeral: (view, value) => {
    view.ephemeral = value ?? true;
  },
  nested: (view, value) => {
    view.nested = value ?? false;
  },
  scrollEnabled: (view, value) => {
    view.scrollEnabled = value ?? true;
  },
  injectedScript: (view, value) => {
    view.injectedScript = value ?? "";
  },
  mediaPlaybackRequiresUserAction: (view, value) => {
    view.mediaPlaybackRequiresUserAction = value ?? true;
  },
  onMessage: (view, value) => {
    view.setOnMessage(value);
  },
  onLoadEnd: (view, value) => {
    view.setOnLoadEnd(value);
  },
  onLoadError: (view, value) => {
    view.setOnLoadError(value);
  },
  onTerminate: (view, value) => {
    view.setOnTerminate(value);
  },
  source: (view, value) => {
    view.source = value;
  },
});

/** Common user dev-server ports exposed as 1-tap preset pills. */
export const PREVIEW_PORT_PRESETS: ReadonlyArray<number> = [3000, 5173, 4321, 8000];

/**
 * Sensitive system, SSH, HTTP/TLS, proxy, Docker, database, debugger, and local daemon ports
 * explicitly blocked from Preview `:port` ticket minting.
 */
export const BLOCKED_PREVIEW_PORTS: ReadonlySet<number> = new Set([
  22, 80, 443, 1080, 2375, 2376, 3306, 5432, 6379, 8081, 8082, 9222, 27017, 50328,
]);

export type PreviewPortValidationResult =
  | { readonly ok: true; readonly port: number }
  | { readonly ok: false; readonly reason: string };

/**
 * Strict port allowlist validation for authenticated `Preview :port`.
 *
 * Permits ONLY unprivileged user dev server ports `1024..65535` while explicitly blocking
 * sensitive system, database, debugger, daemon, and proxy ports (`BLOCKED_PREVIEW_PORTS`).
 */
export function validatePreviewPort(portStr: string): PreviewPortValidationResult {
  const trimmed = portStr.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    return {
      ok: false,
      reason: "Enter a numeric dev server port between 1024 and 65535.",
    };
  }
  const port = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      reason: "Port must be an integer between 1024 and 65535.",
    };
  }
  if (BLOCKED_PREVIEW_PORTS.has(port)) {
    return {
      ok: false,
      reason: `Port ${port} is explicitly blocked (system, database, debugger, daemon, or proxy port).`,
    };
  }
  if (port < 1024) {
    return {
      ok: false,
      reason: `Port ${port} is a privileged port (< 1024). Only user dev server ports 1024–65535 are allowed.`,
    };
  }
  return { ok: true, port };
}

/**
 * Extracts a normalized `https://host[:port]` origin from a minted preview ticket URL.
 * Rejects cleartext `http://`, `file://`, `javascript:`, userinfo `@`, and malformed URLs.
 */
function extractHttpsOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!/^https:\/\//i.test(trimmed)) return null;
  const afterScheme = trimmed.slice(8);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.length === 0 || authority.includes("@")) return null;

  const match = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(authority);
  if (!match) return null;
  const host = match[1]!.toLowerCase();
  const portStr = match[2];
  if (portStr !== undefined) {
    const portNum = Number.parseInt(portStr, 10);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
    return portNum === 443 ? `https://${host}` : `https://${host}:${portNum}`;
  }
  return `https://${host}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildPreviewStatusDataUrl(params: {
  readonly port: number;
  readonly sessionId: string;
  readonly modeLabel: string;
  readonly note?: string;
}): string {
  const safeSession = escapeHtml(params.sessionId);
  const safeMode = escapeHtml(params.modeLabel);
  const safeNote = params.note ? escapeHtml(params.note) : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: #000000;
    color: #e2e8f0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
  }
  .wrap { padding: 18px; display: flex; flex-direction: column; gap: 12px; }
  .card {
    background: #0b0d10;
    border: 1px solid #1e242d;
    border-radius: 12px;
    padding: 14px;
  }
  .badge {
    display: inline-block;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #34d399;
    background: #0a2821;
    border: 1px solid #34d399;
    border-radius: 999px;
    padding: 3px 9px;
    margin-bottom: 10px;
  }
  h1 { margin: 0 0 6px 0; font-size: 16px; color: #f8fafc; }
  p { margin: 0 0 8px 0; font-size: 13px; line-height: 1.45; color: #94a3b8; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: #22d3ee;
    background: #0e1a24;
    border: 1px solid #1f3b4d;
    border-radius: 6px;
    padding: 1px 5px;
  }
  ul { margin: 6px 0 0 0; padding-left: 18px; font-size: 12px; color: #cbd5e1; line-height: 1.6; }
  .note {
    background: #271e08;
    border: 1px solid #fbbf24;
    color: #fde68a;
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 12px;
  }
</style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="badge">${safeMode}</div>
      <h1>Authenticated Preview :${params.port}</h1>
      <p>Live hardened <code>PsiWebView</code> sandbox ready. Pair a Psionic daemon on the <strong>Hosts</strong> tab to stream port <code>:${params.port}</code> over a short-lived signed ticket.</p>
      <ul>
        <li><strong>Port allowlist verified</strong>: <code>:${params.port}</code> is inside <code>1024–65535</code> and not a blocked system/DB/debugger/proxy port.</li>
        <li><strong>Signed ticket mint</strong>: <code>POST /api/session/${safeSession}/preview-ticket</code> with <code>{ port: ${params.port} }</code>.</li>
        <li><strong>Origin pinning</strong>: <code>allowedURLs</code> restricts top-frame navigation strictly to the minted <code>https://</code> origin.</li>
        <li><strong>Zero SOCKS5</strong>: No local loopback proxy or arbitrary host pivot is ever opened.</li>
        <li><strong>Ephemeral session</strong>: Cookies, storage, and cache are discarded when the sheet closes.</li>
      </ul>
    </div>
    ${safeNote.length > 0 ? `<div class="note">${safeNote}</div>` : ""}
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

interface PreviewTicketResponse {
  readonly url?: string;
  readonly previewUrl?: string;
  readonly expiresAt?: string;
}

interface PresetPillProps {
  readonly port: number;
  readonly selected: boolean;
  readonly onSelect: (port: number) => void;
}

function PresetPill({ port, selected, onSelect }: PresetPillProps) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onSelect(port);
    return [tap];
  }, [onSelect, port]);

  return (
    <View
      layout={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderWidth: 1,
      }}
      style={{
        background: selected ? "#0E2936" : "#12161D",
        borderColor: selected ? "#22D3EE" : "#1E242D",
        cornerRadius: 8,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={selected ? "#22D3EE" : "#CBD5E1"}
        fontSize={12}
        fontWeight="semibold"
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {`:${port}`}
      </Text>
    </View>
  );
}

export interface PreviewSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly hostId?: string;
  readonly sessionId?: string;
  readonly initialPort?: number;
}

/**
 * Hardened port-allowlisted, signed-ticket authenticated `Preview :port` overlay sheet.
 *
 * - Strictly validates ports via `validatePreviewPort()` (`1024..65535`, blocking sensitive ports).
 * - Mints short-lived `https://` tickets via `hostLink.authenticatedRequest(hostId, "POST", "/api/session/:id/preview-ticket", { body: { port } })`.
 * - Pins `NativeWebView`'s `allowedURLs` to the minted `https://` URL and origin with `ephemeral={true}`.
 * - Never opens an unauthenticated SOCKS5 proxy or arbitrary loopback tunnel.
 */
export function PreviewSheet({
  open,
  onClose,
  hostId,
  sessionId,
  initialPort = 3000,
}: PreviewSheetProps) {
  const activeHostId = useAtomValue(activeHostIdAtom);
  const pairedHosts = useAtomValue(pairedHostsAtom);
  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const isPreviewMode = useAtomValue(previewModeAtom);

  const effectiveHostId = hostId ?? activeHostId ?? pairedHosts[0]?.hostId;
  const effectiveSessionId = sessionId ?? activeSessionId ?? PREVIEW_SESSION_ID;

  const [portInput, setPortInput] = useState<string>(String(initialPort));
  const [minting, setMinting] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [statusLabel, setStatusLabel] = useState<string>("READY");
  const [statusTone, setStatusTone] = useState<"cyan" | "emerald" | "amber" | "red">("cyan");
  const [activeOriginLabel, setActiveOriginLabel] = useState<string | null>(null);
  const [webSource, setWebSource] = useState<WebViewSource | undefined>(undefined);
  const [allowedURLs, setAllowedURLs] = useState<string[]>([]);
  const inputRef = useRef<TextInputRef | null>(null);

  const loadInlinePreview = useCallback(
    (port: number, modeLabel: string, note?: string) => {
      const dataUrl = buildPreviewStatusDataUrl({
        port,
        sessionId: effectiveSessionId,
        modeLabel,
        note,
      });
      setAllowedURLs([dataUrl]);
      setWebSource({ url: dataUrl });
      setActiveOriginLabel(`data:text/html (inline sandbox · :${port})`);
    },
    [effectiveSessionId],
  );

  // Seed a live hardened inline sandbox document on open when no preview is loaded yet.
  useEffect(() => {
    if (!open) return;
    if (webSource !== undefined) return;
    const check = validatePreviewPort(portInput);
    const seedPort = check.ok ? check.port : 3000;
    const noLiveDaemon =
      isPreviewMode ||
      !effectiveHostId ||
      effectiveHostId === PREVIEW_HOST_ID ||
      effectiveSessionId.startsWith("ses_preview_");
    if (noLiveDaemon) {
      setStatusLabel("PREVIEW MODE · INLINE SANDBOX");
      setStatusTone("amber");
      loadInlinePreview(seedPort, "PREVIEW SANDBOX · SIGNED-TICKET FLOW");
    }
  }, [
    effectiveHostId,
    effectiveSessionId,
    isPreviewMode,
    loadInlinePreview,
    open,
    portInput,
    webSource,
  ]);

  const handleSelectPreset = useCallback((port: number) => {
    const next = String(port);
    setPortInput(next);
    setErrorText(null);
    inputRef.current?.setText(next);
  }, []);

  const handleOpenPreview = useCallback(async () => {
    if (minting) return;
    const validation = validatePreviewPort(portInput);
    if (!validation.ok) {
      setErrorText(validation.reason);
      setStatusLabel("PORT BLOCKED");
      setStatusTone("red");
      return;
    }

    setErrorText(null);
    const port = validation.port;
    const noLiveDaemon =
      isPreviewMode ||
      !effectiveHostId ||
      effectiveHostId === PREVIEW_HOST_ID ||
      effectiveSessionId.startsWith("ses_preview_");

    if (noLiveDaemon) {
      setStatusLabel(`PREVIEW SANDBOX :${port}`);
      setStatusTone("amber");
      loadInlinePreview(port, "PREVIEW SANDBOX · SIGNED-TICKET FLOW");
      return;
    }

    setMinting(true);
    setStatusLabel(`MINTING TICKET :${port}…`);
    setStatusTone("cyan");
    try {
      const response = await hostLink.authenticatedRequest<PreviewTicketResponse>(
        effectiveHostId,
        "POST",
        `/api/session/${encodeURIComponent(effectiveSessionId)}/preview-ticket`,
        { body: { port } },
      );

      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Daemon rejected preview ticket request (HTTP ${response.status}).`);
      }

      const mintedUrl =
        typeof response.body?.url === "string" && response.body.url.trim().length > 0
          ? response.body.url.trim()
          : typeof response.body?.previewUrl === "string" &&
              response.body.previewUrl.trim().length > 0
            ? response.body.previewUrl.trim()
            : "";

      const origin = extractHttpsOrigin(mintedUrl);
      if (mintedUrl.length === 0 || origin === null) {
        throw new Error("Daemon did not return a valid signed https:// preview ticket URL.");
      }

      const pinned = Array.from(new Set([mintedUrl, origin]));
      setAllowedURLs(pinned);
      setWebSource({ url: mintedUrl });
      setActiveOriginLabel(origin);
      setStatusLabel(`SIGNED TICKET ACTIVE · :${port}`);
      setStatusTone("emerald");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorText(msg);
      setStatusLabel("TICKET MINT FAILED");
      setStatusTone("red");
      loadInlinePreview(
        port,
        "DAEMON UNREACHABLE · SIGNED-TICKET FALLBACK",
        `Live ticket mint failed: ${msg}`,
      );
    } finally {
      setMinting(false);
    }
  }, [effectiveHostId, effectiveSessionId, isPreviewMode, loadInlinePreview, minting, portInput]);

  const closeGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onClose();
    return [tap];
  }, [onClose]);

  const openButtonGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      void handleOpenPreview();
    };
    return [tap];
  }, [handleOpenPreview]);

  const handleLoadEnd = useCallback((loadedUrl: string) => {
    if (loadedUrl.startsWith("https://")) {
      setStatusLabel("LIVE HTTPS PREVIEW");
      setStatusTone("emerald");
    }
  }, []);

  const handleLoadError = useCallback((status: number, description: string) => {
    const detail =
      status > 0
        ? `WebView HTTP ${status}${description ? `: ${description}` : ""}`
        : description || "WebView navigation blocked or failed.";
    setErrorText(detail);
    setStatusLabel("LOAD BLOCKED / ERROR");
    setStatusTone("red");
  }, []);

  const handleTerminate = useCallback(() => {
    setErrorText("WebView content process terminated. Tap Open Authenticated Preview to reload.");
    setStatusLabel("PROCESS TERMINATED");
    setStatusTone("amber");
  }, []);

  if (!open) {
    return null;
  }

  const parsedPortNumber = Number.parseInt(portInput.trim(), 10);
  const statusColor =
    statusTone === "emerald"
      ? "#34D399"
      : statusTone === "amber"
        ? "#FBBF24"
        : statusTone === "red"
          ? "#F87171"
          : "#22D3EE";

  return (
    <View
      layout={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        flexDirection: "column",
        gap: 10,
        paddingTop: 56,
        paddingBottom: 20,
        paddingHorizontal: 14,
      }}
      style={{ background: "#000000" }}
    >
      {/* Header Row */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View layout={{ flexDirection: "column", gap: 4, flexGrow: 1, flexShrink: 1 }}>
          <Text
            color="#F8FAFC"
            fontSize={17}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Preview :port
          </Text>
          <View
            layout={{
              alignSelf: "flex-start",
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderWidth: 1,
            }}
            style={{
              background: "#0A2821",
              borderColor: "#34D399",
              cornerRadius: 999,
            }}
          >
            <Text
              color="#34D399"
              fontSize={9}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              PORT-ALLOWLISTED · SIGNED TICKET · NO SOCKS5
            </Text>
          </View>
        </View>

        <View
          layout={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: "#12161D",
            borderColor: "#1E242D",
            cornerRadius: 10,
          }}
          gestureRecognizers={closeGestures}
        >
          <Text
            color="#E2E8F0"
            fontSize={12}
            fontWeight="semibold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Close
          </Text>
        </View>
      </View>

      {/* Port Selector & Mint Controls Card */}
      <View
        layout={{
          flexDirection: "column",
          gap: 10,
          padding: 12,
          borderWidth: 1,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 14,
        }}
      >
        {/* Preset Port Pills */}
        <View layout={{ flexDirection: "row", gap: 6 }}>
          {PREVIEW_PORT_PRESETS.map((preset) => (
            <PresetPill
              key={preset}
              port={preset}
              selected={parsedPortNumber === preset}
              onSelect={handleSelectPreset}
            />
          ))}
        </View>

        {/* Custom Port Input + Open Button */}
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TextInput
            ref={inputRef}
            defaultValue={String(initialPort)}
            placeholder="Port (1024–65535)"
            verbatim={true}
            multiline={false}
            onTextChanged={(change) => {
              setPortInput(change.text);
              if (errorText !== null) setErrorText(null);
            }}
            layout={{
              width: 118,
              minHeight: 42,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderWidth: 1,
            }}
            style={{
              background: "#050709",
              borderColor: "#1E242D",
              cornerRadius: 10,
            }}
          />

          <View
            layout={{
              flexGrow: 1,
              minHeight: 42,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 12,
              paddingVertical: 9,
              borderWidth: 1,
            }}
            style={{
              background: "#0E2936",
              borderColor: "#22D3EE",
              cornerRadius: 10,
              opacity: minting ? 0.55 : 1,
            }}
            gestureRecognizers={openButtonGestures}
          >
            <Text
              color="#22D3EE"
              fontSize={13}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {minting ? "Minting Ticket…" : "Open Authenticated Preview"}
            </Text>
          </View>
        </View>

        {/* Origin & Status Row */}
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Text
            color={statusColor}
            fontSize={10}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {statusLabel}
          </Text>
          <Text
            color="#64748B"
            fontSize={10}
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
          >
            {activeOriginLabel ?? "Allowed ports: 1024–65535 (sensitive ports blocked)"}
          </Text>
        </View>

        {/* Validation / Mint Error Banner */}
        {errorText !== null ? (
          <View
            layout={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderWidth: 1,
            }}
            style={{
              background: "#1B0B0E",
              borderColor: "#F87171",
              cornerRadius: 8,
            }}
          >
            <Text color="#F87171" fontSize={12}>
              {errorText}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Hardened NativeWebView Viewport */}
      <View
        layout={{
          flexGrow: 1,
          flexShrink: 1,
          minHeight: 240,
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 14,
        }}
      >
        <NativeWebView
          layout={{ flexGrow: 1, flexShrink: 1 }}
          style={{ background: "#000000" }}
          source={webSource}
          allowedURLs={allowedURLs}
          opensLinksExternally={false}
          javaScriptEnabled={true}
          ephemeral={true}
          nested={false}
          scrollEnabled={true}
          onLoadEnd={handleLoadEnd}
          onLoadError={handleLoadError}
          onTerminate={handleTerminate}
        />
      </View>
    </View>
  );
}
