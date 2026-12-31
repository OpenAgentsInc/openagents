import * as stylex from "@stylexjs/stylex";
import type { DesktopBridgeApi } from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  buildSecretProvidedNotice,
  isValidSecretKey,
  type SecretRequestDirective,
  toSecretStorageKey,
} from "@openagentsinc/shared/app";
import { type FormEvent, useState } from "react";

export type SecretStoreWriter = Pick<DesktopBridgeApi, "setSecureItem">;

export type SaveSecretResult =
  | {
      readonly ok: true;
      readonly key: string;
      readonly storageKey: string;
      readonly notice: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface SecretRequestCardProps {
  readonly directive: SecretRequestDirective;
  readonly onProvided?: (key: string) => void;
  readonly desktopApi?: SecretStoreWriter | null;
}

const sx = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    padding: noirSpace.lg,
    marginBlock: noirSpace.xs,
    borderRadius: noirRadii.lg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.shell,
  },
  head: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: noirSpace.md,
  },
  label: {
    fontSize: noirType.base,
    fontWeight: 600,
    color: noirColors.ink,
  },
  key: {
    fontSize: noirType.xs,
    fontFamily: noirType.mono,
    color: noirColors.inkMuted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  desc: {
    margin: 0,
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
  },
  inputWrap: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":focus-within": noirColors.borderStrong,
    },
    backgroundColor: noirColors.bg,
    paddingLeft: noirSpace.md,
    paddingRight: noirSpace.sm,
    transitionProperty: "border-color",
    transitionDuration: noirMotion.fast,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: "36px",
    backgroundColor: "transparent",
    borderWidth: 0,
    outline: "none",
    fontSize: noirType.md,
    fontFamily: noirType.mono,
    color: noirColors.ink,
  },
  toggleBtn: {
    backgroundColor: "transparent",
    borderWidth: 0,
    paddingBlock: noirSpace.xs,
    paddingInline: noirSpace.sm,
    fontSize: noirType.sm,
    color: {
      default: noirColors.inkMuted,
      ":hover": noirColors.ink,
    },
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: noirMotion.fast,
  },
  submitBtn: {
    height: "36px",
    paddingInline: noirSpace.lg,
    borderRadius: noirRadii.pill,
    borderWidth: 0,
    backgroundColor: {
      default: noirColors.accent,
      ":hover": noirColors.accentHover,
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontSize: noirType.sm,
    fontWeight: 600,
    cursor: "pointer",
    flexShrink: 0,
    transitionProperty: "background-color, opacity",
    transitionDuration: noirMotion.fast,
  },
  error: {
    fontSize: noirType.sm,
    color: noirColors.danger,
  },
  hint: {
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
  },
  saved: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: noirSpace.sm,
    fontSize: noirType.md,
    fontWeight: 500,
    color: noirColors.ink,
  },
});

function resolveDesktopSecretWriter(
  override?: SecretStoreWriter | null,
): SecretStoreWriter | null {
  if (override !== undefined) return override;
  const api = (
    globalThis as { window?: { openAgentsDesktop?: DesktopBridgeApi } }
  ).window?.openAgentsDesktop;
  return api ?? null;
}

/**
 * Fail-closed Keychain write helper for `SecretRequestCard`.
 * Validates the key strictly, writes directly to `setSecureItem("oa.secret." + key, value)`,
 * and guarantees the returned result/error never echoes the raw secret value.
 */
export function saveSecretToKeychain(
  key: string,
  rawValue: string,
  desktopApi?: SecretStoreWriter | null,
): SaveSecretResult {
  if (!isValidSecretKey(key)) {
    return { ok: false, error: "Invalid secret key name." };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a value before saving to Keychain." };
  }

  const writer = resolveDesktopSecretWriter(desktopApi);
  if (!writer || typeof writer.setSecureItem !== "function") {
    return {
      ok: false,
      error: "Keychain storage is unavailable in this environment.",
    };
  }

  const storageKey = toSecretStorageKey(key);
  let stored = false;
  try {
    stored = writer.setSecureItem(storageKey, trimmed) === true;
  } catch {
    return {
      ok: false,
      error: "Keychain storage failed. Your secret was not saved.",
    };
  }

  if (!stored) {
    return {
      ok: false,
      error: "Keychain refused to store this secret. Verify OS Keychain access and retry.",
    };
  }

  return {
    ok: true,
    key,
    storageKey,
    notice: buildSecretProvidedNotice(key),
  };
}

/**
 * Zero-Transcript Masked Credential Card (`SecretRequest`).
 * Captures a requested secret inline, writes directly to OS Keychain via
 * `window.openAgentsDesktop.setSecureItem("oa.secret." + key, value)`,
 * clears React state immediately, and emits only the key name to `onProvided`.
 */
export function SecretRequestCard({
  directive,
  onProvided,
  desktopApi,
}: SecretRequestCardProps) {
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = saveSecretToKeychain(directive.key, value, desktopApi);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setValue("");
    setRevealed(false);
    setError(null);
    setSaved(true);
    onProvided?.(result.key);
  };

  return (
    <section
      {...stylex.props(sx.card)}
      aria-label={`Credential request: ${directive.label}`}
      data-secret-key={directive.key}
    >
      <div {...stylex.props(sx.head)}>
        <span {...stylex.props(sx.label)}>{directive.label}</span>
        <span {...stylex.props(sx.key)}>{directive.key}</span>
      </div>

      {directive.description && (
        <p {...stylex.props(sx.desc)}>{directive.description}</p>
      )}

      {saved ? (
        <div {...stylex.props(sx.saved)} role="status">
          <span>Saved to Keychain</span>
          <span {...stylex.props(sx.hint)}>
            Stored locally · never added to chat history.
          </span>
        </div>
      ) : (
        <form {...stylex.props(sx.form)} onSubmit={handleSubmit}>
          <div {...stylex.props(sx.row)}>
            <div {...stylex.props(sx.inputWrap)}>
              <input
                type={revealed ? "text" : "password"}
                {...stylex.props(sx.input)}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={directive.placeholder ?? "Enter secret…"}
                aria-label={directive.label}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
              />
              <button
                type="button"
                {...stylex.props(sx.toggleBtn)}
                aria-label={revealed ? "Hide secret" : "Show secret"}
                aria-pressed={revealed}
                onClick={() => setRevealed((prev) => !prev)}
              >
                {revealed ? "Hide" : "Show"}
              </button>
            </div>
            <button type="submit" {...stylex.props(sx.submitBtn)}>
              Save to Keychain
            </button>
          </div>
          {error && (
            <div {...stylex.props(sx.error)} role="alert">
              {error}
            </div>
          )}
          <div {...stylex.props(sx.hint)}>
            Stored directly in Keychain — never enters chat history.
          </div>
        </form>
      )}
    </section>
  );
}
