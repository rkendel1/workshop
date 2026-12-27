/**
 * What the screens decide, shared by the web app (src/) and the native app (native/): no UI, no platform. The server
 * enforces all of it on every call; this is only what a screen shows and how it words a refusal.
 */

/** Same matching rule as AppPort: exact, "ns.*", or "*". */
export function can(granted: readonly string[], permission: string): boolean {
  return granted.some((g) => g === "*" || g === permission || (g.endsWith(".*") && permission.startsWith(g.slice(0, -1))));
}

/** A failed call, as a sentence for the person. */
export function describe(error: unknown): string {
  const e = error as { code?: string; message?: string; hint?: string } | null;
  if (e?.code === "FORBIDDEN") return `Not allowed: ${e.message}`;
  if (e?.code === "UNAUTHORIZED") return "Sign in to continue.";
  if (e?.code === "CONFLICT") return e.message ?? "That changed elsewhere. Look again, then try once more.";
  if (e?.code === "UNAVAILABLE") return e.message ?? "The service is not answering right now. Try again in a moment.";
  if (e?.hint === "EVE_NOT_ACTIVATED") return "The workspace agent is not active here yet.";
  return e?.message ?? String(error);
}

export const STAGES = ["defining", "validating", "building", "launching", "operating"] as const;
export const STAGE_LABEL: Record<(typeof STAGES)[number], string> = { defining: "Defining", validating: "Validating", building: "Building", launching: "Launching", operating: "Operating" };
