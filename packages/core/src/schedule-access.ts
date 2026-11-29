import { can, type Principal, type Resource } from "./policy";

/** The kinds of row on a site's Schedule page. */
export type TimelineRowType = "publish" | "alert";

/**
 * Who may create, change, or end a row. An alert needs edit access to the
 * site. Moving or canceling a scheduled publish still needs `site.publish`,
 * because it decides what goes live and when.
 */
export function canChangeTimelineRow(
  user: Principal,
  type: TimelineRowType,
  resource: Resource
): boolean {
  return can(user, type === "alert" ? "site.edit" : "site.publish", resource);
}
