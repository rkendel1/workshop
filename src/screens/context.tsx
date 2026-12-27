import { useState } from "react";
import { useAuth, useFeltKit, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, ConfidenceBadge, Empty, Failure, SourceBadge, useRun, who } from "../ui";
import { useMembers } from "../App";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "finding", label: "Findings" },
  { id: "research", label: "Research" },
  { id: "artifact", label: "Artifacts" },
  { id: "note", label: "Notes" },
  { id: "verified", label: "Verified" },
] as const;

/** What the workspace knows, where each item came from, and what it is worth. */
export function ContextScreen({ workstreams }: { workstreams: any[] }) {
  const auth = useAuth();
  const members = useMembers();
  const client = useFeltKit();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [open, setOpen] = useState<string | null>(null);
  const items = useQueryState(api.knowledge.list, filter === "all" ? {} : filter === "verified" ? { confidence: "verified" } : { kind: filter });
  const verify = useMutation(api.knowledge.verify);
  const record = useMutation(api.knowledge.record);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ kind: "note" as "note" | "finding" | "research" | "reference", title: "", body: "", url: "", workstreamId: "" });
  const { busy, error, run } = useRun();
  const streamName = new Map(workstreams.map((w) => [w.id, w.name]));
  const openArtifact = (id: string) => run(async () => { const link = await client.query(api.knowledge.artifactLink, { id }); window.open(client.fileUrl(link as any), "_blank", "noopener"); });
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Context</div><h1>What we know</h1><p className="muted small" style={{ marginTop: 6 }}>Every item says where it came from. Only a person verifies; starter content stays a hypothesis.</p></div>
        {auth.can("crew.contribute") ? <button className="btn primary" onClick={() => setAdding((v) => !v)}>{adding ? "Cancel" : "Add context"}</button> : null}</div>
      {adding ? (
        <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await record({ kind: draft.kind, title: draft.title.trim(), body: draft.body.trim(), ...(draft.url.trim() ? { url: draft.url.trim() } : {}), ...(draft.workstreamId ? { workstreamId: draft.workstreamId } : {}) }); setDraft({ ...draft, title: "", body: "", url: "" }); setAdding(false); }); }}>
          <div className="row wrap">
            <div className="field"><label htmlFor="c-kind">Kind</label><select id="c-kind" className="select" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as any })}><option value="note">Note</option><option value="finding">Finding</option><option value="research">Research</option><option value="reference">Reference</option></select></div>
            <div className="field grow"><label htmlFor="c-ws">Workstream</label><select id="c-ws" className="select" value={draft.workstreamId} onChange={(e) => setDraft({ ...draft, workstreamId: e.target.value })}><option value="">None</option>{workstreams.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
          </div>
          <div className="field"><label htmlFor="c-title">Title</label><input id="c-title" className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required maxLength={160} /></div>
          <div className="field"><label htmlFor="c-body">What you learned</label><textarea id="c-body" className="textarea" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} required /></div>
          <div className="field"><label htmlFor="c-url">Source URL (optional)</label><input id="c-url" className="input" type="url" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} /></div>
          <div><button className="btn primary" disabled={busy}>Save to context</button></div>
        </form>
      ) : null}
      <div className="chips" role="group" aria-label="Filter">{FILTERS.map((f) => <button key={f.id} className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}</div>
      <Failure error={error ?? items.error} />
      <section className="panel">
        <div className="list">
          {((items.data ?? []) as any[]).map((c) => (
            <div key={c.id} className="item" style={{ display: "grid", gap: 6 }}>
              <div className="spread"><button className="ctx-title" style={{ background: "none", border: 0, padding: 0, cursor: "pointer", textAlign: "left" }} onClick={() => setOpen(open === c.id ? null : c.id)}>{c.title}</button>
                <div className="row"><span className="badge">{c.kind}</span><SourceBadge source={c.source} /><ConfidenceBadge confidence={c.confidence} /></div></div>
              <p className={`ctx-body ${open === c.id ? "full" : ""}`}>{c.body}</p>
              <div className="row wrap tiny muted">
                <span>{who(c.createdBy, members)} · {ago(c.createdAt)}</span>
                {c.workstreamId ? <span>· {streamName.get(c.workstreamId)}</span> : null}
                {c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer">source</a> : null}
                {c.verifiedBy ? <span>· verified by {who(c.verifiedBy, members)} {ago(c.verifiedAt)}</span> : null}
                {c.fileId ? <button className="btn small" onClick={() => openArtifact(c.id)}>Open file</button> : null}
                {auth.can("crew.decide") && c.source !== "starter" ? <button className="btn small" disabled={busy} onClick={() => run(() => verify({ id: c.id, verified: c.confidence !== "verified" }))}>{c.confidence === "verified" ? "Unverify" : "Mark verified"}</button> : null}
              </div>
            </div>
          ))}
          {items.data && !(items.data as any[]).length ? <Empty title="Nothing here yet">Add what you learn, or ask the agent to research and record findings with sources.</Empty> : null}
        </div>
      </section>
    </div>
  );
}
