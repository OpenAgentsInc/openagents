import { useMemo, useState } from "react";
import {
  UI_KIT_REGISTRY,
  type UiKitCategory,
  type UiKitComponentId,
  type UiKitRegistryEntry,
} from "@openagentsinc/ui-kit/contracts";
import { UI_KIT_FIXTURES, type ErrorBoundaryFixture } from "@openagentsinc/ui-kit/fixtures";
import {
  AuditLogPanel,
  ComposerContextStrip,
  EmptyState,
  ErrorBoundary,
  FilterTabs,
  HairlineRow,
  MemoryPanel,
  OfferRoutineCard,
  PersonasPanel,
  RoutinesPanel,
  SearchInput,
  SecretRequestCard,
  SectionHeader,
  Switch,
} from "@openagentsinc/ui-kit/native";
import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from "nitro-ui-renderer";
import { BackButton } from "../ui/BackButton.tsx";
import { PillBadge } from "../ui/Badge.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { RADIUS, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

type CategoryFilter = "all" | UiKitCategory;

const CATEGORY_TABS: readonly { readonly id: CategoryFilter; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "primitives", label: "Primitives" },
  { id: "agent", label: "Agent" },
  { id: "autopilot", label: "Autopilot" },
  { id: "chat", label: "Chat" },
];

const NATIVE_REGISTRY = UI_KIT_REGISTRY.filter((entry) => entry.platforms.includes("native"));

function CrashPreview(props: { readonly fixture: ErrorBoundaryFixture }) {
  if (props.fixture.simulatedErrorMessage) {
    throw new Error(props.fixture.simulatedErrorMessage);
  }
  return (
    <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
      {props.fixture.healthyLabel ?? "Healthy content"}
    </Text>
  );
}

function NativeFixturePreview(props: {
  readonly id: UiKitComponentId;
  readonly variant: string;
}) {
  const group = UI_KIT_FIXTURES[props.id] as Record<string, unknown>;
  const fixture = group[props.variant] ?? group.default;
  const [checked, setChecked] = useState<boolean>(() =>
    props.id === "switch" ? Boolean((fixture as { checked?: boolean }).checked) : false,
  );
  const [activeTab, setActiveTab] = useState<string>(() =>
    props.id === "filter-tabs" ? String((fixture as { activeId?: string }).activeId ?? "all") : "all",
  );
  const [query, setQuery] = useState<string>(() =>
    props.id === "search-input" ? String((fixture as { value?: string }).value ?? "") : "",
  );

  switch (props.id) {
    case "switch":
      return <Switch {...(fixture as (typeof UI_KIT_FIXTURES)["switch"]["default"])} checked={checked} onCheckedChange={setChecked} />;
    case "hairline-row":
      return <HairlineRow {...(fixture as (typeof UI_KIT_FIXTURES)["hairline-row"]["default"])} />;
    case "section-header":
      return <SectionHeader {...(fixture as (typeof UI_KIT_FIXTURES)["section-header"]["default"])} />;
    case "empty-state":
      return <EmptyState {...(fixture as (typeof UI_KIT_FIXTURES)["empty-state"]["default"])} />;
    case "filter-tabs":
      return <FilterTabs {...(fixture as (typeof UI_KIT_FIXTURES)["filter-tabs"]["default"])} activeId={activeTab} onSelect={setActiveTab} />;
    case "search-input":
      return <SearchInput {...(fixture as (typeof UI_KIT_FIXTURES)["search-input"]["default"])} value={query} onChange={setQuery} />;
    case "error-boundary": {
      const f = fixture as ErrorBoundaryFixture;
      return (
        <ErrorBoundary scope={f.scope} resetKeys={[props.variant]} resetLabel={f.resetLabel}>
          <CrashPreview fixture={f} />
        </ErrorBoundary>
      );
    }
    case "secret-request-card":
      return <SecretRequestCard {...(fixture as (typeof UI_KIT_FIXTURES)["secret-request-card"]["default"])} />;
    case "offer-routine-card":
      return <OfferRoutineCard {...(fixture as (typeof UI_KIT_FIXTURES)["offer-routine-card"]["default"])} />;
    case "memory-panel":
      return <MemoryPanel {...(fixture as (typeof UI_KIT_FIXTURES)["memory-panel"]["default"])} />;
    case "routines-panel":
      return <RoutinesPanel {...(fixture as (typeof UI_KIT_FIXTURES)["routines-panel"]["default"])} />;
    case "personas-panel":
      return <PersonasPanel {...(fixture as (typeof UI_KIT_FIXTURES)["personas-panel"]["default"])} />;
    case "audit-log-panel":
      return <AuditLogPanel {...(fixture as (typeof UI_KIT_FIXTURES)["audit-log-panel"]["default"])} />;
    case "composer-context-strip":
      return <ComposerContextStrip {...(fixture as (typeof UI_KIT_FIXTURES)["composer-context-strip"]["default"])} />;
    default:
      return null;
  }
}

function ComponentStoryCard(props: { readonly entry: UiKitRegistryEntry }) {
  const variantKeys = useMemo(() => Object.keys(UI_KIT_FIXTURES[props.entry.id]), [props.entry.id]);
  const [variant, setVariant] = useState<string>(variantKeys[0] ?? "default");
  const variantTabs = useMemo(
    () => variantKeys.map((key) => ({ id: key, label: key })),
    [variantKeys],
  );

  return (
    <View
      layout={{ padding: SPACING.md, gap: SPACING.sm, borderWidth: 1 }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.border,
        cornerRadius: RADIUS.container,
      }}
    >
      <View layout={{ gap: SPACING.xxs }}>
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
          {props.entry.name}
        </Text>
        <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={12} lineHeight={17}>
          {props.entry.summary}
        </Text>
      </View>

      {variantTabs.length > 1 ? (
        <FilterTabs
          tabs={variantTabs}
          activeId={variant}
          onSelect={setVariant}
          ariaLabel={`${props.entry.name} fixture variants`}
        />
      ) : null}

      <View
        layout={{ padding: SPACING.sm, borderWidth: 1 }}
        style={{ background: THEME.bg, borderColor: THEME.separator, cornerRadius: RADIUS.container }}
      >
        <NativeFixturePreview
          key={`${props.entry.id}:${variant}`}
          id={props.entry.id}
          variant={variant}
        />
      </View>
    </View>
  );
}

export function ComponentLibraryScreen(props: { readonly onBack: () => void }) {
  const safeArea = useSafeAreaInsets();
  const [category, setCategory] = useState<CategoryFilter>("all");
  const visibleEntries = useMemo(
    () => (category === "all" ? NATIVE_REGISTRY : NATIVE_REGISTRY.filter((e) => e.category === category)),
    [category],
  );

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <View
        layout={{
          paddingTop: Math.max(SPACING.xxl, safeArea.top + SPACING.xs),
          paddingBottom: SPACING.sm,
          paddingHorizontal: SPACING.md,
          gap: SPACING.sm,
        }}
        style={{ background: THEME.bg }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <BackButton onPress={props.onBack} />
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={17}>
            UI Kit
          </Text>
          <PillBadge label={`${NATIVE_REGISTRY.length} Native`} tone="accent" mono={true} />
        </View>
        <FilterTabs
          tabs={CATEGORY_TABS}
          activeId={category}
          onSelect={setCategory}
          ariaLabel="Filter UI Kit components by category"
        />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            padding: SPACING.md,
            gap: SPACING.md,
            paddingBottom: Math.max(SPACING.xxl, safeArea.bottom + SPACING.xl),
          }}
        >
          {visibleEntries.map((entry) => (
            <ComponentStoryCard key={entry.id} entry={entry} />
          ))}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
