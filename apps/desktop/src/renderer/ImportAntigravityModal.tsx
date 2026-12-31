import * as stylex from "@stylexjs/stylex";
import type {
  AntigravityConversationSummary,
  DesktopBridgeApi,
  ImportedAntigravityConversation,
} from "@openagentsinc/app-contracts";
import { THEME } from "@openagentsinc/design-tokens";
import { useEffect, useRef, useState } from "react";
import { formatRelativeTime } from "./commandPaletteLogic.ts";
import { noirSurfaces } from "./noirThemes.ts";

function shortenHomePath(fullPath: string): string {
  if (!fullPath) return "";
  const match = /^\/(?:Users|home)\/[^/]+(.*)$/.exec(fullPath);
  if (match) return match[1] ? `~${match[1]}` : "~";
  return fullPath;
}

/**
 * Clean, flat, DESIGN_GUIDE-compliant modal to browse and import Antigravity
 * conversations from `~/.gemini/antigravity/` into live resumable OpenAgents threads.
 */
export function ImportAntigravityModal({
  open,
  desktopApi,
  importedConversationIds,
  onClose,
  onImported,
  onOpenExisting,
}: {
  readonly open: boolean;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly importedConversationIds: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly onImported: (result: ImportedAntigravityConversation) => void;
  readonly onOpenExisting: (conversationId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<readonly AntigravityConversationSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setImportingId(null);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 16);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  useEffect(() => {
    if (!open || !desktopApi) return;
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void desktopApi
        .listAntigravityConversations({ query: query.trim() || undefined, limit: 80 })
        .then((rows) => {
          if (!cancelled) {
            setItems(rows);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setItems([]);
            setLoading(false);
          }
        });
    }, query ? 120 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, desktopApi]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleImport = async (conversationId: string) => {
    if (!desktopApi || importingId) return;
    if (importedConversationIds.has(conversationId)) {
      onOpenExisting(conversationId);
      onClose();
      return;
    }
    setImportingId(conversationId);
    setError(null);
    try {
      const res = await desktopApi.importAntigravityConversation(conversationId);
      if (!res.ok) {
        setError(res.error ?? "Could not import conversation.");
        setImportingId(null);
        return;
      }
      onImported(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import conversation.");
      setImportingId(null);
    }
  };

  const modalSx = stylex.props(noirSurfaces.modalSurface);

  return (
    <div className="oa-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Import from Antigravity">
      <div
        className={`oa-modal ${modalSx.className ?? ""}`}
        style={modalSx.style}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: "16px 24px",
            borderBottom: `1px solid ${THEME.separator}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 600 }}>Import from Antigravity</div>
          <button type="button" className="oa-cta-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ padding: "12px 24px" }}>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations or folders…"
            style={{
              width: "100%",
              background: THEME.surface1,
              border: `1px solid ${THEME.border}`,
              borderRadius: 12,
              padding: "10px 14px",
              fontSize: 14,
              outline: "none",
            }}
          />
          {error && (
            <div style={{ marginTop: 8, fontSize: 12, color: "var(--oa-err, #ef4444)" }}>{error}</div>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "0 24px 16px" }}>
          {loading && items.length === 0 ? (
            <div style={{ padding: "32px 0", textAlign: "center", fontSize: 13, color: THEME.inkMuted }}>
              Loading…
            </div>
          ) : items.length === 0 ? (
            <div style={{ padding: "32px 0", textAlign: "center", fontSize: 13, color: THEME.inkMuted }}>
              No matching Antigravity conversations.
            </div>
          ) : (
            items.map((item) => {
              const alreadyImported = importedConversationIds.has(item.conversationId);
              const busy = importingId === item.conversationId;
              return (
                <div
                  key={item.conversationId}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                    padding: "12px 0",
                    borderBottom: `1px solid ${THEME.separator}`,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: THEME.inkPrimary,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {item.title}
                      </span>
                      <span style={{ fontSize: 12, color: THEME.inkMuted, flexShrink: 0 }}>
                        {formatRelativeTime(item.updatedAt)}
                      </span>
                    </div>
                    {item.cwd && (
                      <div
                        className="mono"
                        style={{
                          marginTop: 2,
                          fontSize: 12,
                          color: THEME.inkMuted,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {shortenHomePath(item.cwd)}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="oa-cta-secondary"
                    disabled={busy}
                    onClick={() => void handleImport(item.conversationId)}
                  >
                    {busy ? "Importing…" : alreadyImported ? "Open" : "Import"}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
