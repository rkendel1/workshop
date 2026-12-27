import { useState } from "react";
import { useAuth, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, ConfidenceBadge, Empty, Failure, useRun, who } from "../ui";
import { useMembers } from "../App";

/** The decision log: open questions, what was decided and why, and every earlier answer that a revisit replaced. */
export function Decisions({ workstreams }: { workstreams: any[] }) {
  const auth = useAuth();
  const all = useQueryState(api.decisions.list, {});
  const propose = useMutation(api.decisions.propose);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");
  const [recommendation, setRecommendation] = useState("");
  const { busy, error, run } = useRun();
  const rows = (all.data ?? []) as any[];
  const open = rows.filter((d) => d.status === "proposed");
  const decided = rows.filter((d) => d.status === "decided");
  const past = rows.filter((d) => d.status === "superseded" || d.status === "declined");
  const streamName = new Map(workstreams.map((w) => [w.id, w.name]));
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Decisions</div><h1>What we decided, and why</h1></div>
        {auth.can("crew.contribute") ? <button className="btn primary" onClick={() => setAsking((v) => !v)}>{asking ? "Cancel" : "Raise a question"}</button> : null}</div>
      {asking ? (
        <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await propose({ question: question.trim(), ...(recommendation.trim() ? { recommendation: recommendation.trim() } : {}) }); setQuestion(""); setRecommendation(""); setAsking(false); }); }}>
          <div className="field"><label htmlFor="d-q">Question</label><input id="d-q" className="input" value={question} onChange={(e) => setQuestion(e.target.value)} required maxLength={300} /></div>
          <div className="field"><label htmlFor="d-r">Recommendation (optional)</label><textarea id="d-r" className="textarea" value={recommendation} onChange={(e) => setRecommendation(e.target.value)} /></div>
          <div><button className="btn primary" disabled={busy}>Propose</button></div>
        </form>
      ) : null}
      <Failure error={error ?? all.error} />
      <section className="stack">
        <h2>Open <span className="muted">({open.length})</span></h2>
        {open.length ? open.map((d) => <Decision key={d.id} d={d} streamName={streamName} />) : <div className="panel"><Empty title="No open questions">Raise one, or ask the agent to propose the next decision with its evidence.</Empty></div>}
      </section>
      <section className="stack">
        <h2>Decided <span className="muted">({decided.length})</span></h2>
        {decided.length ? decided.map((d) => <Decision key={d.id} d={d} streamName={streamName} />) : <p className="small muted">Nothing decided yet.</p>}
      </section>
      {past.length ? <section className="stack"><h2>History</h2>{past.map((d) => <Decision key={d.id} d={d} streamName={streamName} />)}</section> : null}
    </div>
  );
}

function Decision({ d, streamName }: { d: any; streamName: Map<string, string> }) {
  const auth = useAuth();
  const members = useMembers();
  const decide = useMutation(api.decisions.decide);
  const revisit = useMutation(api.decisions.revisit);
  const [mode, setMode] = useState<"decide" | "revisit" | null>(null);
  const [answer, setAnswer] = useState(d.decision ?? "");
  const [rationale, setRationale] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const history = useQueryState(api.decisions.history, showHistory ? { id: d.id } : "skip");
  const { busy, error, run } = useRun();
  const canDecide = auth.can("crew.decide");
  return (
    <article className={`panel decision ${d.status === "superseded" ? "superseded" : ""}`}>
      <div className="spread"><strong>{d.question}</strong><span className={`badge ${d.status === "decided" ? "ok" : d.status === "proposed" ? "accent" : ""}`}>{d.status}</span></div>
      {d.decision ? <blockquote>{d.status === "proposed" ? `Recommended: ${d.decision}` : d.decision}</blockquote> : null}
      {d.rationale ? <p className="small"><span className="muted">Why: </span>{d.rationale}</p> : null}
      {d.alternatives?.length ? <div className="row wrap small"><span className="muted">Considered:</span>{d.alternatives.map((a: string) => <span key={a} className="badge">{a}</span>)}</div> : null}
      <div className="row wrap tiny muted">
        <span>Proposed by {who(d.proposedBy, members)} {ago(d.proposedAt)}</span>
        {d.decidedBy ? <span>· decided by {who(d.decidedBy, members)} {ago(d.decidedAt)}</span> : null}
        {d.workstreamId ? <span>· {streamName.get(d.workstreamId)}</span> : null}
        {d.evidence?.length ? <span>· {d.evidence.length} evidence</span> : null}
        {d.supersedes || d.supersededBy ? <button className="btn small ghost" onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide history" : "History"}</button> : null}
      </div>
      {showHistory && history.data ? (
        <div className="stack tight">
          {(history.data as any).chain.map((x: any) => <div key={x.id} className="msg"><span className="tiny muted">{x.status} · {who(x.decidedBy ?? x.proposedBy, members)} · {ago(x.decidedAt ?? x.proposedAt)}</span><span className="small">{x.decision}</span>{x.rationale ? <span className="tiny muted">{x.rationale}</span> : null}</div>)}
          {(history.data as any).evidence.map((c: any) => <div key={c.id} className="row small"><ConfidenceBadge confidence={c.confidence} />{c.title}</div>)}
        </div>
      ) : null}
      {canDecide && d.status === "proposed" && mode !== "decide" ? <div className="row"><button className="btn primary small" onClick={() => setMode("decide")}>Decide</button><button className="btn small" disabled={busy} onClick={() => run(() => decide({ id: d.id, outcome: "declined" }))}>Decline</button></div> : null}
      {canDecide && d.status === "decided" && mode !== "revisit" ? <div><button className="btn small" onClick={() => { setAnswer(""); setMode("revisit"); }}>Revisit</button></div> : null}
      {mode ? (
        <form className="stack tight" onSubmit={(e) => { e.preventDefault(); void run(async () => { if (mode === "decide") await decide({ id: d.id, outcome: "decided", decision: answer.trim(), ...(rationale.trim() ? { rationale: rationale.trim() } : {}) }); else await revisit({ id: d.id, decision: answer.trim(), rationale: rationale.trim() }); setMode(null); }); }}>
          <div className="field"><label htmlFor={`a-${d.id}`}>{mode === "decide" ? "Decision" : "New decision"}</label><input id={`a-${d.id}`} className="input" value={answer} onChange={(e) => setAnswer(e.target.value)} required /></div>
          <div className="field"><label htmlFor={`r-${d.id}`}>Rationale</label><textarea id={`r-${d.id}`} className="textarea" value={rationale} onChange={(e) => setRationale(e.target.value)} required={mode === "revisit"} /></div>
          <div className="row"><button className="btn primary small" disabled={busy}>{mode === "decide" ? "Record decision" : "Record revisit"}</button><button type="button" className="btn small ghost" onClick={() => setMode(null)}>Cancel</button></div>
        </form>
      ) : null}
      <Failure error={error} />
    </article>
  );
}
