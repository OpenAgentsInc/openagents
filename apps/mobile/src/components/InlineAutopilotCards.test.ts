import { createElement, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PairedHostRecord, RoutineRecord } from "@openagentsinc/app-contracts";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => [
      typeof initial === "function" ? (initial as () => T)() : initial,
      vi.fn(),
    ],
    useRef: <T,>(initial: T): { current: T } => ({ current: initial }),
    useEffect: vi.fn(),
    useLayoutEffect: vi.fn(),
    useMemo: <T,>(factory: () => T): T => factory(),
  };
});

const mockCreateRoutine = vi.fn();
vi.mock("@openagentsinc/client-runtime", () => ({
  createAssistantSyncClient: vi.fn(() => ({
    createRoutine: mockCreateRoutine,
  })),
}));

vi.mock("app-oabridge", () => ({
  OABridge: {
    copyToClipboard: vi.fn(),
    haptic: vi.fn(),
    setSecureItem: vi.fn(),
  },
}));

vi.mock("nitro-ui-core", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("nitro-ui-renderer", () => ({
  GestureRecognizerState: { Began: 1 },
  TapGestureRecognizer: class {
    isEnabled = true;
    onTap?: () => void;
  },
  LongPressGestureRecognizer: class {
    isEnabled = true;
    minimumPressDuration = 0.45;
    onLongPress?: () => void;
  },
  View: (props: Record<string, unknown>) => createElement("NitroView", props),
  Text: (props: Record<string, unknown>) => createElement("NitroText", props),
  TextInput: (props: Record<string, unknown>) => createElement("NitroTextInput", props),
  ScrollView: (props: Record<string, unknown>) => createElement("NitroScrollView", props),
  ScrollViewContent: (props: Record<string, unknown>) =>
    createElement("NitroScrollViewContent", props),
}));

vi.mock("../ui/fonts.ts", () => ({
  PSIONIC_FONTS: {
    sans: {
      regular: "PsionicSans-Regular",
      medium: "PsionicSans-Medium",
      semibold: "PsionicSans-SemiBold",
      bold: "PsionicSans-Bold",
    },
    mono: {
      regular: "PsionicMono-Regular",
      medium: "PsionicMono-Medium",
      bold: "PsionicMono-Bold",
    },
  },
}));

vi.mock("../ui/Pressable.tsx", () => ({
  Pressable: (props: Record<string, unknown>) => createElement("NitroPressable", props),
}));

vi.mock("../ui/Icon.tsx", () => ({
  Icon: (props: Record<string, unknown>) => createElement("NitroIcon", props),
}));

vi.mock("../host/hostClient.ts", () => ({
  loadHostCatalog: vi.fn(() => ({ activeServerId: null, hosts: [] })),
}));

import { CodeBlockCard } from "./CodeBlockCard.tsx";
import {
  applyMaskedSecretEdit,
  enableMobileRoutineFromOffer,
  MobileOfferRoutineCard,
  MobileSecretRequestCard,
  saveMobileSecretToKeychain,
  type MobileSecretStoreWriter,
} from "./InlineAutopilotCards.tsx";

function collectText(node: ReactNode): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(collectText);
  if (isValidElement(node)) {
    if (typeof node.type === "function") {
      return collectText((node.type as (p: unknown) => ReactNode)(node.props));
    }
    const props = node.props as {
      children?: ReactNode;
      placeholder?: string;
      accessibilityTitle?: string;
    };
    const out: string[] = [];
    if (typeof props.placeholder === "string") out.push(props.placeholder);
    if (props.children !== undefined) out.push(...collectText(props.children));
    return out;
  }
  return [];
}

const FAKE_SECRET = ["sk", "live", "1234567890abcdefghijklmnop"].join("_");

const PAIRED_HOST: PairedHostRecord = {
  serverId: "srv-1",
  hostName: "Mac Studio",
  version: "1.0.0",
  activeUrl: "https://mac-studio.tailnet.ts.net:49375",
  activeKind: "tailscale",
  sessionToken: "oa_pair_abcdef1234567890",
  deviceId: "iphone-1",
  expiresAt: "2027-01-01T00:00:00Z",
  candidateUrls: [],
};

describe("saveMobileSecretToKeychain (SecretRequest)", () => {
  it("writes directly to Keychain under oa.secret.<key> without leaking the value", () => {
    const setSecureItem = vi.fn();
    const writer: MobileSecretStoreWriter = { setSecureItem };

    const result = saveMobileSecretToKeychain(
      "stripe.secret_key",
      `  ${FAKE_SECRET}  `,
      writer,
    );

    expect(setSecureItem).toHaveBeenCalledTimes(1);
    expect(setSecureItem).toHaveBeenCalledWith("oa.secret.stripe.secret_key", FAKE_SECRET);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.key).toBe("stripe.secret_key");
      expect(result.storageKey).toBe("oa.secret.stripe.secret_key");
      expect(result.notice).toContain("stripe.secret_key");
      expect(result.notice).not.toContain(FAKE_SECRET);
    }
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
  });

  it("fails closed when setSecureItem returns false, throws, or bridge is missing", () => {
    const falseWriter: MobileSecretStoreWriter = { setSecureItem: vi.fn(() => false) };
    const rFalse = saveMobileSecretToKeychain("github.pat", FAKE_SECRET, falseWriter);
    expect(rFalse.ok).toBe(false);
    expect(JSON.stringify(rFalse)).not.toContain(FAKE_SECRET);

    const throwWriter: MobileSecretStoreWriter = {
      setSecureItem: () => {
        throw new Error(`Keychain error for ${FAKE_SECRET}`);
      },
    };
    const rThrow = saveMobileSecretToKeychain("github.pat", FAKE_SECRET, throwWriter);
    expect(rThrow.ok).toBe(false);
    expect(JSON.stringify(rThrow)).not.toContain(FAKE_SECRET);

    const rMissing = saveMobileSecretToKeychain("github.pat", FAKE_SECRET, null);
    expect(rMissing.ok).toBe(false);
    expect(JSON.stringify(rMissing)).not.toContain(FAKE_SECRET);
  });

  it("rejects invalid secret keys and empty values before touching Keychain", () => {
    const setSecureItem = vi.fn();
    const writer: MobileSecretStoreWriter = { setSecureItem };

    expect(saveMobileSecretToKeychain("../escape", FAKE_SECRET, writer).ok).toBe(false);
    expect(saveMobileSecretToKeychain("__proto__", FAKE_SECRET, writer).ok).toBe(false);
    expect(saveMobileSecretToKeychain("openai.api_key", "   ", writer).ok).toBe(false);
    expect(setSecureItem).not.toHaveBeenCalled();
  });
});

describe("applyMaskedSecretEdit", () => {
  it("tracks insertions, pastes, and deletions against the raw buffer while masked", () => {
    let raw = "";
    raw = applyMaskedSecretEdit(raw, "", "s");
    expect(raw).toBe("s");
    raw = applyMaskedSecretEdit(raw, "•", "•k_123");
    expect(raw).toBe("sk_123");
    raw = applyMaskedSecretEdit(raw, "••••••", "••••");
    expect(raw).toBe("sk_1");
  });
});

describe("MobileSecretRequestCard rendering (SecretRequest)", () => {
  it("renders label, key, description, placeholder, Show toggle, and Save to Keychain CTA", () => {
    const tree = MobileSecretRequestCard({
      directive: {
        key: "anthropic.api_key",
        label: "Anthropic API Key",
        description: "Used locally for Claude requests.",
        placeholder: "sk-ant-...",
      },
    });

    const texts = collectText(tree);
    expect(texts).toContain("Anthropic API Key");
    expect(texts).toContain("anthropic.api_key");
    expect(texts).toContain("Used locally for Claude requests.");
    expect(texts).toContain("sk-ant-...");
    expect(texts).toContain("Show");
    expect(texts).toContain("Save to Keychain");
  });
});

describe("MobileOfferRoutineCard & enableMobileRoutineFromOffer (RoutineOffer)", () => {
  it("renders routine name, schedule, optional conditional check note, Enable routine CTA, and Not now", () => {
    const withGate = MobileOfferRoutineCard({
      offer: {
        name: "Morning PR Triage",
        cron: "0 8 * * 1-5",
        timezone: "America/Chicago",
        prompt: "Summarize open PRs.",
        gateCommand: "gh pr list --json number",
        description: "Runs only when open PRs exist.",
      },
    });
    const gateTexts = collectText(withGate);
    expect(gateTexts).toContain("Morning PR Triage");
    expect(gateTexts).toContain("0 8 * * 1-5 · America/Chicago · Runs when needed");
    expect(gateTexts).toContain("Runs only when open PRs exist.");
    expect(gateTexts).toContain("Enable routine");
    expect(gateTexts).toContain("Not now");

    const withoutGate = MobileOfferRoutineCard({
      offer: {
        name: "Weekly Digest",
        cron: "0 9 * * 1",
        prompt: "Write a weekly summary.",
      },
    });
    const plainTexts = collectText(withoutGate);
    expect(plainTexts).toContain("0 9 * * 1");
    expect(plainTexts.join(" ")).not.toContain("Runs when needed");
    expect(plainTexts.join(" ")).not.toContain("$0 gate");
  });

  it("enables via custom callback or paired Desktop sync client, and fails gracefully when offline", async () => {
    const offer = {
      name: "Daily Inbox Brief",
      cron: "0 8 * * *",
      prompt: "Summarize unread emails.",
    };

    const onEnableRoutine = vi.fn((r: RoutineRecord) => r);
    const customRes = await enableMobileRoutineFromOffer(offer, { onEnableRoutine });
    expect(customRes.ok).toBe(true);
    expect(onEnableRoutine).toHaveBeenCalledTimes(1);

    mockCreateRoutine.mockResolvedValueOnce({
      id: "routine-remote-1",
      title: offer.name,
      target: { kind: "paired-desktop" },
      cronExpression: offer.cron,
      timezone: "UTC",
      prompt: offer.prompt,
      enabled: true,
      approvalPolicy: "auto",
      updatedAt: 1700000000000,
    });
    const syncedRes = await enableMobileRoutineFromOffer(offer, { host: PAIRED_HOST });
    expect(syncedRes.ok).toBe(true);
    expect(mockCreateRoutine).toHaveBeenCalledTimes(1);

    const noHostRes = await enableMobileRoutineFromOffer(offer, { host: null });
    expect(noHostRes.ok).toBe(false);

    mockCreateRoutine.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const offlineRes = await enableMobileRoutineFromOffer(offer, { host: PAIRED_HOST });
    expect(offlineRes.ok).toBe(false);
  });
});

describe("CodeBlockCard fenced block dispatch & invalid-block fallback", () => {
  it("dispatches valid openagents-secret-request and openagents-routine-offer blocks to Nitro UI cards", () => {
    const secretNode = CodeBlockCard({
      language: "openagents-secret-request",
      code: JSON.stringify({ key: "stripe.secret_key", label: "Stripe Key" }),
    });
    expect(isValidElement(secretNode)).toBe(true);
    expect((secretNode as { type: unknown }).type).toBe(MobileSecretRequestCard);

    const routineNode = CodeBlockCard({
      language: "openagents-routine-offer",
      code: JSON.stringify({
        name: "Nightly Backup",
        cron: "0 2 * * *",
        prompt: "Check backup status.",
      }),
    });
    expect(isValidElement(routineNode)).toBe(true);
    expect((routineNode as { type: unknown }).type).toBe(MobileOfferRoutineCard);
  });

  it("falls back to standard CodeBlockCard on invalid JSON, invalid keys, or embedded secrets", () => {
    const badJsonSecret = CodeBlockCard({
      language: "openagents-secret-request",
      code: "{not valid json",
    });
    expect((badJsonSecret as { type: unknown }).type).not.toBe(MobileSecretRequestCard);

    const badKeySecret = CodeBlockCard({
      language: "openagents-secret-request",
      code: JSON.stringify({ key: "../bad key", label: "Bad" }),
    });
    expect((badKeySecret as { type: unknown }).type).not.toBe(MobileSecretRequestCard);

    const badCronRoutine = CodeBlockCard({
      language: "openagents-routine-offer",
      code: JSON.stringify({ name: "Bad", cron: "not a cron", prompt: "Hi" }),
    });
    expect((badCronRoutine as { type: unknown }).type).not.toBe(MobileOfferRoutineCard);

    const secretLeakedRoutine = CodeBlockCard({
      language: "openagents-routine-offer",
      code: JSON.stringify({
        name: "Leaky",
        cron: "0 8 * * *",
        prompt: `Use ${FAKE_SECRET}`,
      }),
    });
    expect((secretLeakedRoutine as { type: unknown }).type).not.toBe(MobileOfferRoutineCard);
  });
});
