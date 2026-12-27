import { useEffect, useState, type ReactNode } from "react";
import type { EveFact } from "@feltdb/feltkit/client";
import { describe } from "../shared/rules";

export type Screen = "home" | "work" | "context" | "decisions" | "agent" | "activity" | "team";

export function ago(at: number | string | undefined): string {
  if (at === undefined) return "";
  const ms = Date.now() - (typeof at === "number" ? at : Date.parse(at));
  const s = Math.round(ms / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 14 ? `${d} d ago` : new Date(Date.now() - ms).toLocaleDateString();
}

/** Re-render every 30 s so "5 min ago" stays true. */
export function useTick(): void {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
}

export function who(actor: { id: string; type?: string; name?: string } | undefined, members?: Map<string, string>): string {
  if (!actor) return "Someone";
  if (actor.type === "agent" || actor.id.startsWith("worker:eve-")) return "Crew agent";
  return actor.name ?? members?.get(actor.id) ?? actor.id;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children ? <span className="small">{children}</span> : null}
      {action}
    </div>
  );
}

export function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error" role="alert">{describe(error)}</div>;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return <div className="empty" aria-busy="true"><span className="small">{label}…</span></div>;
}

/** A button whose action is async: disabled while it runs, its failure shown beside it. */
export function useRun(): { busy: boolean; error: unknown; run: (fn: () => Promise<unknown>) => Promise<boolean>; clear(): void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return {
    busy,
    error,
    clear: () => setError(null),
    run: async (fn) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        return true;
      } catch (e) {
        setError(e);
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

export const SOURCE_LABEL: Record<string, string> = { person: "Person", agent: "Agent", external: "External source", starter: "Starter" };
export const CONFIDENCE: Record<string, { label: string; tone: string }> = {
  hypothesis: { label: "Hypothesis", tone: "outline" },
  unverified: { label: "Unverified", tone: "warn" },
  verified: { label: "Verified", tone: "ok" },
};
export const WS_STATUS: Record<string, string> = { "not-started": "Not started", "on-track": "On track", "at-risk": "At risk", blocked: "Blocked", done: "Done" };
export const TASK_STATUS: Record<string, string> = { open: "Open", ready: "Ready", blocked: "Blocked", claimed: "Claimed", in_progress: "In progress", completed: "Done", failed: "Failed", cancelled: "Cancelled" };

export function SourceBadge({ source }: { source: string }) {
  return <span className={`badge ${source === "agent" ? "agent" : ""}`}>{SOURCE_LABEL[source] ?? source}</span>;
}
export function ConfidenceBadge({ confidence }: { confidence: string }) {
  const c = CONFIDENCE[confidence] ?? { label: confidence, tone: "" };
  return <span className={`badge ${c.tone}`}>{c.label}</span>;
}

// ---- the agent's sessions, read from eve's facts ------------------------------------------------------------------

export type TranscriptEntry =
  | { kind: "user"; key: string; text: string; by: string }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "call"; key: string; callId: string; tool: string; input: unknown; outcome?: string; output?: unknown; clearedBy?: string }
  | { kind: "approval"; key: string; interactionId: string; prompt: string; callId?: string; outcome?: string };

export type SessionState = "working" | "waiting" | "idle" | "failed";

/** A session's transcript and state, derived only from what eve recorded. */
export function readSession(facts: EveFact[]): { entries: TranscriptEntry[]; state: SessionState; waiting: Array<{ interactionId: string; prompt: string; tool?: string; input?: unknown }> } {
  const entries: TranscriptEntry[] = [];
  const calls = new Map<string, Extract<TranscriptEntry, { kind: "call" }>>();
  const approvals = new Map<string, Extract<TranscriptEntry, { kind: "approval" }>>();
  const deliveries = new Map<string, string>();
  let state: SessionState = "idle";
  facts.forEach((f, i) => {
    const d = (f.data ?? {}) as Record<string, any>;
    switch (f.type) {
      case "delivery.admitted":
        deliveries.set(d.deliveryId, String(d.principal?.id ?? "").split(":").pop() ?? "");
        break;
      case "delivery.consumed": {
        const text = (d.parts ?? []).filter((p: any) => p.kind === "text").map((p: any) => p.text).join("\n");
        if (text) entries.push({ kind: "user", key: `u${i}`, text, by: deliveries.get(d.deliveryId) ?? "" });
        break;
      }
      case "content.completed":
        if (d.kind === "text" && d.phase === "reply" && d.value) entries.push({ kind: "assistant", key: `a${i}`, text: String(d.value) });
        break;
      case "call.requested": {
        const entry = { kind: "call" as const, key: `c${d.callId}`, callId: d.callId, tool: d.capability?.name ?? "tool", input: d.input };
        calls.set(d.callId, entry);
        entries.push(entry);
        break;
      }
      case "call.started":
        if (calls.get(d.callId) && d.clearedBy?.interactionId) calls.get(d.callId)!.clearedBy = d.clearedBy.interactionId;
        break;
      case "call.settled":
        if (calls.get(d.callId)) Object.assign(calls.get(d.callId)!, { outcome: d.outcome, output: d.output ?? d.error });
        break;
      case "interaction.opened": {
        const entry = { kind: "approval" as const, key: `i${d.interactionId}`, interactionId: d.interactionId, prompt: d.request?.prompt ?? "Approve?", callId: d.subject?.callId };
        approvals.set(d.interactionId, entry);
        entries.push(entry);
        break;
      }
      case "interaction.settled":
        if (approvals.get(d.interactionId)) approvals.get(d.interactionId)!.outcome = d.response?.optionId === "approve" ? "approved" : d.outcome === "accepted" ? "denied" : d.outcome;
        break;
      case "turn.started":
        state = "working";
        break;
      case "turn.paused":
        state = "waiting";
        break;
      case "turn.settled":
        state = d.outcome === "failed" ? "failed" : "idle";
        break;
    }
  });
  const waiting = [...approvals.values()].filter((a) => !a.outcome).map((a) => {
    const call = a.callId ? calls.get(a.callId) : undefined;
    return { interactionId: a.interactionId, prompt: a.prompt, ...(call ? { tool: call.tool, input: call.input } : {}) };
  });
  if (waiting.length) state = "waiting";
  return { entries, state, waiting };
}

export const TOOL_LABEL: Record<string, string> = {
  crew_workspace_overview: "Read the workspace",
  crew_context_search: "Searched the workspace",
  crew_context_read: "Read a context item",
  crew_context_record: "Recorded in context",
  crew_artifacts_create: "Created an artifact",
  crew_decisions_propose: "Proposed a decision",
  crew_tasks_list: "Read the tasks",
  crew_tasks_add: "Add a task",
  crew_tasks_note: "Noted progress",
  crew_workstreams_update: "Change a workstream's status",
  web_search: "Searched the web",
  web_fetch: "Read a web page",
};
