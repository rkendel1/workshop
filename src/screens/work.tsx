import { useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, TASK_STATUS, useRun, who, WS_STATUS } from "../ui";
import { useMembers } from "../App";

const ORDER = ["in_progress", "claimed", "ready", "open", "blocked", "completed", "failed", "cancelled"];

/** Work by workstream. Tasks are Boards threads: claims, progress, results, dependencies and follow-ups are Boards'. */
export function Work({ workstreams }: { workstreams: any[] }) {
  const [selected, setSelected] = useState<string>(workstreams[0]?.id);
  const [taskId, setTaskId] = useState<string | null>(null);
  const w = workstreams.find((x) => x.id === selected) ?? workstreams[0];
  if (!w) return <Empty title="No workstreams yet" />;
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Work</div><h1>{w.name}</h1><p className="muted small" style={{ marginTop: 6, maxWidth: "70ch" }}>{w.outcome}</p></div><WorkstreamStatus w={w} /></div>
      <div className="work">
        <div className="stack tight streams" aria-label="Workstreams">
          {workstreams.map((x) => (
            <button key={x.id} aria-current={x.id === w.id} onClick={() => setSelected(x.id)}>
              <span className="row"><span className={`dot-status s-${x.status}`} /><span className="small clip" style={{ fontWeight: 600 }}>{x.name}</span></span>
              <span className="tiny muted">{x.done}/{x.tasks} done{x.blocked ? ` · ${x.blocked} blocked` : ""}</span>
            </button>
          ))}
        </div>
        <Tasks channelId={w.channelId} onOpen={setTaskId} />
      </div>
      {taskId ? <Task id={taskId} onClose={() => setTaskId(null)} /> : null}
    </div>
  );
}

function WorkstreamStatus({ w }: { w: any }) {
  const auth = useAuth();
  const update = useMutation(api.workspace.updateWorkstream);
  const { busy, error, run } = useRun();
  if (!auth.can("crew.plan")) return <span className="badge">{WS_STATUS[w.status]}</span>;
  return (
    <div className="stack tight">
      <label className="row small"><span className={`dot-status s-${w.status}`} /><span className="sr">Workstream status</span>
        <select className="select" value={w.status} disabled={busy} onChange={(e) => run(() => update({ workstreamId: w.id, status: e.target.value as any, note: "Changed in Work", version: w.version }))}>
          {Object.entries(WS_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <Failure error={error} />
    </div>
  );
}

function Tasks({ channelId, onOpen }: { channelId: string; onOpen(id: string): void }) {
  const auth = useAuth();
  const members = useMembers();
  const threads = useQueryState(api.boards.listThreads, { channelId, kind: "task", limit: 500 });
  const create = useMutation(api.boards.createThread);
  const [title, setTitle] = useState("");
  const { busy, error, run } = useRun();
  const rows = ((threads.data ?? []) as any[]).slice().sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return (
    <section className="panel">
      {auth.can("boards.post") ? (
        <form className="composer" style={{ borderTop: 0, borderBottom: "1px solid var(--line)" }} onSubmit={(e) => { e.preventDefault(); void run(async () => { await create({ channelId, kind: "task", title: title.trim(), labels: [], metadata: {} }); setTitle(""); }); }}>
          <label className="sr" htmlFor="new-task">New task</label>
          <input id="new-task" className="input grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task" maxLength={200} />
          <button className="btn primary" disabled={busy || !title.trim()}>Add</button>
        </form>
      ) : null}
      <Failure error={error ?? threads.error} />
      <div className="list">
        {rows.map((t) => (
          <button key={t.id} className="task" onClick={() => onOpen(t.id)}>
            <span className={`check ${t.status === "completed" ? "done" : t.status === "in_progress" || t.status === "claimed" ? "active" : t.status === "blocked" ? "blocked" : ""}`} aria-hidden>{t.status === "completed" ? "✓" : ""}</span>
            <span className="grow"><span className="clip" style={{ display: "block", textDecoration: t.status === "completed" ? "line-through" : undefined, color: t.status === "completed" ? "var(--muted)" : undefined }}>{t.title}</span>
              <span className="row tiny muted">{TASK_STATUS[t.status] ?? t.status}{t.claim?.holder ? <span>· {who({ id: t.claim.holder }, members)}</span> : null}{t.messageCount ? <span>· {t.messageCount} notes</span> : null}{t.metadata?.starter ? <span className="badge outline">starter</span> : null}</span>
            </span>
          </button>
        ))}
        {threads.data && rows.length === 0 ? <Empty title="No tasks in this workstream">Add one above, or ask the agent to propose a plan.</Empty> : null}
      </div>
    </section>
  );
}

function Task({ id, onClose }: { id: string; onClose(): void }) {
  const auth = useAuth();
  const members = useMembers();
  const t = useQueryState(api.boards.getThread, { threadId: id });
  const claim = useMutation(api.boards.claimTask);
  const release = useMutation(api.boards.releaseTask);
  const progress = useMutation(api.boards.reportProgress);
  const complete = useMutation(api.boards.completeTask);
  const transition = useMutation(api.boards.transitionThread);
  const post = useMutation(api.boards.postMessage);
  const followup = useMutation(api.boards.scheduleFollowup);
  const [text, setText] = useState("");
  const [summary, setSummary] = useState("");
  const { busy, error, run } = useRun();
  const data = t.data as any;
  const thread = data?.thread;
  const mine = thread?.claim?.holder === auth.user?.id;
  const canWork = auth.can("boards.work");
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Task">
        <div className="panel-head"><span className="badge">{thread ? TASK_STATUS[thread.status] ?? thread.status : "…"}</span><button className="btn ghost small" onClick={onClose} aria-label="Close">Close</button></div>
        {!thread ? <Failure error={t.error} /> : (
          <div className="drawer-body">
            <div className="stack tight"><h2 style={{ fontSize: 20 }}>{thread.title}</h2>{thread.body ? <p className="small muted" style={{ whiteSpace: "pre-wrap" }}>{thread.body}</p> : null}
              <p className="tiny muted">Created by {who(thread.createdBy, members)} {ago(thread.createdAt)}{thread.metadata?.starter ? " · starter task" : ""}</p></div>
            {thread.result ? <div className="msg"><strong className="small">Result</strong><span className="small">{thread.result.summary}</span><span className="tiny muted">{who(thread.result.by, members)} · {ago(thread.result.at)}</span></div> : null}
            {canWork ? (
              <div className="row wrap">
                {(thread.status === "ready" || thread.status === "open") && <button className="btn primary" disabled={busy} onClick={() => run(() => claim({ threadId: id }))}>Claim</button>}
                {mine && thread.status === "claimed" && <button className="btn" disabled={busy} onClick={() => run(() => progress({ threadId: id, text: "Started." }))}>Start</button>}
                {mine && <button className="btn" disabled={busy} onClick={() => run(() => release({ threadId: id }))}>Release</button>}
                {thread.status !== "blocked" && thread.status !== "completed" && <button className="btn" disabled={busy} onClick={() => run(() => transition({ threadId: id, action: "block", reason: "Blocked from Work" }))}>Block</button>}
                {thread.status === "blocked" && <button className="btn" disabled={busy} onClick={() => run(() => transition({ threadId: id, action: "unblock" }))}>Unblock</button>}
                {thread.status === "completed" && <button className="btn" disabled={busy} onClick={() => run(() => transition({ threadId: id, action: "reopen" }))}>Reopen</button>}
                <button className="btn ghost" disabled={busy} onClick={() => run(() => followup({ threadId: id, at: Date.now() + 24 * 3_600_000, note: `Follow up on "${thread.title}"` }))}>Remind me tomorrow</button>
              </div>
            ) : null}
            {mine && (thread.status === "claimed" || thread.status === "in_progress") ? (
              <form className="stack tight" onSubmit={(e) => { e.preventDefault(); void run(async () => { await complete({ threadId: id, summary: summary.trim() }); setSummary(""); }); }}>
                <label className="small" htmlFor="summary" style={{ fontWeight: 600 }}>Evidence of completion</label>
                <textarea id="summary" className="textarea" value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What was done, and where the result is" required />
                <div><button className="btn primary" disabled={busy || !summary.trim()}>Complete</button></div>
              </form>
            ) : null}
            <Failure error={error} />
            <div className="stack tight">
              <h3>Notes</h3>
              {(data.messages ?? []).map((m: any) => <div key={m.id} className={`msg ${m.author?.type === "agent" ? "agent" : ""}`}><span className="tiny muted">{who(m.author, members)} · {ago(m.createdAt ?? m.at)}</span><span className="small" style={{ whiteSpace: "pre-wrap" }}>{m.text}</span></div>)}
              {!(data.messages ?? []).length ? <p className="small muted">No notes yet.</p> : null}
              {auth.can("boards.post") ? (
                <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => { await post({ threadId: id, text: text.trim() }); setText(""); }); }}>
                  <label className="sr" htmlFor="note">Add a note</label>
                  <input id="note" className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note" />
                  <button className="btn" disabled={busy || !text.trim()}>Post</button>
                </form>
              ) : null}
            </div>
            {(data.followups ?? []).length ? <div className="stack tight"><h3>Follow-ups</h3>{data.followups.map((f: any) => <div key={f.id} className="small row"><span className="badge">{f.state}</span>{f.note}<span className="tiny muted">{new Date(f.dueAt).toLocaleString()}</span></div>)}</div> : null}
          </div>
        )}
      </aside>
    </>
  );
}
