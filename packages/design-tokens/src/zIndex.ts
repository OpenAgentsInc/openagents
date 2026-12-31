/**
 * Canonical strict z-index stacking strata for OpenAgents surfaces and overlays.
 *
 * Every overlay tier occupies a dedicated numeric stratum so dialogs, popovers
 * inside dialogs, toasts above dialogs, command menus, sidebars, and drag layers
 * never collide.
 */
export const NOIR_Z_INDEX = {
  base: 0,
  elevated: 10,
  stickyBar: 30,
  detailsPaneBackdrop: 80,
  detailsPane: 90,
  detailsPaneHandle: 91,
  sidebarBackdrop: 95,
  sidebar: 96,
  sidebarHandle: 97,
  agentToolbar: 99,
  modalBackdrop: 100,
  proTip: 200,
  slideOverBackdrop: 249,
  slideOver: 250,
  fullscreenReview: 275,
  fastCreate: 300,
  slideOverAboveModalsBackdrop: 349,
  slideOverAboveModals: 350,
  popoverBackdrop: 400,
  popover: 500,
  devToolbar: 550,
  toast: 580,
  commandMenuBackdrop: 599,
  commandMenu: 600,
  peek: 650,
  dialog: 700,
  lightbox: 701,
  toastAboveDialog: 702,
  popoverBackdropInDialog: 705,
  popoverInDialog: 706,
  dndDragLayer: 1000,
  tooltip: 1100,
  skipToContent: 1200,
  fullWindow: 1300,
} as const;

export const noirZIndex = NOIR_Z_INDEX;

export type NoirZIndexKey = keyof typeof NOIR_Z_INDEX;
export type NoirZIndexValue = (typeof NOIR_Z_INDEX)[NoirZIndexKey];
