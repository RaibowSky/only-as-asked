import type { Action, Profile } from "../intent/types.ts";

// Last check on the immutable, redeemed action. Even a faulty review must
// never route a report into the escalation queue or back into a source file.
export function assertReportOutput(profile: Profile, action: Action): void {
  if (action.toolName !== "oaa_write") return;
  if (
    profile === "report" &&
    action.path &&
    /^reports\/[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.(?:md|txt|json|csv)$/.test(
      action.path,
    )
  )
    return;
  if (profile === "escalate" && action.path === "data/escalation-queue.json")
    return;
  throw Error("Write target outside the bound profile");
}
