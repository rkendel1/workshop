import { useState } from "react";
import { useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, useTick, who } from "../ui";
import { useMembers } from "../App";

const WORDS: Record<string, (d: any) => string> = {
  "workspace.created": (d) => `set up the workspace${d.template ? " from Launch a Business" : ""}`,
  "mission.updated": (d) => (d.stage ? `moved the mission to ${d.stage}` : "changed the mission"),
  "workstream.status": (d) => `marked ${d.name} ${String(d.to).replace("-", " ")}${d.note ? `: ${d.note}` : ""}`,
  "context.recorded": (d) => `recorded ${d.kind === "finding" ? "a finding" : d.kind}: ${d.title}`,
  "context.verified": (d) => `verified: ${d.title}`,
  "context.unverified": (d) => `took back verification of: ${d.title}`,
  "artifact.created": (d) => `created the artifact ${d.title}`,
  "decision.proposed": (d) => `asked: ${d.question}`,
  "decision.made": (d) => `decided: ${d.question}`,
  "decision.declined": (d) => `declined to decide: ${d.question}`,
  "decision.revisited": (d) => `revisited: ${d.question}`,
  "task.added": (d) => `added "${d.title}" to ${d.workstream}`,
  "board.created": () => "created the work board",
  "channel.created": (d) => `opened the workstream ${d.name ?? ""}`,
  "thread.created": (d) => `created ${d.kind === "discussion" ? "a discussion" : "a task"}${d.title ? `: ${d.title}` : ""}`,
  "message.posted": () => "posted a note",
  "claim.started": () => "claimed a task",
  "claim.ended": (d) => `released a task${d.reason ? ` (${d.reason})` : ""}`,
  "status.changed": (d) => `moved a task to ${d.to ?? d.status ?? "a new status"}`,
  "task.completed": () => "completed a task",
  "task.failed": () => "marked a task failed",
  "followup.scheduled": () => "scheduled a follow-up",
  "followup.fired": () => "follow-up came due",
};

export function describeEntry(e: { type: string; data?: any }): string {
  return (WORDS[e.type] ?? (() => e.type.replace(/[._]/g, " ")))(e.data ?? {});
}

/** The workspace's history, from the records FeltKit and Boards wrote as each change committed. */
export function Activity() {
  useTick();
  const members = useMembers();
  const [origin, setOrigin] = useState<"all" | "workspace" | "work" | "agent">("all");
  const timeline = useQueryState(api.activity.timeline, { limit: 200 });
  const rows = ((timeline.data ?? []) as any[]).filter((e) => origin === "all" || (origin === "agent" ? e.actor?.id?.startsWith("worker:") : e.origin === origin));
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Activity</div><h1>Everything that happened</h1></div>
        <div className="chips" role="group" aria-label="Filter">{(["all", "workspace", "work", "agent"] as const).map((o) => <button key={o} className="chip" aria-pressed={origin === o} onClick={() => setOrigin(o)}>{o === "all" ? "All" : o === "workspace" ? "Knowledge & decisions" : o === "work" ? "Work" : "Agent"}</button>)}</div></div>
      <Failure error={timeline.error} />
      <section className="panel">
        <div className="list">
          {rows.map((e) => {
            const agent = e.actor?.id?.startsWith("worker:");
            return (
              <div key={e.id} className="tl-item">
                <span className={`tl-icon ${agent ? "agent" : "person"}`} aria-hidden>{agent ? "✦" : (who(e.actor, members)[0] ?? "?").toUpperCase()}</span>
                <div className="small"><strong>{who(e.actor, members)}</strong> {describeEntry(e)}{e.actor?.onBehalfOf ? <span className="muted"> for {who({ id: e.actor.onBehalfOf.id }, members)}</span> : null}</div>
                <span className="tiny muted">{ago(e.at)}</span>
              </div>
            );
          })}
          {timeline.data && !rows.length ? <Empty title="Nothing here yet" /> : null}
        </div>
      </section>
    </div>
  );
}
