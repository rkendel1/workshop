import { useState } from "react";
import { useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Markdown } from "../markdown";
import { ago, Empty, Failure, Field, go, Loading, Modal, PageHead, Status, useRun } from "../ui";

type Step = { type: "agent"; agentId: string; prompt?: string } | { type: "knowledge"; collectionId: string } | { type: "approval"; summary: string } | { type: "condition"; contains: string };

export function Workflows({ id }: { id?: string }) {
  const workflows = useQuery(api.workflows.list, {});
  const approvals = useQuery(api.graphs.listApprovals, {});
  const [editing, setEditing] = useState<string | "new" | null>(null);
  if (!workflows) return <Loading />;
  const current = workflows.find((w) => w.id === id);
  if (current) return <Workflow w={current} onEdit={() => setEditing(current.id)} editing={editing} close={() => setEditing(null)} />;
  return (
    <div className="page">
      <PageHead title="Workflows" subtitle="Steps that run in order, durably: agents, knowledge, approvals and conditions. Each run acts with the authority of whoever started it." actions={<button className="btn primary" onClick={() => setEditing("new")}>New workflow</button>} />
      {approvals?.approvals.length ? <Approvals /> : null}
      {workflows.length === 0 ? (
        <div className="panel"><Empty title="No workflows yet" action={<button className="btn primary" onClick={() => setEditing("new")}>Create a workflow</button>}>For example: a researcher agent drafts, a person approves, a writer agent finishes — on demand or every morning.</Empty></div>
      ) : (
        <div className="grid2">
          {workflows.map((w) => (
            <button key={w.id} className="card click" onClick={() => go(`workflows/${w.id}`)}>
              <div className="spread"><h2>{w.name}</h2>{w.enabled ? <span className="badge ok">enabled</span> : <span className="badge">disabled</span>}</div>
              <p className="small muted">{w.description || `${(w.steps as Step[]).length} steps`}</p>
              <div className="row wrap tiny">{(w.steps as Step[]).map((s, i) => <span key={i} className="badge">{s.type}</span>)}{w.trigger === "schedule" ? <span className="badge accent">every {w.everyMinutes} min</span> : <span className="badge">manual</span>}</div>
            </button>
          ))}
        </div>
      )}
      {editing === "new" ? <Editor onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function Approvals() {
  const approvals = useQuery(api.graphs.listApprovals, {});
  const decide = useMutation(api.graphs.decide);
  const { error, run } = useRun();
  if (!approvals?.approvals.length) return null;
  return (
    <div className="panel">
      <div className="panel-head"><h2>Waiting for you</h2><span className="badge warn">{approvals.approvals.length}</span></div>
      <div className="list">
        {approvals.approvals.map((a: any) => (
          <div key={a.id} className="item">
            <div className="grow"><div style={{ fontWeight: 600 }}>{a.summary}</div><details><summary className="tiny muted">What it would continue with</summary><pre className="tiny">{typeof a.request === "string" ? a.request : JSON.stringify(a.request, null, 2)}</pre></details></div>
            {a.decidable ? <div className="row"><button className="btn small" onClick={() => run(() => decide({ approvalId: a.id, decision: "rejected" }))}>Reject</button><button className="btn small primary" onClick={() => run(() => decide({ approvalId: a.id, decision: "approved" }))}>Approve</button></div> : <span className="tiny muted">Not yours to decide</span>}
          </div>
        ))}
      </div>
      <Failure error={error} />
    </div>
  );
}

function Workflow({ w, onEdit, editing, close }: { w: any; onEdit(): void; editing: string | null; close(): void }) {
  const runs = useQuery(api.graphs.listRuns, { graphId: w.graphId, limit: 30 });
  const agentList = useQuery(api.agents.list, {});
  const collectionList = useQuery(api.knowledge.listCollections, {});
  const names = new Map<string, string>([...(agentList ?? []).map((a) => [a.id, a.name] as [string, string]), ...(collectionList ?? []).map((c) => [c.id, c.name] as [string, string])]);
  const start = useMutation(api.workflows.run);
  const schedule = useMutation(api.workflows.setSchedule);
  const enable = useMutation(api.workflows.setEnabled);
  const [input, setInput] = useState("");
  const [every, setEvery] = useState<string>(w.everyMinutes ? String(w.everyMinutes) : "60");
  const [open, setOpen] = useState<string | null>(null);
  const { busy, error, run } = useRun();
  return (
    <div className="page">
      <PageHead title={w.name} subtitle={w.description} actions={<><a className="btn ghost" href="#/workflows">All workflows</a><button className="btn" onClick={onEdit}>Edit steps</button></>} />
      <Approvals />
      <div className="grid2">
        <div className="panel panel-pad stack">
          <h2>Run it now</h2>
          <textarea className="input" placeholder="Input for the first step" value={input} onChange={(e) => setInput(e.target.value)} />
          <div><button className="btn primary" disabled={busy || !input.trim() || !w.enabled} onClick={() => run(async () => { await start({ id: w.id, input }); setInput(""); })}>Start run</button></div>
        </div>
        <div className="panel panel-pad stack">
          <h2>Trigger</h2>
          {w.trigger === "schedule" ? <p className="small">Runs every <b>{w.everyMinutes} minutes</b> as {w.owner}. Next: {w.nextRunAt ? new Date(w.nextRunAt).toLocaleString() : "—"}.</p> : <p className="small muted">Manual: runs when someone starts it.</p>}
          <div className="row">
            <input className="input" style={{ width: 100 }} type="number" min={5} value={every} onChange={(e) => setEvery(e.target.value)} aria-label="Minutes between runs" />
            <span className="small">minutes</span>
            <button className="btn small" disabled={busy} onClick={() => run(() => schedule({ id: w.id, everyMinutes: Number(every) }))}>Schedule</button>
            {w.trigger === "schedule" ? <button className="btn small" disabled={busy} onClick={() => run(() => schedule({ id: w.id, everyMinutes: null }))}>Stop schedule</button> : null}
          </div>
          <div><button className="btn small" onClick={() => run(() => enable({ id: w.id, enabled: !w.enabled }))}>{w.enabled ? "Disable workflow" : "Enable workflow"}</button></div>
        </div>
      </div>
      <Failure error={error} />
      <div className="panel">
        <div className="panel-head"><h2>Steps</h2></div>
        <div className="list">{(w.steps as Step[]).map((s, i) => <div key={i} className="item"><span className="badge">{i + 1}</span><span className="badge accent">{s.type}</span><span className="small grow">{describeStep(s, names)}</span></div>)}</div>
      </div>
      <div className="panel">
        <div className="panel-head"><h2>Runs</h2></div>
        {!runs ? <Loading /> : runs.runs.length === 0 ? <Empty title="No runs yet" /> : (
          <table className="t">
            <thead><tr><th>Run</th><th>Status</th><th>Started</th><th /></tr></thead>
            <tbody>{runs.runs.map((r: any) => <tr key={r.id} className="click" onClick={() => setOpen(open === r.id ? null : r.id)}><td className="mono">{r.id.slice(-10)}</td><td><Status status={r.status} /></td><td className="muted">{ago(r.createdAt ?? r.startedAt)}</td><td className="tiny muted">{open === r.id ? "hide" : "details"}</td></tr>)}</tbody>
          </table>
        )}
        {open ? <RunDetail runId={open} /> : null}
      </div>
      {editing === w.id ? <Editor workflow={w} onClose={close} /> : null}
    </div>
  );
}

function RunDetail({ runId }: { runId: string }) {
  const events = useQuery(api.graphs.runEvents, { runId, limit: 200 });
  const outputs = useQuery(api.graphs.runOutputs, { runId, limit: 50 });
  return (
    <div className="panel-pad stack" style={{ borderTop: "1px solid var(--line)" }}>
      <h3>Output</h3>
      {outputs?.events.length ? outputs.events.map((e: any, i: number) => (
        <div key={i} className="panel panel-pad stack tight" style={{ boxShadow: "none" }}>
          <span className="tiny muted">{e.name === "result" ? "Result" : e.name?.startsWith("rejected") ? "Stopped: the approval was rejected" : e.name?.startsWith("stopped") ? "Stopped: the condition was not met" : e.name}</span>
          {typeof e.value === "string" ? <Markdown text={e.value} /> : <pre className="small">{JSON.stringify(e.value, null, 2).slice(0, 4000)}</pre>}
        </div>
      )) : <span className="small muted">No output yet.</span>}
      <h3>Events</h3>
      <div className="steps">{(events?.events ?? []).map((e: any) => <div key={e.seq} className="step"><span className="small"><b>{e.type}</b> {e.nodeId ? <span className="muted">· {e.nodeId}</span> : null}</span><span className="tiny muted">{e.at ? new Date(e.at).toLocaleTimeString() : ""}</span></div>)}</div>
      <a className="small" href="#/runs?kind=workflow">Agent steps appear in Runs</a>
    </div>
  );
}

function describeStep(s: Step, names: Map<string, string>): string {
  if (s.type === "agent") return `${names.get(s.agentId) ?? "An agent"} works on the text${s.prompt ? ` — “${s.prompt.slice(0, 80)}”` : ""}`;
  if (s.type === "knowledge") return `Add relevant passages from ${names.get(s.collectionId) ?? "a knowledge collection"}`;
  if (s.type === "approval") return `A person approves: “${s.summary}”`;
  return `Continue only if the text contains “${s.contains}”`;
}

function Editor({ workflow, onClose }: { workflow?: any; onClose(): void }) {
  const agents = useQuery(api.agents.list, {});
  const collections = useQuery(api.knowledge.listCollections, {});
  const create = useMutation(api.workflows.create);
  const update = useMutation(api.workflows.update);
  const [name, setName] = useState(workflow?.name ?? "");
  const [description, setDescription] = useState(workflow?.description ?? "");
  const [steps, setSteps] = useState<Step[]>(workflow?.steps ?? []);
  const { busy, error, run } = useRun();
  const add = (s: Step) => setSteps([...steps, s]);
  const change = (i: number, s: Step) => setSteps(steps.map((x, j) => (j === i ? s : x)));
  return (
    <Modal title={workflow ? `Edit ${workflow.name}` : "New workflow"} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name.trim() || !steps.length} onClick={() => run(async () => { if (workflow) await update({ id: workflow.id, name, description, steps }); else { const { id } = await create({ name, description, steps }); go(`workflows/${id}`); } onClose(); })}>{workflow ? "Save as a new version" : "Create"}</button></>}>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Description"><input className="input" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <div className="stack tight">
        {steps.map((s, i) => (
          <div key={i} className="toolcall">
            <div className="spread"><span><span className="badge">{i + 1}</span> <b>{s.type}</b></span><button className="btn small ghost" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Remove</button></div>
            {s.type === "agent" ? (
              <>
                <select className="input" value={s.agentId} onChange={(e) => change(i, { ...s, agentId: e.target.value })}><option value="">Choose an agent…</option>{agents?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                <input className="input" placeholder="Prompt (optional): use {{input}} for the text so far" value={s.prompt ?? ""} onChange={(e) => change(i, { ...s, prompt: e.target.value })} />
              </>
            ) : s.type === "knowledge" ? (
              <select className="input" value={s.collectionId} onChange={(e) => change(i, { ...s, collectionId: e.target.value })}><option value="">Choose a collection…</option>{collections?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            ) : s.type === "approval" ? (
              <input className="input" placeholder="What the person is asked" value={s.summary} onChange={(e) => change(i, { ...s, summary: e.target.value })} />
            ) : (
              <input className="input" placeholder="Continue only if the text contains…" value={s.contains} onChange={(e) => change(i, { ...s, contains: e.target.value })} />
            )}
          </div>
        ))}
      </div>
      <div className="row wrap">
        <span className="small muted">Add step:</span>
        <button className="btn small" onClick={() => add({ type: "agent", agentId: "" })}>Agent</button>
        <button className="btn small" onClick={() => add({ type: "knowledge", collectionId: "" })}>Knowledge</button>
        <button className="btn small" onClick={() => add({ type: "approval", summary: "Continue?" })}>Approval</button>
        <button className="btn small" onClick={() => add({ type: "condition", contains: "" })}>Condition</button>
      </div>
      <Failure error={error} />
    </Modal>
  );
}
