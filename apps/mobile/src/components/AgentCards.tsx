import { type ReactNode, useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import {
  acceptScheduleProposal,
  type AcceptScheduleProposalResult,
  type ChoiceCardModel,
  type ChoiceLetter,
  type ChoiceOption,
  type CitationChipModel,
  type ConnectorAuthCardModel,
  type PlanChecklistModel,
  type PlanStepStatus,
  type ScheduleProposalCardModel,
  type ScheduleProposalStatus,
  type ScheduleProposalTarget,
  type UserReactionEmoji,
} from "../host/agentCards.ts";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { openExternalUrl, triggerHaptic } from "../ui/haptics.ts";
import { FileIcon, Icon, OpenAIIcon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface LiveChoiceCardProps {
  readonly card: ChoiceCardModel;
  readonly onSelect?: (
    letter: ChoiceLetter,
    option: ChoiceOption,
    card: ChoiceCardModel,
  ) => void;
  readonly disabled?: boolean;
}

/**
 * Interactive A/B/C/D decision card (`IMG_5597` / `IMG_5601`).
 * Tapping any lettered row triggers tactile feedback, submits immediately,
 * and locks the card with the selected letter badge highlighted in `#FFFFFF` / `#000000`.
 */
export function LiveChoiceCard(props: LiveChoiceCardProps) {
  const [localSelected, setLocalSelected] = useState<ChoiceLetter | undefined>(
    props.card.selectedLetter,
  );

  useEffect(() => {
    setLocalSelected(props.card.selectedLetter);
  }, [props.card.id, props.card.selectedLetter]);

  const selectedLetter = props.card.selectedLetter ?? localSelected;
  const isLocked = selectedLetter !== undefined || props.disabled === true;

  const handleSelect = (option: ChoiceOption) => {
    if (isLocked) return;
    triggerHaptic("medium");
    setLocalSelected(option.letter);
    props.onSelect?.(option.letter, option, props.card);
  };

  return (
    <View layout={{ gap: 6 }}>
      <View
        layout={{ padding: 15, gap: 12, borderWidth: 1 }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 20,
        }}
      >
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={16}
          lineHeight={22}
        >
          {props.card.question}
        </Text>

        <View layout={{ gap: 8 }}>
          {props.card.options.map((option) => {
            const isSelected = selectedLetter === option.letter;
            const isDimmed = selectedLetter !== undefined && !isSelected;
            return (
              <Pressable
                key={option.letter}
                disabled={isLocked}
                onPress={() => handleSelect(option)}
                accessibilityTitle={`Option ${option.letter}: ${option.label}`}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 11,
                  paddingHorizontal: 11,
                  paddingVertical: 10,
                  borderWidth: 1,
                }}
                style={{
                  background: isSelected ? THEME.surface2 : THEME.surface0,
                  borderColor: isSelected ? "#FFFFFF" : THEME.separator,
                  cornerRadius: 13,
                  opacity: isDimmed ? 0.45 : 1,
                }}
              >
                <View
                  layout={{
                    width: 26,
                    height: 26,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  style={{
                    background: isSelected ? "#FFFFFF" : THEME.surface2,
                    cornerRadius: 8,
                  }}
                >
                  <Text
                    color={isSelected ? "#000000" : THEME.inkSecondary}
                    font={PSIONIC_FONTS.mono.bold}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {option.letter}
                  </Text>
                </View>

                <View layout={{ flex: 1, gap: 2 }}>
                  <Text
                    color={isSelected ? THEME.inkPrimary : THEME.inkSecondary}
                    font={isSelected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
                    fontSize={14}
                    lineHeight={20}
                  >
                    {option.label}
                  </Text>
                  {option.detail ? (
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.sans.regular}
                      fontSize={12}
                      lineHeight={17}
                    >
                      {option.detail}
                    </Text>
                  ) : null}
                </View>

                {isSelected ? (
                  <Icon name="checkmark" size={14} color="#FFFFFF" />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        layout={{ paddingLeft: 6 }}
      >
        {selectedLetter ? `Selected ${selectedLetter}` : "Or answer in the chat below"}
      </Text>
    </View>
  );
}

interface ConnectorBrandVisual {
  readonly bg: string;
  readonly renderIcon: () => ReactNode;
}

function resolveConnectorVisual(connectorId: string): ConnectorBrandVisual {
  const norm = connectorId.trim().toLowerCase();
  if (norm.includes("github")) {
    return {
      bg: "#1F242D",
      renderIcon: () => <Icon name="sourcecontrol.github" size={22} color="#FFFFFF" />,
    };
  }
  if (norm.includes("linear")) {
    return {
      bg: "#1C1F33",
      renderIcon: () => <OpenAIIcon name="linear" size={22} />,
    };
  }
  if (norm.includes("jira")) {
    return {
      bg: "#162A4D",
      renderIcon: () => <OpenAIIcon name="jira" size={22} />,
    };
  }
  if (norm.includes("gmail")) {
    return {
      bg: "#B91C1C",
      renderIcon: () => <OpenAIIcon name="mail" size={21} color="#FFFFFF" />,
    };
  }
  if (norm.includes("outlook") || norm.includes("mail")) {
    return {
      bg: "#0369A1",
      renderIcon: () => <OpenAIIcon name="mail" size={21} color="#FFFFFF" />,
    };
  }
  if (norm.includes("calendar")) {
    return {
      bg: "#1D4ED8",
      renderIcon: () => <OpenAIIcon name="calendar" size={21} color="#FFFFFF" />,
    };
  }
  if (norm.includes("slack")) {
    return {
      bg: "#4A154B",
      renderIcon: () => <OpenAIIcon name="chat" size={21} color="#FFFFFF" />,
    };
  }
  if (norm.includes("notion")) {
    return {
      bg: "#23262F",
      renderIcon: () => <OpenAIIcon name="document" size={21} color="#FFFFFF" />,
    };
  }
  if (norm.includes("drive")) {
    return {
      bg: "#1E40AF",
      renderIcon: () => <Icon name="folder.fill" size={20} color="#FFFFFF" />,
    };
  }
  if (norm.includes("health")) {
    return {
      bg: "#BE123C",
      renderIcon: () => <OpenAIIcon name="health" size={21} color="#FFFFFF" />,
    };
  }
  return {
    bg: THEME.surface2,
    renderIcon: () => <OpenAIIcon name="connect" size={21} color={THEME.inkPrimary} />,
  };
}

export interface LiveConnectorAuthCardProps {
  readonly card: ConnectorAuthCardModel;
  readonly onAuthorize?: (
    card: ConnectorAuthCardModel,
  ) => void | boolean | Promise<void | boolean>;
  readonly onManage?: (card: ConnectorAuthCardModel) => void;
}

/**
 * Inline Connector Authorization Card (`IMG_5594` / `IMG_5595`).
 * Displays a 44×44 rounded provider icon, verified `#3B82F6` badge, contextual pitch,
 * status footer (`Not connected yet` → `✓ Connected`), and white pill `Authorize` → `Manage` CTA.
 */
export function LiveConnectorAuthCard(props: LiveConnectorAuthCardProps) {
  const [connected, setConnected] = useState(props.card.connected);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setConnected(props.card.connected);
    setPending(false);
  }, [props.card.id, props.card.connected]);

  const visual = resolveConnectorVisual(props.card.connectorId);

  const handleAction = async () => {
    if (pending) return;
    if (connected) {
      triggerHaptic("light");
      props.onManage?.(props.card);
      return;
    }

    triggerHaptic("medium");
    if (props.onAuthorize) {
      setPending(true);
      try {
        const result = await props.onAuthorize(props.card);
        if (result !== false) {
          setConnected(true);
          triggerHaptic("success");
        }
      } finally {
        setPending(false);
      }
      return;
    }

    if (props.card.authUrl) {
      openExternalUrl(props.card.authUrl);
    }
    setConnected(true);
    triggerHaptic("success");
  };

  return (
    <View
      layout={{ padding: 15, gap: 14, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 20,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <View
          layout={{
            width: 44,
            height: 44,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: visual.bg,
            borderColor: THEME.borderStrong,
            cornerRadius: 12,
          }}
        >
          {visual.renderIcon()}
        </View>

        <View layout={{ flex: 1, gap: 4 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={16}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {props.card.name}
            </Text>
            {props.card.verified ? (
              <View
                layout={{
                  width: 17,
                  height: 17,
                  alignItems: "center",
                  justifyContent: "center",
                }}
                style={{ background: THEME.verified, cornerRadius: 999 }}
              >
                <Icon name="checkmark" size={10} color="#FFFFFF" />
              </View>
            ) : null}
          </View>
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={14}
            lineHeight={20}
            numberOfLines={2}
          >
            {props.card.pitch}
          </Text>
        </View>
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          {connected ? (
            <Icon name="checkmark.circle.fill" size={15} color={THEME.ok} />
          ) : (
            <Icon name="circle" size={13} color={THEME.inkMuted} />
          )}
          <Text
            color={connected ? THEME.ok : THEME.inkMuted}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {connected ? "Connected" : pending ? "Authorizing..." : "Not connected yet"}
          </Text>
        </View>

        <Button
          label={connected ? "Manage" : pending ? "Authorizing" : "Authorize"}
          variant={connected ? "secondary" : "primary"}
          size="sm"
          disabled={pending}
          onPress={() => {
            void handleAction();
          }}
        />
      </View>
    </View>
  );
}

export interface LiveScheduleProposalCardProps {
  readonly card: ScheduleProposalCardModel;
  readonly target?: ScheduleProposalTarget;
  readonly onAccept?: (
    card: ScheduleProposalCardModel,
  ) => void | AcceptScheduleProposalResult | Promise<void | AcceptScheduleProposalResult>;
  readonly onDismiss?: (card: ScheduleProposalCardModel) => void;
}

/**
 * Proactive Scheduled Automation Proposal Card (`IMG_5599` / `IMG_5600`).
 * Top-right `×` dismiss, plain-English recurring summary, lettered `A` accept / `B Not now` rows,
 * and live accepted confirmation state wired to Cloud Agents / daemon cron endpoints.
 */
export function LiveScheduleProposalCard(props: LiveScheduleProposalCardProps) {
  const [status, setStatus] = useState<ScheduleProposalStatus>(props.card.status);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setStatus(props.card.status);
    setSubmitting(false);
    setErrorMessage(null);
  }, [props.card.id, props.card.status]);

  if (status === "dismissed") return null;

  const handleDismiss = () => {
    if (submitting) return;
    triggerHaptic("light");
    setStatus("dismissed");
    props.onDismiss?.(props.card);
  };

  const handleAccept = async () => {
    if (submitting || status === "accepted") return;
    triggerHaptic("medium");
    setErrorMessage(null);
    setSubmitting(true);
    try {
      if (props.onAccept) {
        const res = await props.onAccept(props.card);
        if (res && typeof res === "object" && "ok" in res && !res.ok) {
          setErrorMessage(res.error ?? "Could not schedule routine.");
          triggerHaptic("error");
          return;
        }
      } else if (props.target) {
        const res = await acceptScheduleProposal(props.target, props.card);
        if (!res.ok) {
          setErrorMessage(res.error ?? "Could not schedule routine.");
          triggerHaptic("error");
          return;
        }
      }
      setStatus("accepted");
      triggerHaptic("success");
    } finally {
      setSubmitting(false);
    }
  };

  if (status === "accepted") {
    return (
      <View
        layout={{ padding: 15, gap: 10, borderWidth: 1 }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.okBorder,
          cornerRadius: 20,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="checkmark.circle.fill" size={16} color={THEME.ok} />
          <Text
            color={THEME.ok}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={14}
            layout={{ flex: 1 }}
          >
            Scheduled · {props.card.cadenceLabel}
          </Text>
          <View
            layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.separator,
              cornerRadius: 8,
            }}
          >
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {props.card.cronExpression}
            </Text>
          </View>
        </View>
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={14}
          lineHeight={20}
        >
          {props.card.summary}
        </Text>
      </View>
    );
  }

  return (
    <View layout={{ gap: 6 }}>
      <View
        layout={{ padding: 15, gap: 12, borderWidth: 1 }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 20,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View layout={{ flex: 1, gap: 6 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <OpenAIIcon name="clock" size={14} color={THEME.accent} />
              <Text
                color={THEME.inkMuted}
                font={PSIONIC_FONTS.mono.regular}
                fontSize={11}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {props.card.cronExpression}
              </Text>
            </View>
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={15}
              lineHeight={21}
            >
              {props.card.summary}
            </Text>
          </View>

          <Pressable
            onPress={handleDismiss}
            disabled={submitting}
            accessibilityTitle="Dismiss schedule proposal"
            layout={{
              width: 28,
              height: 28,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{ background: THEME.surface2, cornerRadius: 999 }}
          >
            <Icon name="xmark" size={12} color={THEME.inkSecondary} />
          </Pressable>
        </View>

        <View layout={{ gap: 8 }}>
          <Pressable
            onPress={() => {
              void handleAccept();
            }}
            disabled={submitting}
            accessibilityTitle={`Accept schedule: ${props.card.cadenceLabel}`}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 11,
              paddingHorizontal: 11,
              paddingVertical: 10,
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.borderStrong,
              cornerRadius: 13,
              opacity: submitting ? 0.6 : 1,
            }}
          >
            <View
              layout={{
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{ background: "#FFFFFF", cornerRadius: 8 }}
            >
              <Text
                color="#000000"
                font={PSIONIC_FONTS.mono.bold}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                A
              </Text>
            </View>
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.medium}
              fontSize={14}
              layout={{ flex: 1 }}
            >
              {submitting ? "Scheduling..." : props.card.cadenceLabel}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleDismiss}
            disabled={submitting}
            accessibilityTitle="Not now"
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 11,
              paddingHorizontal: 11,
              paddingVertical: 10,
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.separator,
              cornerRadius: 13,
              opacity: submitting ? 0.5 : 1,
            }}
          >
            <View
              layout={{
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{ background: THEME.surface2, cornerRadius: 8 }}
            >
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.mono.bold}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                B
              </Text>
            </View>
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.sans.medium}
              fontSize={14}
              layout={{ flex: 1 }}
            >
              Not now
            </Text>
          </Pressable>
        </View>

        {errorMessage ? (
          <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={12}>
            {errorMessage}
          </Text>
        ) : null}
      </View>

      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        layout={{ paddingLeft: 6 }}
      >
        Or answer in the chat below
      </Text>
    </View>
  );
}

export interface InlineCitationChipRowProps {
  readonly chips: ReadonlyArray<CitationChipModel>;
  readonly onOpenFile?: (filePath: string, chip: CitationChipModel) => void;
  readonly onPress?: (chip: CitationChipModel) => void;
}

function renderCitationIcon(chip: CitationChipModel) {
  switch (chip.kind) {
    case "github":
      return <Icon name="sourcecontrol.github" size={13} color={THEME.inkPrimary} />;
    case "linear":
      return <OpenAIIcon name="linear" size={13} />;
    case "slack":
      return <OpenAIIcon name="chat" size={13} color={THEME.accent} />;
    case "notion":
      return <OpenAIIcon name="document" size={13} color={THEME.inkPrimary} />;
    case "web":
      return <OpenAIIcon name="globe" size={13} color={THEME.accent} />;
    case "file":
      return <FileIcon path={chip.filePath ?? chip.label} size={13} />;
  }
}

function isMonospaceCitationLabel(chip: CitationChipModel): boolean {
  if (chip.kind === "file") return true;
  return /^(?:#\d+|[A-Z]{2,10}-\d+)$/.test(chip.label.trim());
}

/**
 * Horizontal / wrapped row of source-icon citation pills (`IMG_5599`):
 * `[ProviderIcon] #15071` and `[FileIcon] src/App.tsx`.
 * Opens URLs via `OABridge.openUrl` or invokes `onOpenFile(path)`.
 */
export function InlineCitationChipRow(props: InlineCitationChipRowProps) {
  if (props.chips.length === 0) return null;

  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {props.chips.map((chip, idx) => {
        const useMono = isMonospaceCitationLabel(chip);
        return (
          <Pressable
            key={`${chip.kind}:${chip.label}:${chip.url ?? chip.filePath ?? idx}`}
            accessibilityTitle={`Open ${chip.label}`}
            onPress={() => {
              triggerHaptic("light");
              if (chip.kind === "file" && chip.filePath) {
                props.onOpenFile?.(chip.filePath, chip);
                props.onPress?.(chip);
                return;
              }
              if (chip.url) {
                openExternalUrl(chip.url);
              }
              props.onPress?.(chip);
            }}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface2,
              borderColor: THEME.borderStrong,
              cornerRadius: 9,
            }}
          >
            {renderCitationIcon(chip)}
            <Text
              color={THEME.inkPrimary}
              font={useMono ? PSIONIC_FONTS.mono.medium : PSIONIC_FONTS.sans.medium}
              fontSize={12}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {chip.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export interface PlanChecklistCardProps {
  readonly card: PlanChecklistModel;
  readonly defaultExpanded?: boolean;
}

function PlanStepIndicator(props: { readonly status: PlanStepStatus; readonly pulse: boolean }) {
  switch (props.status) {
    case "done":
      return <Icon name="checkmark.circle.fill" size={16} color={THEME.ok} />;
    case "in_progress":
      return (
        <View
          layout={{
            width: 16,
            height: 16,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.accentBg,
            borderColor: THEME.accent,
            cornerRadius: 999,
            opacity: props.pulse ? 1 : 0.55,
          }}
        >
          <Icon name="arrow.clockwise" size={10} color={THEME.accent} />
        </View>
      );
    case "failed":
      return <Icon name="xmark.circle.fill" size={16} color={THEME.danger} />;
    case "skipped":
      return <Icon name="minus.circle" size={16} color={THEME.inkMuted} />;
    case "pending":
      return <Icon name="circle" size={15} color={THEME.inkMuted} />;
  }
}

/**
 * Clean collapsible `Plan · N/M done` progress checklist with live checkmarks
 * and active pulsing step indicators for `update_steps` / `TodoWrite` progress.
 */
export function PlanChecklistCard(props: PlanChecklistCardProps) {
  const hasActiveStep = props.card.steps.some((s) => s.status === "in_progress");
  const allDone = props.card.totalCount > 0 && props.card.doneCount === props.card.totalCount;
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? !allDone);
  const [pulse, setPulse] = useState(true);

  useEffect(() => {
    if (!hasActiveStep) return;
    const id = setInterval(() => {
      setPulse((prev) => !prev);
    }, 600);
    return () => clearInterval(id);
  }, [hasActiveStep]);

  const remaining = Math.max(0, props.card.totalCount - props.card.doneCount);

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: allDone ? THEME.okBorder : THEME.border,
        cornerRadius: 18,
      }}
    >
      <Pressable
        onPress={() => {
          triggerHaptic("light");
          setExpanded((v) => !v);
        }}
        accessibilityTitle={`Plan ${props.card.doneCount} of ${props.card.totalCount} done`}
        layout={{
          gap: 9,
          paddingHorizontal: 14,
          paddingVertical: 12,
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
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <Icon
              name={allDone ? "checkmark.circle.fill" : "list.bullet"}
              size={15}
              color={allDone ? THEME.ok : THEME.accent}
            />
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={14}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {props.card.title ?? "Plan"}
            </Text>
            <Text
              color={allDone ? THEME.ok : THEME.inkSecondary}
              font={PSIONIC_FONTS.mono.medium}
              fontSize={12}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {`· ${props.card.doneCount}/${props.card.totalCount} done`}
            </Text>
          </View>

          <Icon
            name={expanded ? "chevron.down" : "chevron.right"}
            size={12}
            color={THEME.inkMuted}
          />
        </View>

        {props.card.totalCount > 0 ? (
          <View
            layout={{ flexDirection: "row", height: 3, overflow: "hidden" }}
            style={{ background: THEME.surface2, cornerRadius: 999 }}
          >
            {props.card.doneCount > 0 ? (
              <View
                layout={{ flex: props.card.doneCount }}
                style={{ background: allDone ? THEME.ok : THEME.accent }}
              />
            ) : null}
            {remaining > 0 ? <View layout={{ flex: remaining }} /> : null}
          </View>
        ) : null}
      </Pressable>

      {!expanded ? null : (
        <View>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View layout={{ paddingHorizontal: 14, paddingVertical: 10, gap: 9 }}>
            {props.card.steps.map((step, index) => {
              const titleColor =
                step.status === "done"
                  ? THEME.inkMuted
                  : step.status === "in_progress"
                    ? THEME.inkPrimary
                    : step.status === "failed"
                      ? THEME.danger
                      : step.status === "skipped"
                        ? THEME.inkMuted
                        : THEME.inkSecondary;

              return (
                <View
                  key={step.id ?? `${index}:${step.title}`}
                  layout={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}
                >
                  <View layout={{ paddingTop: 2 }}>
                    <PlanStepIndicator status={step.status} pulse={pulse} />
                  </View>
                  <Text
                    color={titleColor}
                    font={
                      step.status === "in_progress"
                        ? PSIONIC_FONTS.sans.semibold
                        : PSIONIC_FONTS.sans.regular
                    }
                    fontSize={13}
                    lineHeight={19}
                    layout={{ flex: 1 }}
                  >
                    {step.title}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}

export interface UserReactionBadgeProps {
  readonly emoji?: UserReactionEmoji;
  readonly onPress?: (emoji: UserReactionEmoji) => void;
}

/**
 * Subtle bottom-right corner emoji reaction pill (`👍` / `✅` / `👀`) for user bubbles (`IMG_5594`).
 */
export function UserReactionBadge(props: UserReactionBadgeProps) {
  if (!props.emoji) return null;
  const emoji = props.emoji;

  const badge = (
    <View
      layout={{
        alignSelf: "flex-end",
        marginTop: -8,
        marginRight: 8,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.borderStrong,
        cornerRadius: 999,
      }}
    >
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {emoji}
      </Text>
    </View>
  );

  if (!props.onPress) return badge;

  return (
    <Pressable
      onPress={() => {
        triggerHaptic("light");
        props.onPress?.(emoji);
      }}
      accessibilityTitle={`Reaction ${emoji}`}
      layout={{ alignSelf: "flex-end" }}
    >
      {badge}
    </Pressable>
  );
}
