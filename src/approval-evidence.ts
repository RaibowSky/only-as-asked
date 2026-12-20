// Diagnostics only. Never convert diagnostic information into a permit or
// change a native decision. Caller supplies correlated, first-party facts.
export type Cause =
  | "natural-timeout"
  | "operator-cancel"
  | "transport-interrupted"
  | "undeliverable"
  | "denied"
  | "allow-once"
  | "unknown";
export type Signal =
  | "operator-revoke"
  | "explicit-cancel"
  | "transport-lost"
  | "delivery-rejected"
  | "no-route"
  | "broker-expired"
  | "run-aborted";

export function diagnose(resolution: unknown, signals: readonly Signal[] = []) {
  const bySignal: Record<Signal, Cause> = {
    "explicit-cancel": "operator-cancel",
    "operator-revoke": "operator-cancel",
    "transport-lost": "transport-interrupted",
    "delivery-rejected": "undeliverable",
    "no-route": "undeliverable",
    "broker-expired": "natural-timeout",
    "run-aborted": "unknown",
  };
  const causes = new Set<Cause>(signals.map((s) => (Object.hasOwn(bySignal, s) ? bySignal[s] : "unknown")));
  // The two-phase dispatcher can synthesize timeout even on a missing reply.
  // Only a correlated broker expiry can substantiate natural expiry.
  if (resolution === "timeout") {
    if (!signals.includes("broker-expired") && causes.size === 0) causes.add("unknown");
  } else if (signals.includes("broker-expired")) causes.add("unknown");
  else if (resolution === "deny") causes.add("denied");
  else if (resolution === "allow-once") causes.add("allow-once");
  else if (resolution !== "cancelled" && resolution !== undefined) causes.add("unknown");
  const cause: Cause = causes.size === 1 ? [...causes][0] : "unknown";
  return Object.freeze({ cause, nativeTimeout: resolution === "timeout" && cause === "natural-timeout" });
}
