import { useState } from "react";
import { useAction, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, Field, Loading, Modal, PageHead, Status, useRun } from "../ui";

export function Evaluations() {
  const suites = useQuery(api.evals.list, {});
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  if (!suites) return <Loading />;
  return (
    <div className="page">
      <PageHead title="Evaluations" subtitle="Check what Workshop actually does: an agent's answers and sources, retrieval quality, which context is (and is not) offered, and how reliably workflows complete. Checks are deterministic; no model grades another." actions={<button className="btn primary" onClick={() => setCreating(true)}>New evaluation</button>} />
      {suites.length === 0 ? <div className="panel"><Empty title="No evaluations yet" action={<button className="btn primary" onClick={() => setCreating(true)}>Create one</button>}>For example: "the support agent cites the refund policy", or "business ideas never surface another project's context".</Empty></div> : (
        <div className="panel">
          <div className="list">{suites.map((s) => <Suite key={s.id} s={s} open={open === s.id} toggle={() => setOpen(open === s.id ? null : s.id)} />)}</div>
        </div>
      )}
      {creating ? <NewSuite onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function Suite({ s, open, toggle }: { s: any; open: boolean; toggle(): void }) {
  const run = useAction(api.evals.run);
  const remove = useMutation(api.evals.remove);
  const runs = useQuery(api.evals.runsOf, open ? { suiteId: s.id } : "skip");
  return (
    <div className="item" style={{ display: "block" }}>
      <div className="spread">
        <div className="row">
          <strong>{s.name}</strong>
          <span className="badge">{s.target}</span>
          {s.last ? <span className={`badge ${s.last.passed === s.last.total ? "ok" : "danger"}`}>{s.last.passed}/{s.last.total} passed</span> : <span className="badge">never run</span>}
          {s.last ? <span className="tiny muted">{ago(s.last.startedAt)}</span> : null}
        </div>
        <div className="row">
          <button className="btn small primary" disabled={run.running} onClick={() => void run.run({ suiteId: s.id })}>{run.running ? "Running…" : "Run"}</button>
          <button className="btn small" onClick={toggle}>{open ? "Hide" : "Results"}</button>
          <button className="btn small danger" onClick={() => confirm(`Delete ${s.name}?`) && void remove({ id: s.id })}>Delete</button>
        </div>
      </div>
      <Failure error={run.error} />
      {open ? (
        <div className="stack tight" style={{ marginTop: 10 }}>
          {!runs ? <Loading /> : runs.length === 0 ? <span className="small muted">Not run yet.</span> : runs[0]!.results.map((r: any) => (
            <div key={r.case} className="toolcall">
              <div className="spread"><span className="small"><b>Case {r.case + 1}</b> {s.cases[r.case]?.input ?? ""}</span><Status status={r.passed ? "succeeded" : "failed"} /></div>
              {r.checks.map((c: any, i: number) => <div key={i} className="tiny">{c.passed ? "✓" : "✗"} {c.name} {c.detail ? <span className="muted">— {c.detail}</span> : null}</div>)}
              <details><summary className="tiny muted">Output</summary><pre className="tiny">{r.output}</pre></details>
              {r.runId ? <a className="tiny" href={`#/runs/${r.runId}`}>Open the run</a> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NewSuite({ onClose }: { onClose(): void }) {
  const create = useMutation(api.evals.create);
  const agents = useQuery(api.agents.list, {});
  const collections = useQuery(api.knowledge.listCollections, {});
  const workflows = useQuery(api.workflows.list, {});
  const [name, setName] = useState("");
  const [target, setTarget] = useState<"agent" | "retrieval" | "context" | "workflow">("agent");
  const [targetId, setTargetId] = useState("");
  const [cases, setCases] = useState("");
  const { busy, error, run } = useRun();
  const parsed = cases.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const [input, ...rest] = line.split("||").map((x) => x.trim());
    const c: any = { input, expectContains: [], expectNotContains: [], expectSources: [] };
    for (const r of rest) {
      const [k, v] = r.split(":").map((x) => x.trim());
      const vals = (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      if (k === "contains") c.expectContains = vals;
      if (k === "not") c.expectNotContains = vals;
      if (k === "sources") c.expectSources = vals;
      if (k === "tool") c.expectTool = vals[0];
    }
    return c;
  });
  const options = target === "agent" ? agents?.map((a) => ({ id: a.id, name: a.name })) : target === "retrieval" ? collections?.map((c) => ({ id: c.id, name: c.name })) : target === "workflow" ? workflows?.map((w) => ({ id: w.id, name: w.name })) : [];
  return (
    <Modal title="New evaluation" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name || (target !== "context" && !targetId) || (target !== "workflow" && !parsed.length)} onClick={() => run(async () => { await create({ name, target, ...(targetId ? { targetId } : {}), cases: parsed }); onClose(); })}>Create</button></>}>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="What to evaluate"><select className="input" value={target} onChange={(e) => { setTarget(e.target.value as never); setTargetId(""); }}><option value="agent">An agent's answers</option><option value="retrieval">Retrieval from a collection</option><option value="context">Contextual reuse (what is offered)</option><option value="workflow">A workflow's reliability</option></select></Field>
      {target !== "context" ? <Field label="Target"><select className="input" value={targetId} onChange={(e) => setTargetId(e.target.value)}><option value="">Choose…</option>{options?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field> : null}
      {target !== "workflow" ? (
        <Field label="Cases" hint={<>One per line: <code>input || contains: a, b || not: c || sources: refunds.md || tool: workshop.knowledge.search</code></>}>
          <textarea className="input mono" rows={6} value={cases} onChange={(e) => setCases(e.target.value)} placeholder={"What is the refund window? || contains: 30 days || sources: refunds.md"} />
        </Field>
      ) : <p className="small muted">Measured from the workflow's real runs so far: the share that completed.</p>}
      {parsed.length ? <span className="tiny muted">{parsed.length} case(s)</span> : null}
      <Failure error={error} />
    </Modal>
  );
}
