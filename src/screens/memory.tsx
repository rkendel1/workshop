import { useState } from "react";
import { useAuth, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, Field, Loading, Modal, PageHead, Toggle, useRun } from "../ui";

const SCOPES: Array<{ id: string; label: string; help: string }> = [
  { id: "user", label: "About you", help: "Learned from your conversations outside projects. Used in your other conversations, and by agents you allow." },
  { id: "project", label: "Project", help: "Learned inside a project. Never used outside it." },
  { id: "agent", label: "Agent", help: "Learned in conversations with one agent. Only that agent uses it." },
  { id: "conversation", label: "Conversation", help: "Pinned to one conversation." },
  { id: "workspace", label: "Shared", help: "Written by workspace admins for everyone. Not learned from anyone's conversations." },
];

export function Memory() {
  const settings = useQuery(api.settings.mine, {});
  const setReuse = useMutation(api.settings.setReuse);
  const [scope, setScope] = useState("");
  const [status, setStatus] = useState<"active" | "revoked">("active");
  const items = useQuery(api.context.list, { status, ...(scope ? { scope: scope as never } : {}) });
  const [adding, setAdding] = useState(false);
  if (!settings) return <Loading />;
  return (
    <div className="page">
      <PageHead title="Memory" subtitle="What Workshop keeps from your conversations, and where each item came from. This is not your chat history or your documents: it is the short list of things that may help in a different conversation later." actions={<button className="btn" onClick={() => setAdding(true)}>Remember something</button>} />
      <div className={`panel panel-pad stack ${settings.reuse ? "" : ""}`}>
        <div className="spread">
          <div>
            <h2>Contextual reuse is {settings.reuse ? "on" : "off"}</h2>
            <p className="small muted">{settings.reuse ? "Relevant items below may be offered to models and agents in your other conversations, with their source. Nothing is offered across people, workspaces, or out of a project." : "Nothing below is retrieved or sent to any model or agent, and nothing new is learned. Your conversations and knowledge still work."}</p>
          </div>
          <Toggle checked={settings.reuse} onChange={(v) => void setReuse({ reuse: v })} label={settings.reuse ? "On" : "Off"} />
        </div>
      </div>
      <div className="row wrap">
        <div className="tabs" style={{ border: 0 }}>
          <button className={scope === "" ? "on" : ""} onClick={() => setScope("")}>All</button>
          {SCOPES.map((s) => <button key={s.id} className={scope === s.id ? "on" : ""} onClick={() => setScope(s.id)}>{s.label}</button>)}
        </div>
        <span className="grow" />
        <select className="input" style={{ width: 160 }} value={status} onChange={(e) => setStatus(e.target.value as never)} aria-label="Status"><option value="active">In use</option><option value="revoked">Forgotten</option></select>
      </div>
      {scope ? <p className="small muted">{SCOPES.find((s) => s.id === scope)?.help}</p> : null}
      <div className="panel">
        {!items ? <Loading /> : items.length === 0 ? <Empty title={status === "active" ? "Nothing remembered here" : "Nothing forgotten"}>{status === "active" ? "As you chat, Workshop learns durable things you say — interests, preferences, projects, decisions, constraints — each with the message it came from." : null}</Empty> : (
          <div className="list">{items.map((i) => <Item key={i.id} i={i} />)}</div>
        )}
      </div>
      {adding ? <Remember onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

function Item({ i }: { i: any }) {
  const correct = useMutation(api.context.correct);
  const setStatus = useMutation(api.context.setStatus);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(i.text);
  const { busy, error, run } = useRun();
  return (
    <div className="item" style={{ alignItems: "flex-start" }}>
      <div className="grow stack tight">
        {editing ? (
          <div className="row"><input className="input grow" value={text} onChange={(e) => setText(e.target.value)} /><button className="btn small primary" disabled={busy} onClick={() => run(async () => { await correct({ id: i.id, text }); setEditing(false); })}>Save correction</button><button className="btn small" onClick={() => setEditing(false)}>Cancel</button></div>
        ) : <div style={{ fontWeight: 560 }}>{i.text}</div>}
        <div className="row wrap tiny">
          <span className="badge context">{i.kind}</span>
          <span className="badge">{SCOPES.find((s) => s.id === i.scope)?.label ?? i.scope}</span>
          <span className="badge">{i.origin === "extracted" ? "learned" : i.origin}</span>
          {i.uses ? <span className="muted">used {i.uses}×, last {ago(i.lastUsedAt)}</span> : <span className="muted">not used yet</span>}
          <span className="muted">· {ago(i.createdAt)}</span>
        </div>
        {i.source ? <div className="tiny muted">From: “{i.source.excerpt}” — <a href={`#/chat/${i.source.conversationId}`}>open the conversation</a></div> : null}
        {i.correctedFrom ? <div className="tiny muted">Corrects an earlier item.</div> : null}
        <Failure error={error} />
      </div>
      <div className="row">
        {i.status === "active" ? <><button className="btn small" onClick={() => setEditing(true)}>Correct</button><button className="btn small danger" onClick={() => run(() => setStatus({ id: i.id, status: "revoked" }))}>Forget</button></> : <button className="btn small" onClick={() => run(() => setStatus({ id: i.id, status: "active" }))}>Restore</button>}
      </div>
    </div>
  );
}

function Remember({ onClose }: { onClose(): void }) {
  const auth = useAuth();
  const remember = useMutation(api.context.remember);
  const projects = useQuery(api.settings.listProjects, {});
  const agents = useQuery(api.agents.list, {});
  const [f, setF] = useState({ text: "", kind: "preference", scope: "user", projectId: "", agentId: "" });
  const { busy, error, run } = useRun();
  return (
    <Modal title="Remember something" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.text.trim()} onClick={() => run(async () => { await remember({ text: f.text, kind: f.kind as never, scope: f.scope as never, ...(f.scope === "project" ? { projectId: f.projectId } : {}), ...(f.scope === "agent" ? { agentId: f.agentId } : {}) }); onClose(); })}>Remember</button></>}>
      <Field label="What"><input className="input" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} placeholder="Prefers metric units" /></Field>
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field label="Kind"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{["interest", "preference", "project", "decision", "constraint", "topic", "fact"].map((k) => <option key={k}>{k}</option>)}</select></Field>
        <Field label="Scope"><select className="input" value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>{SCOPES.filter((s) => s.id !== "conversation" && (s.id !== "workspace" || auth.can("workshop.shared"))).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field>
      </div>
      {f.scope === "project" ? <Field label="Project"><select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Choose…</option>{projects?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field> : null}
      {f.scope === "agent" ? <Field label="Agent"><select className="input" value={f.agentId} onChange={(e) => setF({ ...f, agentId: e.target.value })}><option value="">Choose…</option>{agents?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field> : null}
      <p className="small muted">{SCOPES.find((s) => s.id === f.scope)?.help}</p>
      <Failure error={error} />
    </Modal>
  );
}
