import { useState } from "react";
import { useAuth, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Checklist, Empty, Failure, Field, go, Loading, Modal, PageHead, Toggle, useRun } from "../ui";
import { ModelInput } from "./chat";

export function Agents({ id }: { id?: string }) {
  const agents = useQuery(api.agents.list, {});
  const auth = useAuth();
  const createChat = useMutation(api.chat.create);
  const [editing, setEditing] = useState<string | "new" | null>(id === "new" ? "new" : null);
  const [external, setExternal] = useState(false);
  if (!agents) return <Loading />;
  return (
    <div className="page">
      <PageHead
        title="Agents"
        subtitle="An agent is instructions, a model, and exactly the tools, knowledge and context you allow it. Connect agents you already run, too."
        actions={<>{auth.can("workshop.connections") ? <button className="btn" onClick={() => setExternal(true)}>Connect an agent</button> : null}<button className="btn primary" onClick={() => setEditing("new")}>Create agent</button></>}
      />
      {agents.length === 0 ? (
        <div className="panel"><Empty title="No agents yet" action={<button className="btn primary" onClick={() => setEditing("new")}>Create your first agent</button>}>Start with a name and instructions. Add tools, knowledge and handoffs when you need them.</Empty></div>
      ) : (
        <div className="grid2">
          {agents.map((a) => (
            <div key={a.id} className="card">
              <div className="spread">
                <h2>{a.name}</h2>
                <span className="badge">{a.kind === "external" ? "external" : "native"}</span>
              </div>
              <p className="small muted">{a.description || (a.kind === "external" ? a.external?.url : a.instructions.slice(0, 140)) || "No description."}</p>
              <div className="row wrap tiny">
                {a.model ? <span className="badge">{a.model}</span> : a.external ? <span className="badge">{a.external.model}</span> : <span className="badge">workspace default model</span>}
                {a.tools.length ? <span className="badge accent">{a.tools.length} tools</span> : null}
                {a.collections.length ? <span className="badge know">{a.collections.length} collections</span> : null}
                {a.handoffs.length ? <span className="badge">{a.handoffs.length} handoffs</span> : null}
                <span className={`badge ${a.reuse ? "context" : ""}`}>{a.reuse ? "uses prior context" : "no prior context"}</span>
              </div>
              <div className="row">
                <button className="btn small primary" onClick={() => void createChat({ agentId: a.id }).then(({ id }) => go(`chat/${id}`))}>Chat</button>
                {a.kind === "native" ? <button className="btn small" onClick={() => setEditing(a.id)}>Edit</button> : null}
                <a className="btn small ghost" href={`#/runs?agent=${a.id}`}>Runs</a>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="panel panel-pad stack tight">
        <h3>Agents working inside Workshop</h3>
        <p className="small muted">Workshop's capabilities — knowledge search, context recall, remembering, adding documents — are also published through AppPort and MCP at <code>{window.location.origin}/mcp</code>, under the same permissions as a person: an external agent acting for someone can do exactly what they could, and their contextual-reuse switches apply.</p>
      </div>
      {editing ? <AgentEditor id={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      {external ? <ExternalAgent onClose={() => setExternal(false)} /> : null}
    </div>
  );
}

function AgentEditor({ id, onClose }: { id: string | null; onClose(): void }) {
  const agents = useQuery(api.agents.list, {});
  const tools = useQuery(api.agents.tools, {});
  const providers = useQuery(api.providers.list, {});
  const collections = useQuery(api.knowledge.listCollections, {});
  const projects = useQuery(api.settings.listProjects, {});
  const create = useMutation(api.agents.create);
  const update = useMutation(api.agents.update);
  const remove = useMutation(api.agents.remove);
  const current = id ? agents?.find((a) => a.id === id) : undefined;
  const [f, setF] = useState(() => ({
    name: current?.name ?? "",
    description: current?.description ?? "",
    instructions: current?.instructions ?? "",
    providerId: current?.providerId ?? "",
    model: current?.model ?? "",
    tools: current?.tools ?? [],
    autoApprove: current?.autoApprove ?? [],
    collections: current?.collections ?? [],
    handoffs: current?.handoffs ?? [],
    projectId: current?.projectId ?? "",
    reuse: current?.reuse ?? true,
  }));
  const { busy, error, run } = useRun();
  if (id && !current) return null;
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const provider = providers?.find((p) => p.id === f.providerId);
  const save = () =>
    run(async () => {
      const body = { name: f.name, description: f.description, instructions: f.instructions, ...(f.providerId ? { providerId: f.providerId } : {}), ...(f.model ? { model: f.model } : {}), tools: f.tools, autoApprove: f.autoApprove.filter((t: string) => f.tools.includes(t)), collections: f.collections, handoffs: f.handoffs, ...(f.projectId ? { projectId: f.projectId } : {}), reuse: f.reuse };
      if (id) await update({ id, ...body });
      else await create(body);
      onClose();
    });
  return (
    <Modal title={id ? `Edit ${current!.name}` : "Create agent"} onClose={onClose} footer={<>{id ? <button className="btn danger" style={{ marginRight: "auto" }} onClick={() => run(async () => { if (confirm("Delete this agent?")) { await remove({ id }); onClose(); } })}>Delete</button> : null}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name.trim()} onClick={() => void save()}>Save</button></>}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label="Description"><input className="input" value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
      <Field label="Instructions"><textarea className="input" rows={5} value={f.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder="You are a careful research assistant. Cite your sources." /></Field>
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field label="Provider" hint="Empty: the person's default."><select className="input" value={f.providerId} onChange={(e) => set({ providerId: e.target.value, model: providers?.find((p) => p.id === e.target.value)?.chatModel ?? "" })}><option value="">Person's default</option>{providers?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Model"><ModelInput provider={provider} value={f.model} onChange={(model) => set({ model })} /></Field>
      </div>
      <Field label="Tools" hint="The agent is offered only these.">
        <Checklist options={(tools ?? []).map((t) => ({ id: t.id, label: <><code>{t.name}</code> <span className="tiny muted">{t.source}</span></>, hint: t.readOnly ? "reads" : "changes things" }))} value={f.tools} onChange={(v) => set({ tools: v })} empty="No tools yet: connect an MCP server in Connections." />
      </Field>
      {f.tools.length ? (
        <Field label="Run without asking" hint="Everything else waits for the person's approval in the conversation. Reads of Workshop's own data never need approval.">
          <Checklist options={(tools ?? []).filter((t) => f.tools.includes(t.id)).map((t) => ({ id: t.id, label: <code>{t.name}</code> }))} value={f.autoApprove} onChange={(v) => set({ autoApprove: v })} />
        </Field>
      ) : null}
      <Field label="Knowledge"><Checklist options={(collections ?? []).filter((c) => !c.projectId || c.projectId === f.projectId).map((c) => ({ id: c.id, label: c.name, hint: `${c.documents} documents` }))} value={f.collections} onChange={(v) => set({ collections: v })} empty="No knowledge collections yet." /></Field>
      <Field label="Can hand work to"><Checklist options={(agents ?? []).filter((a) => a.id !== id).map((a) => ({ id: a.id, label: a.name }))} value={f.handoffs} onChange={(v) => set({ handoffs: v })} empty="No other agents yet." /></Field>
      {projects?.length ? <Field label="Project" hint="An agent in a project works only there."><select className="input" value={f.projectId} onChange={(e) => set({ projectId: e.target.value })}><option value="">No project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field> : null}
      <Toggle checked={f.reuse} onChange={(reuse) => set({ reuse })} label="May use the person's prior context (their own switches still apply)" />
      <Failure error={error} />
    </Modal>
  );
}

function ExternalAgent({ onClose }: { onClose(): void }) {
  const connect = useMutation(api.agents.connectExternal);
  const [f, setF] = useState({ name: "", description: "", url: "", model: "", apiKey: "", reuse: false });
  const { busy, error, run } = useRun();
  return (
    <Modal title="Connect an agent" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name || !f.url || !f.model} onClick={() => run(async () => { await connect({ name: f.name, description: f.description, url: f.url, model: f.model, ...(f.apiKey ? { apiKey: f.apiKey } : {}), reuse: f.reuse }); onClose(); })}>Connect</button></>}>
      <p className="small muted">An agent you already run, if it speaks the OpenAI-compatible chat API (most agent servers and gateways do). Workshop sends it the conversation and records every run. Its key is kept in your workspace's custody.</p>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Endpoint" hint="Its OpenAI-compatible base URL, e.g. https://agent.example.com/v1"><input className="input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
      <Field label="Model name it expects"><input className="input" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
      <Field label="API key (optional)"><input className="input" type="password" autoComplete="off" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></Field>
      <Toggle checked={f.reuse} onChange={(reuse) => setF({ ...f, reuse })} label="Send it the person's relevant prior context" />
      <Failure error={error} />
    </Modal>
  );
}
