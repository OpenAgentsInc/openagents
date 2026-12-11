import "@ui-sdk/web/accordion"
import "@ui-sdk/web/button"
import "@ui-sdk/web/collapsible"
import "@ui-sdk/web/input"
import "@ui-sdk/web/menu"
import "@ui-sdk/web/overlays"
import "@ui-sdk/web/segmented-control"
import "@ui-sdk/web/select"
import "@ui-sdk/web/tabs"
import "@ui-sdk/web/textarea"
import "@ui-sdk/web/toggle"
import "@ui-sdk/web/toolbar"
import "@ui-sdk/web/tooltip"

import { Html } from "effect/ui/html"
import { Schema } from "effect"

const StringValueChange = Schema.Struct({
  value: Schema.NullOr(Schema.String)
})

const BooleanValueChange = Schema.Struct({
  value: Schema.Boolean
})

const StringArrayValueChange = Schema.Struct({
  value: Schema.Array(Schema.String)
})

export const UiButton = Html.customElement({
  tag: "ui-button",
  properties: {
    disabled: Schema.Boolean
  },
  events: {
    action: Schema.Struct({})
  }
})

export const UiTextarea = Html.customElement({
  tag: "ui-textarea",
  properties: {
    value: Schema.String,
    autoResize: Schema.Boolean,
    disabled: Schema.Boolean
  },
  events: {
    valuechange: Schema.Struct({ value: Schema.String })
  }
})

export const UiSelect = Html.customElement({
  tag: "ui-select",
  properties: {
    value: Schema.NullOr(Schema.String),
    disabled: Schema.Boolean
  },
  events: {
    valuechange: StringValueChange
  }
})

export const UiSelectLabel = Html.customElement({ tag: "ui-select-label" })
export const UiSelectTrigger = Html.customElement({ tag: "ui-select-trigger" })
export const UiSelectValue = Html.customElement({ tag: "ui-select-value" })
export const UiSelectContent = Html.customElement({ tag: "ui-select-content" })
export const UiSelectGroup = Html.customElement({ tag: "ui-select-group" })
export const UiSelectGroupLabel = Html.customElement({ tag: "ui-select-group-label" })
export const UiSelectItem = Html.customElement({ tag: "ui-select-item" })
export const UiSelectItemIndicator = Html.customElement({ tag: "ui-select-item-indicator" })

export const UiSegmentedControl = Html.customElement({
  tag: "ui-segmented-control",
  properties: {
    value: Schema.NullOr(Schema.String)
  },
  events: {
    valuechange: StringValueChange
  }
})

export const UiSegmentedControlIndicator = Html.customElement({
  tag: "ui-segmented-control-indicator"
})
export const UiSegmentedControlItem = Html.customElement({
  tag: "ui-segmented-control-item"
})

export const UiCollapsible = Html.customElement({
  tag: "ui-collapsible",
  properties: {
    open: Schema.Boolean
  },
  events: {
    openchange: BooleanValueChange
  }
})

export const UiCollapsibleTrigger = Html.customElement({ tag: "ui-collapsible-trigger" })
export const UiCollapsiblePanel = Html.customElement({ tag: "ui-collapsible-panel" })

export const UiAccordion = Html.customElement({
  tag: "ui-accordion",
  properties: {
    value: Schema.Array(Schema.String),
    multiple: Schema.Boolean
  },
  events: {
    valuechange: StringArrayValueChange
  }
})

export const UiAccordionItem = Html.customElement({ tag: "ui-accordion-item" })
export const UiAccordionHeader = Html.customElement({ tag: "ui-accordion-header" })
export const UiAccordionTrigger = Html.customElement({ tag: "ui-accordion-trigger" })
export const UiAccordionPanel = Html.customElement({ tag: "ui-accordion-panel" })

export const UiTabs = Html.customElement({
  tag: "ui-tabs",
  properties: {
    value: Schema.NullOr(Schema.String)
  },
  events: {
    valuechange: StringValueChange
  }
})

export const UiTabsList = Html.customElement({ tag: "ui-tabs-list" })
export const UiTabsTab = Html.customElement({ tag: "ui-tabs-tab" })
export const UiTabsPanel = Html.customElement({ tag: "ui-tabs-panel" })

export const UiToggle = Html.customElement({
  tag: "ui-toggle",
  properties: {
    pressed: Schema.Boolean,
    disabled: Schema.Boolean
  },
  events: {
    pressedchange: BooleanValueChange
  }
})

export const UiToggleIcon = Html.customElement({ tag: "ui-toggle-icon" })

export const UiToolbar = Html.customElement({ tag: "ui-toolbar" })
export const UiToolbarButton = Html.customElement({ tag: "ui-toolbar-button" })
export const UiToolbarSeparator = Html.customElement({ tag: "ui-toolbar-separator" })

export const UiTooltip = Html.customElement({ tag: "ui-tooltip" })
export const UiTooltipTrigger = Html.customElement({ tag: "ui-tooltip-trigger" })
export const UiTooltipContent = Html.customElement({ tag: "ui-tooltip-content" })

export const UiOverlayHost = Html.customElement({ tag: "ui-overlay-host" })

export const UiInput = Html.customElement({
  tag: "ui-input",
  properties: {
    value: Schema.String,
    disabled: Schema.Boolean
  },
  events: {
    valuechange: Schema.Struct({ value: Schema.String })
  }
})

export const UiMenu = Html.customElement({
  tag: "ui-menu",
  events: {
    action: Schema.Struct({ value: Schema.String })
  }
})
export const UiMenuTrigger = Html.customElement({ tag: "ui-menu-trigger" })
export const UiMenuContent = Html.customElement({ tag: "ui-menu-content" })
export const UiMenuItem = Html.customElement({ tag: "ui-menu-item" })
export const UiMenuSeparator = Html.customElement({ tag: "ui-menu-separator" })
