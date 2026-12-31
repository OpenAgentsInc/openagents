import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";
import {
  ANTIGRAVITY_MODE_META,
  formatQuotaResetCountdown,
  type AntigravityApprovalOption,
  type AntigravityEndpoint,
  type AntigravityExecutionMode,
  type AntigravityPendingApproval,
  type AntigravityPendingQuestion,
  type AntigravityPlanStep,
  type AntigravityQuotaBucket,
  type AntigravitySoftQuotaNotice,
  type AntigravityStatus,
  type AntigravitySubagentState,
  type AntigravityUsageSnapshot,
} from "../host/antigravityClient.ts";
import { PillBadge, type BadgeTone } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { openExternalUrl, triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

// ---------------------------------------------------------------------------
// 1. Connection, Version & Plan Tier Status Card
// ---------------------------------------------------------------------------

export function AntigravityStatusCard(props: {
  readonly endpoint: AntigravityEndpoint | null;
  readonly status: AntigravityStatus | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRefresh: () => void;
  readonly onConfigureBridge?: () => void;
}) {
  const { endpoint, status } = props;
  const connected = Boolean(endpoint && status?.available);
  const transportLabel =
    endpoint?.transport === "paired-acp-bridge"
      ? "ACP Bridge"
      : endpoint?.transport === "direct-bridge"
        ? "Direct Bridge"
        : endpoint?.transport === "paired-catalog-fallback"
          ? "Catalog Bridge"
          : "Offline";

  const routeLabel =
    endpoint?.routeKind === "loopback"
      ? "Loopback"
      : endpoint?.routeKind === "lan"
        ? "LAN"
        : endpoint?.routeKind === "tailscale"
          ? "Tailscale"
          : endpoint?.routeKind === "public"
            ? "HTTPS"
            : null;

  const authTone: BadgeTone =
    status?.authStatus === "authenticated"
      ? "ok"
      : status?.authStatus === "signing_in"
        ? "warn"
        : connected
          ? "danger"
          : "neutral";

  const authLabel =
    status?.authStatus === "authenticated"
      ? "Signed in"
      : status?.authStatus === "signing_in"
        ? "Signing in"
        : connected
          ? "Sign-in needed"
          : "Disconnected";

  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: connected ? THEME.border : THEME.dangerBorder,
        cornerRadius: 18,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
          <View
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
            }}
            style={{
              background: connected ? THEME.accentBg : THEME.surface2,
              borderColor: connected ? THEME.accentBorder : THEME.border,
              cornerRadius: 10,
            }}
          >
            <Icon
              name="sparkles"
              size={16}
              color={connected ? THEME.accent : THEME.inkMuted}
            />
          </View>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={15}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {endpoint ? endpoint.hostName : "Antigravity Host"}
            </Text>
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {endpoint
                ? `${transportLabel}${routeLabel ? ` · ${routeLabel}` : ""} · ${endpoint.rttMs}ms`
                : "Not connected to a computer"}
            </Text>
          </View>
        </View>

        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onRefresh();
          }}
          accessibilityTitle="Refresh Antigravity status"
          layout={{
            width: 32,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface2,
            borderColor: THEME.border,
            cornerRadius: 999,
          }}
        >
          <Icon
            name="arrow.clockwise"
            size={14}
            color={props.loading ? THEME.accent : THEME.inkSecondary}
          />
        </Pressable>
      </View>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <PillBadge label={authLabel} tone={authTone} mono={false} />
        {status?.version ? (
          <PillBadge
            label={`agy ${status.version}`}
            tone={status.minVersionMet ? "accent" : "warn"}
            mono={true}
          />
        ) : null}
        {status?.tier ? (
          <PillBadge label={status.tier.name} tone="neutral" mono={false} />
        ) : null}
        {status?.defaultMode ? (
          <PillBadge
            label={ANTIGRAVITY_MODE_META[status.defaultMode].shortLabel}
            tone="neutral"
            mono={true}
          />
        ) : null}
      </View>

      {status?.accountEmail ? (
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {status.accountEmail}
        </Text>
      ) : null}

      {props.error ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: THEME.dangerBg,
            borderColor: THEME.dangerBorder,
            cornerRadius: 10,
          }}
        >
          <Icon name="exclamationmark.triangle" size={14} color={THEME.danger} />
          <Text
            color={THEME.danger}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            lineHeight={17}
            layout={{ flex: 1 }}
          >
            {props.error}
          </Text>
        </View>
      ) : null}

      {props.onConfigureBridge ? (
        <View layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {endpoint ? endpoint.baseUrl : "Loopback / LAN / Tailscale"}
          </Text>
          <Pressable
            onPress={() => {
              triggerHaptic("light");
              props.onConfigureBridge?.();
            }}
            accessibilityTitle="Configure bridge endpoint"
            layout={{ paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 }}
            style={{
              background: THEME.surface2,
              borderColor: THEME.border,
              cornerRadius: 999,
            }}
          >
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.sans.medium}
              fontSize={12}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Bridge URL
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 2. Live Quota Windows Card (`agy usage --json` — Gemini & Claude/GPT 5h/Weekly)
// ---------------------------------------------------------------------------

export function AntigravityQuotaCard(props: {
  readonly buckets: ReadonlyArray<AntigravityQuotaBucket>;
  readonly message?: string | null;
  readonly upgradeUri?: string | null;
  readonly onRefresh?: () => void;
}) {
  if (props.buckets.length === 0 && !props.message) return null;

  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 18,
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
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Icon name="chart.bar" size={14} color={THEME.accent} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={14}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Account Quota
          </Text>
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {props.upgradeUri ? (
            <Pressable
              onPress={() => {
                triggerHaptic("light");
                openExternalUrl(props.upgradeUri!);
              }}
              accessibilityTitle="Manage Google AI plan"
            >
              <Text
                color={THEME.accent}
                font={PSIONIC_FONTS.sans.medium}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Plans
              </Text>
            </Pressable>
          ) : null}
          {props.onRefresh ? (
            <Pressable
              onPress={() => {
                triggerHaptic("light");
                props.onRefresh?.();
              }}
              accessibilityTitle="Refresh quota"
            >
              <Icon name="arrow.clockwise" size={13} color={THEME.inkMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {props.buckets.length > 0 ? (
        <View layout={{ gap: 10 }}>
          {props.buckets.map((bucket) => {
            const fillColor =
              bucket.usedPercent >= 90
                ? THEME.danger
                : bucket.usedPercent >= 70
                  ? THEME.warn
                  : THEME.accent;
            const pct = Math.max(0, Math.min(100, bucket.usedPercent));
            return (
              <View key={bucket.id} layout={{ gap: 5 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    color={THEME.inkPrimary}
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={13}
                    numberOfLines={1}
                    iosRenderer="core-text"
                    layout={{ flex: 1 }}
                  >
                    {bucket.label}
                  </Text>
                  <Text
                    color={fillColor}
                    font={PSIONIC_FONTS.mono.medium}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {`${pct}% used`}
                  </Text>
                </View>

                <View
                  layout={{ height: 6, overflow: "hidden" }}
                  style={{ background: THEME.surface2, cornerRadius: 999 }}
                >
                  <View
                    layout={{ height: 6, width: `${Math.max(2, pct)}%` }}
                    style={{ background: fillColor, cornerRadius: 999 }}
                  />
                </View>

                <Text
                  color={THEME.inkMuted}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {formatQuotaResetCountdown(bucket.resetsAt)}
                </Text>
              </View>
            );
          })}
        </View>
      ) : props.message ? (
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={12}
          lineHeight={17}
        >
          {props.message}
        </Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 3. Remote Google OAuth Login & Code-Paste Card (`agy acp --login`)
// ---------------------------------------------------------------------------

export function AntigravityOAuthCard(props: {
  readonly authorizationUrl: string | null;
  readonly requiresCodePaste: boolean;
  readonly busy?: boolean;
  readonly notice?: string | null;
  readonly onStartLogin: () => void;
  readonly onSubmitCode: (code: string) => void;
}) {
  const [code, setCode] = useState("");

  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.warnBorder,
        cornerRadius: 18,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="lock.open" size={15} color={THEME.warn} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={14}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          Google Account Sign-In Required
        </Text>
      </View>

      <Text
        color={THEME.inkSecondary}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={13}
        lineHeight={18}
      >
        {props.notice ??
          "Sign in with Google on your paired computer to unlock Antigravity models and live quota."}
      </Text>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          label={props.busy ? "Starting…" : "Sign in with Google"}
          variant="primary"
          size="sm"
          disabled={props.busy}
          onPress={() => {
            triggerHaptic("medium");
            props.onStartLogin();
          }}
        />
        {props.authorizationUrl ? (
          <Button
            label="Open Google Link"
            variant="accent"
            size="sm"
            onPress={() => {
              triggerHaptic("light");
              openExternalUrl(props.authorizationUrl!);
            }}
          />
        ) : null}
      </View>

      {props.requiresCodePaste || props.authorizationUrl ? (
        <View layout={{ gap: 8, paddingTop: 4 }}>
          <TextInput
            placeholder="Paste authorization code or redirect URL"
            defaultValue={code}
            onTextChanged={(ev) => setCode(ev.text)}
            layout={{ height: 38, paddingHorizontal: 10 }}
          />
          <Button
            label="Complete Sign-In"
            variant="secondary"
            size="sm"
            disabled={!code.trim() || props.busy}
            onPress={() => {
              triggerHaptic("success");
              props.onSubmitCode(code.trim());
              setCode("");
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 4. Interactive Approval Card (`session/request_permission` — Cmd/Edit/Browser/MCP)
// ---------------------------------------------------------------------------

const APPROVAL_KIND_META: Record<
  AntigravityPendingApproval["kind"],
  { readonly icon: string; readonly label: string; readonly color: string }
> = {
  command: { icon: "terminal", label: "Command", color: THEME.warn },
  edit: { icon: "pencil", label: "File Edit", color: THEME.ok },
  browser: { icon: "browser.app", label: "Browser", color: THEME.accent },
  mcp: { icon: "cable.connector", label: "MCP Tool", color: THEME.accent },
  read: { icon: "doc.text", label: "File Read", color: THEME.inkSecondary },
  other: { icon: "checkmark.shield", label: "Action", color: THEME.warn },
};

export function AntigravityApprovalCard(props: {
  readonly approval: AntigravityPendingApproval;
  readonly busy?: boolean;
  readonly onResolve: (
    requestId: string,
    option: AntigravityApprovalOption,
  ) => void;
}) {
  const { approval } = props;
  const meta = APPROVAL_KIND_META[approval.kind];
  const resolved = approval.decision !== undefined;

  if (resolved) {
    const isDenied =
      approval.decision === "reject_once" || approval.decision === "reject_always";
    return (
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderWidth: 1,
        }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 16,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <PillBadge
            label={isDenied ? "DENIED" : approval.decision === "allow_always" ? "ALWAYS" : "ALLOWED"}
            tone={isDenied ? "danger" : "ok"}
            mono={true}
          />
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {approval.title}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: approval.securityWarning ? THEME.dangerBorder : THEME.warnBorder,
        cornerRadius: 18,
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
          <Icon name={meta.icon} size={15} color={meta.color} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={14}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {approval.title}
          </Text>
        </View>
        <PillBadge label={meta.label} tone="warn" mono={true} />
      </View>

      {approval.securityWarning ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: THEME.dangerBg,
            borderColor: THEME.dangerBorder,
            cornerRadius: 10,
          }}
        >
          <Icon name="exclamationmark.shield" size={14} color={THEME.danger} />
          <Text
            color={THEME.danger}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={12}
            lineHeight={17}
            layout={{ flex: 1 }}
          >
            {approval.securityWarning}
          </Text>
        </View>
      ) : null}

      <View
        layout={{ paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1 }}
        style={{
          background: THEME.surface0,
          borderColor: THEME.separator,
          cornerRadius: 12,
        }}
      >
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={12}
          lineHeight={17}
        >
          {approval.commandOrTarget}
        </Text>
      </View>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {approval.options.map((opt) => {
          const variant =
            opt.kind === "allow_once"
              ? "primary"
              : opt.kind === "allow_always"
                ? "accent"
                : "danger";
          return (
            <Button
              key={opt.optionId}
              label={opt.label}
              variant={variant}
              size="sm"
              disabled={props.busy}
              onPress={() => {
                triggerHaptic(
                  opt.kind.startsWith("reject") ? "warning" : "medium",
                );
                props.onResolve(approval.requestId, opt);
              }}
            />
          );
        })}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 5. Interactive Question Card (`elicitation/create` + `interaction_*`)
// ---------------------------------------------------------------------------

export function AntigravityQuestionCard(props: {
  readonly question: AntigravityPendingQuestion;
  readonly busy?: boolean;
  readonly onAnswer: (
    requestId: string,
    answer: { readonly optionId?: string; readonly text?: string },
  ) => void;
}) {
  const { question } = props;
  const [customText, setCustomText] = useState("");
  const answered = Boolean(question.selectedOptionId || question.customAnswer);

  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: answered ? THEME.border : THEME.accentBorder,
        cornerRadius: 18,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name="bubble.left" size={14} color={THEME.accent} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={14}
          lineHeight={20}
          layout={{ flex: 1 }}
        >
          {question.prompt}
        </Text>
      </View>

      {question.options.length > 0 ? (
        <View layout={{ gap: 7 }}>
          {question.options.map((opt) => {
            const isSelected = question.selectedOptionId === opt.id;
            return (
              <Pressable
                key={opt.id}
                disabled={answered || props.busy}
                onPress={() => {
                  triggerHaptic("medium");
                  props.onAnswer(question.requestId, { optionId: opt.id, text: opt.label });
                }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderWidth: 1,
                }}
                style={{
                  background: isSelected ? THEME.surface2 : THEME.surface0,
                  borderColor: isSelected ? "#FFFFFF" : THEME.separator,
                  cornerRadius: 12,
                  opacity: answered && !isSelected ? 0.45 : 1,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text
                    color={THEME.inkPrimary}
                    font={isSelected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
                    fontSize={13}
                    lineHeight={18}
                  >
                    {opt.label}
                  </Text>
                  {opt.description ? (
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.sans.regular}
                      fontSize={11}
                      lineHeight={15}
                    >
                      {opt.description}
                    </Text>
                  ) : null}
                </View>
                {isSelected ? <Icon name="checkmark" size={14} color="#FFFFFF" /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {!answered && question.allowFreeform ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            layout={{ flex: 1, paddingHorizontal: 10, borderWidth: 1 }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.border,
              cornerRadius: 12,
            }}
          >
            <TextInput
              placeholder="Type a custom answer…"
              defaultValue={customText}
              onTextChanged={(ev) => setCustomText(ev.text)}
              layout={{ height: 36 }}
            />
          </View>
          <Button
            label="Send"
            variant="primary"
            size="sm"
            disabled={!customText.trim() || props.busy}
            onPress={() => {
              triggerHaptic("medium");
              props.onAnswer(question.requestId, { text: customText.trim() });
              setCustomText("");
            }}
          />
        </View>
      ) : null}

      {answered && question.customAnswer && !question.selectedOptionId ? (
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={12}
        >
          {`Answered: ${question.customAnswer}`}
        </Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 6. Plan Checklist Card (`plan` + `Run update_steps`)
// ---------------------------------------------------------------------------

export function AntigravityPlanCard(props: {
  readonly steps: ReadonlyArray<AntigravityPlanStep>;
}) {
  const [expanded, setExpanded] = useState(true);
  const doneCount = props.steps.filter((s) => s.status === "completed").length;

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 16,
      }}
    >
      <Pressable
        onPress={() => {
          triggerHaptic("light");
          setExpanded((v) => !v);
        }}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 11,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Icon name="list.bullet" size={14} color={THEME.accent} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Implementation Plan
          </Text>
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <PillBadge
            label={`${doneCount}/${props.steps.length}`}
            tone={doneCount === props.steps.length ? "ok" : "accent"}
            mono={true}
          />
          <Icon
            name={expanded ? "chevron.down" : "chevron.right"}
            size={11}
            color={THEME.inkMuted}
          />
        </View>
      </Pressable>

      {expanded ? (
        <View layout={{ paddingHorizontal: 14, paddingBottom: 12, gap: 7 }}>
          <View layout={{ height: 1, marginBottom: 4 }} style={{ background: THEME.separator }} />
          {props.steps.map((step) => {
            const icon =
              step.status === "completed"
                ? "checkmark.circle.fill"
                : step.status === "in_progress"
                  ? "circle.dashed"
                  : step.status === "failed"
                    ? "exclamationmark.circle.fill"
                    : "circle.fill";
            const color =
              step.status === "completed"
                ? THEME.ok
                : step.status === "in_progress"
                  ? THEME.accent
                  : step.status === "failed"
                    ? THEME.danger
                    : THEME.inkMuted;
            return (
              <View
                key={step.id}
                layout={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}
              >
                <View layout={{ paddingTop: 2 }}>
                  <Icon name={icon} size={13} color={color} />
                </View>
                <Text
                  color={step.status === "completed" ? THEME.inkSecondary : THEME.inkPrimary}
                  font={
                    step.status === "in_progress"
                      ? PSIONIC_FONTS.sans.semibold
                      : PSIONIC_FONTS.sans.regular
                  }
                  fontSize={13}
                  lineHeight={18}
                  layout={{ flex: 1 }}
                >
                  {step.title}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 7. Subagent Work Shelf (Read-Only Detached Subagents)
// ---------------------------------------------------------------------------

export function AntigravitySubagentShelf(props: {
  readonly subagents: ReadonlyArray<AntigravitySubagentState>;
}) {
  const [open, setOpen] = useState(false);
  if (props.subagents.length === 0) return null;

  const runningCount = props.subagents.filter((s) => s.status === "running").length;

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: runningCount > 0 ? THEME.accentBorder : THEME.border,
        cornerRadius: 14,
      }}
    >
      <Pressable
        onPress={() => {
          triggerHaptic("light");
          setOpen((v) => !v);
        }}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 9,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Icon name="bolt.circle" size={14} color={runningCount > 0 ? THEME.accent : THEME.inkSecondary} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {`Subagent Work · ${props.subagents.length}`}
          </Text>
          {runningCount > 0 ? (
            <PillBadge label={`${runningCount} active`} tone="accent" mono={true} />
          ) : null}
        </View>
        <Icon name={open ? "chevron.down" : "chevron.right"} size={11} color={THEME.inkMuted} />
      </Pressable>

      {open ? (
        <View layout={{ paddingHorizontal: 12, paddingBottom: 10, gap: 6 }}>
          <View layout={{ height: 1, marginBottom: 2 }} style={{ background: THEME.separator }} />
          {props.subagents.map((sub) => {
            const tone: BadgeTone =
              sub.status === "running"
                ? "accent"
                : sub.status === "completed"
                  ? "ok"
                  : sub.status === "killed"
                    ? "warn"
                    : "danger";
            return (
              <View
                key={sub.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingVertical: 4,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text
                    color={THEME.inkPrimary}
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {sub.role}
                  </Text>
                  {sub.currentAction ? (
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={11}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {`${sub.currentAction} · ${sub.toolCount} calls`}
                    </Text>
                  ) : null}
                </View>
                <PillBadge label={sub.status} tone={tone} mono={true} />
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 8. Soft Quota Banner + Context Window Bar
// ---------------------------------------------------------------------------

export function AntigravitySoftQuotaBanner(props: {
  readonly notice: AntigravitySoftQuotaNotice;
  readonly onSwitchModel?: () => void;
}) {
  return (
    <View
      layout={{ padding: 12, gap: 8, borderWidth: 1 }}
      style={{
        background: THEME.warnBg,
        borderColor: THEME.warnBorder,
        cornerRadius: 14,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="exclamationmark.triangle" size={14} color={THEME.warn} />
        <Text
          color={THEME.warn}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          Model Quota Window Paused
        </Text>
        <Text
          color={THEME.warn}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.notice.resetsInLabel
            ? `Resets in ${props.notice.resetsInLabel}`
            : formatQuotaResetCountdown(props.notice.resetsAtMs)}
        </Text>
      </View>
      <Text
        color={THEME.inkSecondary}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        lineHeight={17}
      >
        {props.notice.message}
      </Text>
      {props.onSwitchModel ? (
        <Button
          label="Switch Model"
          variant="secondary"
          size="sm"
          onPress={() => {
            triggerHaptic("light");
            props.onSwitchModel?.();
          }}
        />
      ) : null}
    </View>
  );
}

export function AntigravityContextPill(props: {
  readonly usage: AntigravityUsageSnapshot | null;
}) {
  if (!props.usage || props.usage.contextWindowSize <= 0) return null;
  const pct = Math.min(
    100,
    Math.round((props.usage.contextUsedTokens / props.usage.contextWindowSize) * 100),
  );
  const usedK = Math.round(props.usage.contextUsedTokens / 1000);
  const sizeK = Math.round(props.usage.contextWindowSize / 1000);
  const tone: BadgeTone = pct >= 85 ? "danger" : pct >= 65 ? "warn" : "neutral";
  return <PillBadge label={`${usedK}k/${sizeK}k · ${pct}%`} tone={tone} mono={true} />;
}

export function AntigravityModeBadge(props: {
  readonly mode: AntigravityExecutionMode;
}) {
  const tone: BadgeTone =
    props.mode === "plan"
      ? "accent"
      : props.mode === "auto"
        ? "ok"
        : props.mode === "accept-edits"
          ? "warn"
          : "neutral";
  return (
    <PillBadge
      label={ANTIGRAVITY_MODE_META[props.mode].shortLabel}
      tone={tone}
      mono={true}
    />
  );
}
