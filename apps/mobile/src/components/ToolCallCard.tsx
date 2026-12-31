import type { ToolStep } from "@openagentsinc/app-contracts";
import { redactSecrets } from "@openagentsinc/shared/app";
import { useState } from "react";
import { OABridge } from "app-oabridge";
import { Text, View } from "nitro-ui-renderer";
import { validateCandidateRouteUrl } from "../host/hostSecurity.ts";
import { type BadgeTone, DiffStatBadge, PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { FileIcon, Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";
import { InlineEditDiff } from "./InlineEditDiff.tsx";

export type { ToolStep };

const KIND_ICON: Record<ToolStep["kind"], { symbol: string; color: string }> = {
  read: { symbol: "doc.text", color: THEME.inkSecondary },
  search: { symbol: "magnifyingglass", color: THEME.accent },
  edit: { symbol: "pencil", color: THEME.ok },
  run: { symbol: "terminal", color: THEME.warn },
};

function looksLikeFilePath(target: string): boolean {
  const trimmed = target.trim();
  if (!trimmed || trimmed.includes(" ")) return false;
  const base = trimmed.split("/").pop() ?? "";
  return base.includes(".") && !base.startsWith(".");
}

export function LiveToolActivityRow(props: {
  readonly status: string;
  readonly elapsed?: string;
  readonly onStop?: () => void;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 6,
        paddingVertical: 6,
      }}
    >
      <View
        layout={{
          width: 22,
          height: 22,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
        }}
        style={{
          background: THEME.accentBg,
          borderColor: THEME.accent,
          cornerRadius: 999,
        }}
      >
        <Icon name="sparkles" size={12} color={THEME.accent} />
      </View>
      <Text
        color={THEME.inkSecondary}
        font={PSIONIC_FONTS.sans.medium}
        fontSize={14}
        numberOfLines={1}
        iosRenderer="core-text"
        layout={{ flex: 1 }}
      >
        {props.status}
      </Text>
      {props.elapsed ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.elapsed}
        </Text>
      ) : null}
      {props.onStop ? (
        <Pressable
          onPress={props.onStop}
          accessibilityTitle="Stop turn"
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderWidth: 1,
          }}
          style={{
            background: THEME.dangerBg,
            borderColor: THEME.dangerBorder,
            cornerRadius: 999,
          }}
        >
          <Icon name="stop.fill" size={9} color={THEME.danger} />
          <Text
            color={THEME.danger}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Stop
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function ToolWorkGroupCard(props: {
  readonly summary: string;
  readonly totalDuration: string;
  readonly steps: ReadonlyArray<ToolStep>;
  readonly defaultExpanded?: boolean;
  readonly onOpenFullDiff?: () => void;
}) {
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? false);
  const [openStepId, setOpenStepId] = useState<string | null>(null);

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 18,
      }}
    >
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 12,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <PillBadge
            label={`${props.steps.length} ${props.steps.length === 1 ? "step" : "steps"}`}
            tone="accent"
            mono={true}
          />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={14}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {props.summary}
          </Text>
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
            {props.totalDuration}
          </Text>
          <Icon
            name={expanded ? "chevron.down" : "chevron.right"}
            size={12}
            color={THEME.inkMuted}
          />
        </View>
      </Pressable>

      {!expanded ? null : (
        <View>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          {props.steps.map((step, index) => {
            const meta = KIND_ICON[step.kind];
            const showFileGlyph =
              (step.kind === "read" || step.kind === "edit") && looksLikeFilePath(step.target);
            const isStepOpen = openStepId === step.id;
            return (
              <View key={step.id}>
                {index > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() =>
                    setOpenStepId(isStepOpen ? null : step.outputPreview ? step.id : null)
                  }
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                  }}
                >
                  <View
                    layout={{
                      width: 26,
                      height: 24,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                    style={{ background: THEME.surface2, cornerRadius: 7 }}
                  >
                    {showFileGlyph ? (
                      <FileIcon path={step.target} size={15} />
                    ) : (
                      <Icon name={meta.symbol} size={14} color={meta.color} />
                    )}
                  </View>
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text
                      color={THEME.inkPrimary}
                      font={PSIONIC_FONTS.sans.medium}
                      fontSize={13}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {step.title}
                    </Text>
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={11}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {step.target}
                    </Text>
                  </View>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {step.additions !== undefined && step.deletions !== undefined ? (
                      <DiffStatBadge additions={step.additions} deletions={step.deletions} />
                    ) : null}
                    <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
                      {step.duration}
                    </Text>
                  </View>
                </Pressable>

                {isStepOpen && step.outputPreview ? (
                  step.kind === "edit" &&
                  (step.outputPreview.includes("\n+") || step.outputPreview.includes("\n-")) ? (
                    <View layout={{ marginHorizontal: 14, marginBottom: 10 }}>
                      <InlineEditDiff
                        path={step.target}
                        diffText={step.outputPreview}
                        maxVisibleLines={12}
                        onOpenFullDiff={props.onOpenFullDiff}
                      />
                    </View>
                  ) : (
                    <View
                      layout={{
                        marginHorizontal: 14,
                        marginBottom: 10,
                        padding: 10,
                        borderWidth: 1,
                      }}
                      style={{
                        background: THEME.surface0,
                        borderColor: THEME.separator,
                        cornerRadius: 10,
                      }}
                    >
                      <Text
                        color={THEME.inkSecondary}
                        font={PSIONIC_FONTS.mono.regular}
                        fontSize={11}
                        lineHeight={16}
                      >
                        {step.outputPreview}
                      </Text>
                    </View>
                  )
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

export interface ToolApprovalCardProps {
  readonly hostLabel: string;
  readonly title: string;
  readonly command?: string;
  readonly appName?: string;
  readonly toolName?: string;
  readonly providerIcon?: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly riskLevel?: "low" | "medium" | "high";
  readonly expiresAtLabel?: string;
  readonly reviewInBrowserUrl?: string;
  readonly initialDecision?: "pending" | "approved" | "always" | "denied";
  readonly allowReset?: boolean;
  readonly onDecision?: (decision: "allow" | "allow-session" | "deny") => void;
}

export interface ProviderLabelInfo {
  readonly provider: string | null;
  readonly action: string | null;
  readonly displayLabel: string | null;
}

export interface FormattedApprovalArg {
  readonly key: string;
  readonly value: string;
  readonly truncated: boolean;
  readonly redacted: boolean;
}

export interface FormatApprovalArgumentsOptions {
  readonly maxValueLength?: number;
  readonly maxEntries?: number;
}

export type ApprovalPayloadKind = "shell" | "structured" | "text";

export interface ParseApprovalPayloadInput {
  readonly title?: string;
  readonly command?: string;
  readonly appName?: string;
  readonly toolName?: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly maxValueLength?: number;
}

export interface ParsedApprovalPayload {
  readonly kind: ApprovalPayloadKind;
  readonly command: string | null;
  readonly args: readonly FormattedApprovalArg[];
  readonly providerLabel: ProviderLabelInfo;
  readonly parseWarning: string | null;
}

const DEFAULT_MAX_ARG_VALUE_LENGTH = 140;
const DEFAULT_MAX_ARG_ENTRIES = 50;

const SHELL_TOOL_NAMES = new Set([
  "bash",
  "sh",
  "zsh",
  "shell",
  "terminal",
  "exec",
  "command",
  "run_command",
  "run_shell",
  "local_shell",
  "shell_exec",
  "execute_command",
]);

const ARG_KEY_PRIORITY: Readonly<Record<string, number>> = {
  to: 1,
  recipient: 2,
  recipients: 3,
  channel: 4,
  repo: 5,
  repository: 6,
  owner: 7,
  calendar: 8,
  calendar_id: 9,
  calendarid: 9,
  path: 10,
  file: 11,
  filepath: 12,
  file_path: 12,
  url: 13,
  uri: 14,
  endpoint: 15,
  subject: 20,
  title: 21,
  summary: 22,
  name: 23,
  event: 24,
  action: 25,
  method: 26,
  command: 27,
  cmd: 28,
  start: 40,
  start_time: 41,
  starttime: 41,
  end: 42,
  end_time: 43,
  endtime: 43,
  date: 44,
  due: 45,
  cc: 46,
  bcc: 47,
  attendees: 48,
  assignees: 49,
  labels: 50,
  branch: 51,
  base: 52,
  head: 53,
  body: 60,
  message: 61,
  text: 62,
  content: 63,
  description: 64,
  query: 65,
  prompt: 66,
  payload: 67,
  data: 68,
};

const SENSITIVE_ARG_KEY_RE =
  /^(?:.*[_-])?(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|bearer|authorization|private[_-]?key|client[_-]?secret)$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPrimitive(value: unknown): value is string | number | boolean | null | undefined {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function splitNamespacedTool(raw: string): {
  readonly provider: string | null;
  readonly action: string | null;
} {
  let trimmed = raw.trim();
  if (!trimmed) return { provider: null, action: null };

  // Strip common MCP prefix (mcp__provider__action, mcp.provider.action, mcp:provider:action)
  trimmed = trimmed.replace(/^mcp(?:__|[.:/])/i, "");

  const dunderIdx = trimmed.indexOf("__");
  if (dunderIdx > 0 && dunderIdx < trimmed.length - 2) {
    const provider = trimmed.slice(0, dunderIdx).trim();
    const action = trimmed.slice(dunderIdx + 2).trim();
    if (provider && action) return { provider, action };
  }

  const lastSepMatch = /^(.*)[.:/]([^.:/]+)$/.exec(trimmed);
  if (lastSepMatch) {
    const provider = lastSepMatch[1]?.trim() ?? "";
    const action = lastSepMatch[2]?.trim() ?? "";
    if (provider && action) return { provider, action };
  }

  return { provider: null, action: trimmed };
}

/**
 * Extracts a clean monochrome provider/action label (e.g., `gmail · create_draft`,
 * `github · create_issue`) from explicit app/tool props or a namespaced `Run <tool>` title.
 */
export function extractProviderLabel(input: {
  readonly appName?: string;
  readonly toolName?: string;
  readonly title?: string;
}): ProviderLabelInfo {
  const cleanApp = input.appName?.trim() || "";
  const cleanTool = input.toolName?.trim() || "";

  if (cleanApp && cleanTool) {
    const parsed = splitNamespacedTool(cleanTool);
    if (
      parsed.provider &&
      parsed.action &&
      parsed.provider.toLowerCase() === cleanApp.toLowerCase()
    ) {
      return {
        provider: cleanApp,
        action: parsed.action,
        displayLabel: `${cleanApp} · ${parsed.action}`,
      };
    }
    const action = parsed.provider ? cleanTool : (parsed.action ?? cleanTool);
    return {
      provider: cleanApp,
      action,
      displayLabel: `${cleanApp} · ${action}`,
    };
  }

  if (cleanTool) {
    const parsed = splitNamespacedTool(cleanTool);
    if (parsed.provider && parsed.action) {
      return {
        provider: parsed.provider,
        action: parsed.action,
        displayLabel: `${parsed.provider} · ${parsed.action}`,
      };
    }
    return {
      provider: null,
      action: parsed.action,
      displayLabel: parsed.action,
    };
  }

  if (cleanApp) {
    return {
      provider: cleanApp,
      action: null,
      displayLabel: cleanApp,
    };
  }

  const cleanTitle = input.title?.trim() || "";
  const titleMatch = /^(?:run|call|execute|invoke)\s+([A-Za-z0-9_.:/-]+)$/i.exec(cleanTitle);
  if (titleMatch?.[1]) {
    const parsed = splitNamespacedTool(titleMatch[1]);
    if (parsed.provider && parsed.action) {
      return {
        provider: parsed.provider,
        action: parsed.action,
        displayLabel: `${parsed.provider} · ${parsed.action}`,
      };
    }
  }

  return { provider: null, action: null, displayLabel: null };
}

function boundDisplayText(
  text: string,
  maxLength: number,
): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxLength) {
    return { text, truncated: false };
  }
  const sliceLen = Math.max(1, maxLength - 3);
  return { text: `${text.slice(0, sliceLen)}...`, truncated: true };
}

function formatPrimitiveForDisplay(
  key: string,
  value: string | number | boolean | null | undefined,
): { readonly text: string; readonly redacted: boolean } {
  if (value === null) return { text: "null", redacted: false };
  if (value === undefined) return { text: "undefined", redacted: false };
  if (typeof value === "number" || typeof value === "boolean") {
    return { text: String(value), redacted: false };
  }
  const normalized = value.replace(/\s+/g, " ").trim();
  const afterRedact = redactSecrets(normalized);
  if (afterRedact !== normalized) {
    return { text: afterRedact, redacted: true };
  }
  if (SENSITIVE_ARG_KEY_RE.test(key) && normalized.length > 0) {
    return { text: "[Redacted]", redacted: true };
  }
  return { text: normalized, redacted: false };
}

function summarizeStructuredValue(
  key: string,
  value: unknown,
  maxLength: number,
): { readonly value: string; readonly truncated: boolean; readonly redacted: boolean } {
  if (isPrimitive(value)) {
    const formatted = formatPrimitiveForDisplay(key, value);
    const bounded = boundDisplayText(formatted.text, maxLength);
    return {
      value: bounded.text,
      truncated: bounded.truncated,
      redacted: formatted.redacted,
    };
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { value: "[]", truncated: false, redacted: false };
    }
    let anyRedacted = false;
    if (value.every(isPrimitive)) {
      const previewCount = Math.min(value.length, 3);
      const parts: string[] = [];
      for (let i = 0; i < previewCount; i += 1) {
        const formatted = formatPrimitiveForDisplay(key, value[i]);
        if (formatted.redacted) anyRedacted = true;
        parts.push(formatted.text);
      }
      const suffix = value.length > previewCount ? ` (+${value.length - previewCount} more)` : "";
      const joined = `${parts.join(", ")}${suffix}`;
      const finalRedacted = redactSecrets(joined);
      if (finalRedacted !== joined) anyRedacted = true;
      const bounded = boundDisplayText(finalRedacted, maxLength);
      return {
        value: bounded.text,
        truncated: bounded.truncated || value.length > previewCount,
        redacted: anyRedacted,
      };
    }

    const itemWord = value.length === 1 ? "item" : "items";
    const labels: string[] = [];
    for (let i = 0; i < Math.min(value.length, 2); i += 1) {
      const item = value[i];
      if (!isPlainRecord(item)) continue;
      const candidate = item.email ?? item.name ?? item.title ?? item.path ?? item.id;
      if (typeof candidate === "string" && candidate.trim().length > 0) {
        const formatted = formatPrimitiveForDisplay("label", candidate);
        if (formatted.redacted) anyRedacted = true;
        labels.push(formatted.text);
      }
    }
    const rawSummary =
      labels.length > 0
        ? `[${value.length} ${itemWord}: ${labels.join(", ")}${value.length > labels.length ? `, +${value.length - labels.length}` : ""}]`
        : `[${value.length} ${itemWord}]`;
    const finalRedacted = redactSecrets(rawSummary);
    if (finalRedacted !== rawSummary) anyRedacted = true;
    const bounded = boundDisplayText(finalRedacted, maxLength);
    return {
      value: bounded.text,
      truncated: bounded.truncated,
      redacted: anyRedacted,
    };
  }

  if (isPlainRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return { value: "{}", truncated: false, redacted: false };
    }
    let anyRedacted = false;
    if (entries.length <= 3 && entries.every(([, v]) => isPrimitive(v))) {
      const parts = entries.map(([subKey, subVal]) => {
        const formatted = isPrimitive(subVal)
          ? formatPrimitiveForDisplay(subKey, subVal)
          : { text: "[object]", redacted: false };
        if (formatted.redacted) anyRedacted = true;
        return `${subKey}: ${formatted.text}`;
      });
      const inline = `{${parts.join(", ")}}`;
      const finalRedacted = redactSecrets(inline);
      if (finalRedacted !== inline) anyRedacted = true;
      const bounded = boundDisplayText(finalRedacted, maxLength);
      return {
        value: bounded.text,
        truncated: bounded.truncated,
        redacted: anyRedacted,
      };
    }

    const fieldWord = entries.length === 1 ? "field" : "fields";
    const previewKeys = entries
      .slice(0, 3)
      .map(([subKey]) => subKey)
      .join(", ");
    const extra = entries.length > 3 ? `, +${entries.length - 3}` : "";
    const rawSummary = `{${entries.length} ${fieldWord}: ${previewKeys}${extra}}`;
    const finalRedacted = redactSecrets(rawSummary);
    if (finalRedacted !== rawSummary) anyRedacted = true;
    const bounded = boundDisplayText(finalRedacted, maxLength);
    return {
      value: bounded.text,
      truncated: bounded.truncated,
      redacted: anyRedacted,
    };
  }

  const fallback = redactSecrets(String(value));
  const bounded = boundDisplayText(fallback, maxLength);
  return {
    value: bounded.text,
    truncated: bounded.truncated,
    redacted: fallback !== String(value),
  };
}

/**
 * Formats structured JSON tool arguments into prioritized, bounded, secret-redacted
 * key-value rows suitable for rendering inside Mobile `ToolApprovalCard`.
 */
export function formatApprovalArguments(
  args: Readonly<Record<string, unknown>>,
  options?: FormatApprovalArgumentsOptions,
): readonly FormattedApprovalArg[] {
  const maxValueLength = options?.maxValueLength ?? DEFAULT_MAX_ARG_VALUE_LENGTH;
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ARG_ENTRIES;

  const entries = Object.entries(args);
  if (entries.length === 0) return [];

  const sorted = [...entries].sort(([keyA], [keyB]) => {
    const prioA = ARG_KEY_PRIORITY[keyA.toLowerCase()] ?? 1000;
    const prioB = ARG_KEY_PRIORITY[keyB.toLowerCase()] ?? 1000;
    if (prioA !== prioB) return prioA - prioB;
    return keyA.localeCompare(keyB);
  });

  return sorted.slice(0, maxEntries).map(([key, rawValue]) => {
    const summarized = summarizeStructuredValue(key, rawValue, maxValueLength);
    return {
      key,
      value: summarized.value,
      truncated: summarized.truncated,
      redacted: summarized.redacted,
    };
  });
}

function isShellTool(input: {
  readonly toolName?: string;
  readonly title?: string;
  readonly providerLabel: ProviderLabelInfo;
}): boolean {
  const rawTool = input.toolName?.trim().toLowerCase();
  if (rawTool && SHELL_TOOL_NAMES.has(rawTool)) return true;

  const action = input.providerLabel.action?.trim().toLowerCase();
  if (action && !input.providerLabel.provider && SHELL_TOOL_NAMES.has(action)) {
    return true;
  }

  const title = input.title?.trim() ?? "";
  const titleMatch = /^(?:run|execute)\s+([A-Za-z0-9_-]+)$/i.exec(title);
  if (titleMatch?.[1] && SHELL_TOOL_NAMES.has(titleMatch[1].toLowerCase())) {
    return true;
  }

  return false;
}

/**
 * Normalizes a `ToolApprovalCard` payload into either a clean `$ command` shell view,
 * structured key-value argument rows (from explicit `args` or JSON-encoded `command`),
 * or a safe redacted text fallback on malformed JSON.
 */
export function parseApprovalPayload(input: ParseApprovalPayloadInput): ParsedApprovalPayload {
  const providerLabel = extractProviderLabel({
    appName: input.appName,
    toolName: input.toolName,
    title: input.title,
  });
  const shellTool = isShellTool({
    toolName: input.toolName,
    title: input.title,
    providerLabel,
  });
  const trimmedCommand = typeof input.command === "string" ? input.command.trim() : "";

  if (input.args && isPlainRecord(input.args) && Object.keys(input.args).length > 0) {
    const formattedArgs = formatApprovalArguments(input.args, {
      maxValueLength: input.maxValueLength,
    });
    const redactedCommand = trimmedCommand.length > 0 ? redactSecrets(trimmedCommand) : null;
    return {
      kind: shellTool && redactedCommand ? "shell" : "structured",
      command: redactedCommand,
      args: formattedArgs,
      providerLabel,
      parseWarning: null,
    };
  }

  if (!trimmedCommand) {
    return {
      kind: shellTool ? "shell" : "text",
      command: null,
      args: [],
      providerLabel,
      parseWarning: null,
    };
  }

  if (trimmedCommand.startsWith("{") || trimmedCommand.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmedCommand);
      if (isPlainRecord(parsed)) {
        const keys = Object.keys(parsed);
        if (shellTool && keys.length === 1) {
          const onlyKey = keys[0];
          if (onlyKey === "command" || onlyKey === "cmd") {
            const cmdVal = parsed[onlyKey];
            if (typeof cmdVal === "string" && cmdVal.trim().length > 0) {
              return {
                kind: "shell",
                command: redactSecrets(cmdVal.trim()),
                args: [],
                providerLabel,
                parseWarning: null,
              };
            }
          }
        }
        return {
          kind: "structured",
          command: null,
          args: formatApprovalArguments(parsed, { maxValueLength: input.maxValueLength }),
          providerLabel,
          parseWarning: null,
        };
      }
      if (Array.isArray(parsed)) {
        return {
          kind: "structured",
          command: null,
          args: formatApprovalArguments(
            { items: parsed },
            { maxValueLength: input.maxValueLength },
          ),
          providerLabel,
          parseWarning: null,
        };
      }
    } catch {
      return {
        kind: "text",
        command: redactSecrets(trimmedCommand),
        args: [],
        providerLabel,
        parseWarning: "Malformed JSON payload",
      };
    }
  }

  const redactedCommand = redactSecrets(trimmedCommand);
  if (shellTool || !providerLabel.provider) {
    return {
      kind: "shell",
      command: redactedCommand,
      args: [],
      providerLabel,
      parseWarning: null,
    };
  }

  return {
    kind: "text",
    command: redactedCommand,
    args: [],
    providerLabel,
    parseWarning: null,
  };
}

function riskMeta(riskLevel: "low" | "medium" | "high" | undefined): {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly borderColor: string;
  readonly iconColor: string;
} {
  if (riskLevel === "high") {
    return {
      label: "High risk",
      tone: "danger",
      borderColor: THEME.dangerBorder,
      iconColor: THEME.danger,
    };
  }
  if (riskLevel === "low") {
    return {
      label: "Low risk",
      tone: "ok",
      borderColor: THEME.borderStrong,
      iconColor: THEME.ok,
    };
  }
  if (riskLevel === "medium") {
    return {
      label: "Medium risk",
      tone: "warn",
      borderColor: THEME.warnBorder,
      iconColor: THEME.warn,
    };
  }
  return {
    label: "Approval required",
    tone: "warn",
    borderColor: THEME.warnBorder,
    iconColor: THEME.warn,
  };
}

export function ToolApprovalCard(props: ToolApprovalCardProps) {
  const [decision, setDecision] = useState<"pending" | "approved" | "always" | "denied">(
    props.initialDecision ?? "pending",
  );
  const [argsExpanded, setArgsExpanded] = useState(false);

  const choose = (
    uiState: "approved" | "always" | "denied",
    wire: "allow" | "allow-session" | "deny",
  ) => {
    setDecision(uiState);
    props.onDecision?.(wire);
  };

  const validReviewUrl = (() => {
    const raw = props.reviewInBrowserUrl?.trim();
    if (!raw) return null;
    const checked = validateCandidateRouteUrl(raw);
    return checked.ok ? raw : null;
  })();

  const handleOpenReviewInBrowser = () => {
    if (!validReviewUrl) return;
    try {
      OABridge.openInAppBrowser(validReviewUrl);
    } catch {
      try {
        OABridge.openUrl(validReviewUrl);
      } catch {
        // Ignore on non-native runtimes.
      }
    }
  };

  if (decision !== "pending") {
    const tone = decision === "denied" ? "danger" : "ok";
    const copy =
      decision === "always"
        ? "Approved (always allow for session)"
        : decision === "approved"
          ? "Approved · Executed cleanly"
          : "Declined by user";
    return (
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderWidth: 1,
        }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 16,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <PillBadge label={decision === "denied" ? "Denied" : "Approved"} tone={tone} />
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {copy}
          </Text>
        </View>
        {props.allowReset !== false ? (
          <Pressable onPress={() => setDecision("pending")}>
            <Text color={THEME.accent} font={PSIONIC_FONTS.sans.medium} fontSize={12}>
              Reset
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  const risk = riskMeta(props.riskLevel);
  const parsed = parseApprovalPayload({
    title: props.title,
    command: props.command,
    appName: props.appName,
    toolName: props.toolName,
    args: props.args,
  });
  const visibleArgs = argsExpanded ? parsed.args : parsed.args.slice(0, 6);
  const providerDisplayLabel =
    parsed.providerLabel.displayLabel &&
    (parsed.providerLabel.provider !== null || props.appName || props.toolName)
      ? parsed.providerLabel.displayLabel
      : null;

  return (
    <View
      layout={{ padding: 16, gap: 12, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: risk.borderColor,
        cornerRadius: 16,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Icon name="exclamationmark.shield.fill" size={14} color={risk.iconColor} />
          <Text
            color={risk.iconColor}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {risk.label}
          </Text>
          {props.expiresAtLabel ? (
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {`· ${props.expiresAtLabel}`}
            </Text>
          ) : null}
        </View>
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.hostLabel}
        </Text>
      </View>

      {providerDisplayLabel ? (
        <View layout={{ gap: 8 }}>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {props.providerIcon ? (
              <Icon name={props.providerIcon} size={13} color={THEME.inkSecondary} />
            ) : null}
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.mono.medium}
              fontSize={12}
              numberOfLines={1}
              iosRenderer="core-text"
              layout={{ flex: 1 }}
            >
              {providerDisplayLabel}
            </Text>
          </View>
        </View>
      ) : null}

      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
        {props.title}
      </Text>

      {parsed.command ? (
        <View layout={{ gap: 4 }}>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View
            layout={{ paddingHorizontal: 12, paddingVertical: 8 }}
            style={{
              background: THEME.surface0,
              cornerRadius: 12,
            }}
          >
            <Text
              color={parsed.kind === "shell" ? THEME.accent : THEME.inkPrimary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={12}
              lineHeight={18}
            >
              {parsed.kind === "shell" ? `$ ${parsed.command}` : parsed.command}
            </Text>
          </View>
          {parsed.parseWarning ? (
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {parsed.parseWarning}
            </Text>
          ) : null}
        </View>
      ) : null}

      {parsed.args.length > 0 ? (
        <View>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          {visibleArgs.map((arg, index) => (
            <View key={arg.key}>
              {index > 0 ? (
                <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              ) : null}
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 12,
                  paddingVertical: 8,
                }}
              >
                <Text
                  color={THEME.inkMuted}
                  font={PSIONIC_FONTS.mono.medium}
                  fontSize={11}
                  lineHeight={16}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {arg.key}
                </Text>
                <Text
                  color={THEME.inkPrimary}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  lineHeight={16}
                  layout={{ flex: 1 }}
                >
                  {arg.value}
                </Text>
              </View>
            </View>
          ))}
          {parsed.args.length > 6 ? (
            <View>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              <Pressable
                onPress={() => setArgsExpanded((prev) => !prev)}
                layout={{ paddingTop: 8 }}
              >
                <Text color={THEME.accent} font={PSIONIC_FONTS.sans.medium} fontSize={12}>
                  {argsExpanded
                    ? "Show fewer fields"
                    : `Show ${parsed.args.length - 6} more fields`}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      <View layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button
          label="Approve"
          variant="primary"
          size="sm"
          onPress={() => choose("approved", "allow")}
        />
        <Button
          label="Always allow"
          variant="secondary"
          size="sm"
          onPress={() => choose("always", "allow-session")}
        />
        <Button
          label="Decline"
          variant="danger"
          size="sm"
          onPress={() => choose("denied", "deny")}
        />
        {validReviewUrl ? (
          <Button
            label="Review in browser"
            variant="accent"
            size="sm"
            onPress={handleOpenReviewInBrowser}
          />
        ) : null}
      </View>
    </View>
  );
}
