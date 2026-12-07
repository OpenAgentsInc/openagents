import type {
  PullRequestCheck,
  PullRequestDetail,
  ReviewGuideAttentionKind
} from "@openagentsinc/shared/source-control.ts"

/** Pure labels and colours for `PullRequestReviewPane`. */

export const isTestPath = (path: string): boolean =>
  /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path)

export const isFailedCheck = (c: PullRequestCheck): boolean =>
  c.status === "failure" || c.status === "timed_out" || c.status === "action_required"

export const isPendingCheck = (c: PullRequestCheck): boolean =>
  c.status === "queued" || c.status === "in_progress"

export const checkBadgeColor = (status: PullRequestCheck["status"]): "success" | "danger" | "warning" | "secondary" => {
  if (status === "success") return "success"
  if (status === "failure" || status === "timed_out" || status === "action_required") return "danger"
  if (status === "queued" || status === "in_progress") return "warning"
  return "secondary"
}

export const attentionLabel = (kind: ReviewGuideAttentionKind): string => {
  switch (kind) {
    case "risk":
      return "Look closely · Risk"
    case "tradeoff":
      return "Look closely · Tradeoff"
    case "contract":
      return "Look closely · Contract"
    case "product":
      return "Look closely · Product"
    case "accessibility":
      return "Look closely · Accessibility"
  }
}

export const attentionAlertColor = (kind: ReviewGuideAttentionKind): "danger" | "warning" | "info" => {
  if (kind === "risk") return "danger"
  if (kind === "contract" || kind === "tradeoff") return "warning"
  return "info"
}

export const prStatusBadgeColor = (
  status: PullRequestDetail["status"]
): "success" | "info" | "secondary" | "warning" => {
  if (status === "merged" || status === "approved") return "success"
  if (status === "open") return "info"
  if (status === "draft") return "warning"
  return "secondary"
}
