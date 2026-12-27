import { useEffect, useState } from "react";
import { useAction, useAuth, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, Failure, Field, Loading, Modal, PageHead, Status, Toggle, useRun } from "../ui";
import { ModelInput } from "./chat";

export function Connections() {
  const auth = useAuth();
  const providers = useQuery(api.providers.list, {});
  const connections = useQuery(api.connections.list, {});
  const [addProvider, setAddProvider] = useState(false);
  const [addTool, setAddTool] = useState(false);
  const admin = auth.can("workshop.providers");
  if (!providers || !connections) return <Loading />;
  return (
    <div className="page">
      <PageHead title="Connections" subtitle="The model providers and tool servers this workspace uses. Keys are kept in the workspace's own custody: sealed, audited, and never shown again — not even to you." />
      <div className="panel">
        <div className="panel-head">
          <div><h2>Model providers</h2><p className="small muted">Bring your own account: OpenAI, Anthropic, OpenCode, Ollama, or any OpenAI-compatible server.</p></div>
          {admin ? <button className="btn primary" onClick={() => setAddProvider(true)}>Connect provider</button> : <span className="small muted">Owners and admins connect providers.</span>}
        </div>
        {providers.length === 0 ? <Empty title="No providers yet">{admin ? "Connect one to start chatting." : "Ask a workspace owner or admin to connect one."}</Empty> : (
          <div className="list">{providers.map((p) => <ProviderRow key={p.id} p={p} admin={admin} />)}</div>
        )}
      </div>
      <div className="panel">
        <div className="panel-head">
          <div><h2>Tools (MCP servers)</h2><p className="small muted">Agents may use a server's tools only if you give them to the agent; anything that changes something waits for approval unless you allow it.</p></div>
          {auth.can("workshop.connections") ? <button className="btn" onClick={() => setAddTool(true)}>Add MCP server</button> : null}
        </div>
        {connections.length === 0 ? <Empty title="No tool servers yet">Add an MCP server (Streamable HTTP) to give agents its tools.</Empty> : (
          <div className="list">{connections.map((c) => <ConnectionRow key={c.id} c={c} admin={auth.can("workshop.connections")} />)}</div>
        )}
      </div>
      {addProvider ? <AddProvider onClose={() => setAddProvider(false)} /> : null}
      {addTool ? <AddMcp onClose={() => setAddTool(false)} /> : null}
    </div>
  );
}

function ProviderRow({ p, admin }: { p: any; admin: boolean }) {
  const test = useAction(api.providers.test);
  const update = useMutation(api.providers.update);
  const rotate = useMutation(api.providers.rotateKey);
  const remove = useMutation(api.providers.remove);
  const setDefault = useMutation(api.settings.setDefaultModel);
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useRun();
  return (
    <div className="item" style={{ alignItems: "flex-start" }}>
      <span className={`dot ${p.status === "ok" ? "ok" : p.status === "failed" ? "danger" : "warn"}`} style={{ marginTop: 8 }} />
      <div className="grow stack tight">
        <div className="row wrap"><strong>{p.name}</strong><span className="badge">{p.provider}</span><Status status={p.status} />{p.hasKey ? <span className="badge">key in custody</span> : null}</div>
        <div className="small muted">Chat model: <b>{p.chatModel ?? "—"}</b> · Embeddings: <b>{p.embeddingModel ?? "none"}</b>{p.endpoint ? <> · {p.endpoint}</> : null}{p.lastCheckedAt ? <> · checked {ago(p.lastCheckedAt)}</> : null}{p.models.length ? <> · {p.models.length} models available</> : null}</div>
        {p.lastError ? <div className="error">{p.lastError}</div> : null}
        <Failure error={error ?? test.error} />
        {editing ? <EditProvider p={p} onClose={() => setEditing(false)} update={update} rotate={rotate} /> : null}
      </div>
      <div className="row">
        <button className="btn small" disabled={test.running} onClick={() => void test.run({ id: p.id })}>{test.running ? "Testing…" : "Test"}</button>
        {p.chatModel ? <button className="btn small ghost" disabled={busy} onClick={() => run(() => setDefault({ providerId: p.id, model: p.chatModel }))}>Use as my default</button> : null}
        {admin ? <button className="btn small" onClick={() => setEditing(!editing)}>Edit</button> : null}
        {admin ? <button className="btn small danger" onClick={() => confirm(`Disconnect ${p.name}? Its key is revoked.`) && run(() => remove({ id: p.id }))}>Remove</button> : null}
      </div>
    </div>
  );
}

function EditProvider({ p, onClose, update, rotate }: { p: any; onClose(): void; update: (a: any) => Promise<unknown>; rotate: (a: any) => Promise<unknown> }) {
  const [chatModel, setChatModel] = useState(p.chatModel ?? "");
  const [embeddingModel, setEmbeddingModel] = useState(p.embeddingModel ?? "");
  const [key, setKey] = useState("");
  const { busy, error, run } = useRun();
  return (
    <div className="panel panel-pad stack" style={{ boxShadow: "none" }}>
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field label="Chat model"><ModelInput provider={p} value={chatModel} onChange={setChatModel} /></Field>
        <Field label="Embeddings model" hint="For semantic search; Workshop stores 1536-dimensional vectors."><input className="input" value={embeddingModel} onChange={(e) => setEmbeddingModel(e.target.value)} placeholder="text-embedding-3-small" /></Field>
      </div>
      {p.hasKey ? <Field label="Replace the key" hint="The old key is retired and erased."><input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></Field> : null}
      <Failure error={error} />
      <div className="row"><button className="btn small primary" disabled={busy} onClick={() => run(async () => { await update({ id: p.id, chatModel, embeddingModel }); if (key) await rotate({ id: p.id, apiKey: key }); onClose(); })}>Save</button><button className="btn small" onClick={onClose}>Cancel</button></div>
    </div>
  );
}

function AddProvider({ onClose }: { onClose(): void }) {
  const catalogAction = useAction(api.providers.catalog);
  const [catalog, setCatalog] = useState<any[] | undefined>(undefined);
  useEffect(() => {
    void catalogAction.run({}).then((c) => setCatalog(c as any[]), () => setCatalog([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const connect = useAction(api.providers.connect);
  const test = useAction(api.providers.test);
  const setDefault = useMutation(api.settings.setDefaultModel);
  const [f, setF] = useState({ provider: "anthropic", name: "", endpoint: "", apiKey: "", chatModel: "", embeddingModel: "", makeDefault: true });
  const { busy, error, run } = useRun();
  const entry = catalog?.find((c) => c.id === f.provider);
  return (
    <Modal title="Connect a model provider" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !entry || (entry.credential === "required" && !f.apiKey) || (!entry.endpoint && !f.endpoint)} onClick={() => run(async () => {
      const { id } = (await connect.run({ name: f.name || entry!.name, provider: f.provider, ...(f.endpoint ? { endpoint: f.endpoint } : {}), ...(f.apiKey ? { apiKey: f.apiKey } : {}), ...(f.chatModel ? { chatModel: f.chatModel } : {}), ...(f.embeddingModel ? { embeddingModel: f.embeddingModel } : {}) })) as { id: string };
      const t = (await test.run({ id })) as any;
      if (f.makeDefault && (f.chatModel || t.models?.[0])) await setDefault({ providerId: id, model: f.chatModel || t.models[0] });
      onClose();
    })}>{busy ? "Connecting…" : "Connect and test"}</button></>}>
      <Field label="Provider"><select className="input" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value, chatModel: "", endpoint: "" })}>{catalog?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Name" hint="How it appears in Workshop."><input className="input" placeholder={entry?.name} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      {entry?.customEndpoint ? <Field label="Endpoint" hint={entry.endpoint ? `Default: ${entry.endpoint}` : "Your server's OpenAI-compatible base URL."}><input className="input" value={f.endpoint} onChange={(e) => setF({ ...f, endpoint: e.target.value })} placeholder={entry.endpoint ?? "https://…/v1"} /></Field> : null}
      {entry?.credential !== "none" ? <Field label={`API key${entry?.credential === "optional" ? " (optional)" : ""}`} hint="Sent once, kept sealed in this workspace's custody, used only for calls you make. Never shown again."><input className="input" type="password" autoComplete="off" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></Field> : null}
      <Field label="Chat model" hint="Leave empty to pick from the models the provider lists after testing."><input className="input" aria-label="Chat model" list="suggested" value={f.chatModel} onChange={(e) => setF({ ...f, chatModel: e.target.value })} /><datalist id="suggested">{entry?.suggested.map((m: string) => <option key={m} value={m} />)}</datalist></Field>
      {entry?.embeddings ? <Field label="Embeddings model (optional)" hint="Enables semantic search in knowledge and memory."><input className="input" value={f.embeddingModel} onChange={(e) => setF({ ...f, embeddingModel: e.target.value })} placeholder="text-embedding-3-small" /></Field> : null}
      <Toggle checked={f.makeDefault} onChange={(makeDefault) => setF({ ...f, makeDefault })} label="Make it my default model" />
      <Failure error={error} />
    </Modal>
  );
}

function ConnectionRow({ c, admin }: { c: any; admin: boolean }) {
  const test = useAction(api.connections.test);
  const setEnabled = useMutation(api.connections.setEnabled);
  const remove = useMutation(api.connections.remove);
  const { error, run } = useRun();
  return (
    <div className="item" style={{ alignItems: "flex-start" }}>
      <span className={`dot ${c.status === "ok" ? "ok" : c.status === "failed" ? "danger" : "warn"}`} style={{ marginTop: 8 }} />
      <div className="grow stack tight">
        <div className="row wrap"><strong>{c.name}</strong><span className="badge">MCP</span><Status status={c.status} />{!c.enabled ? <span className="badge">disabled</span> : null}</div>
        <div className="small muted clip">{c.url}{c.lastCheckedAt ? <> · checked {ago(c.lastCheckedAt)}</> : null}</div>
        {c.tools.length ? <div className="row wrap">{c.tools.map((t: any) => <span key={t.name} className="badge" title={t.description}>{t.name}{t.readOnly ? " · reads" : ""}</span>)}</div> : <span className="small muted">Test it to discover its tools.</span>}
        {c.lastError ? <div className="error">{c.lastError}</div> : null}
        <Failure error={error ?? test.error} />
      </div>
      <div className="row">
        <button className="btn small" disabled={test.running} onClick={() => void test.run({ id: c.id })}>{test.running ? "Testing…" : "Test"}</button>
        {admin ? <button className="btn small" onClick={() => run(() => setEnabled({ id: c.id, enabled: !c.enabled }))}>{c.enabled ? "Disable" : "Enable"}</button> : null}
        {admin ? <button className="btn small danger" onClick={() => confirm(`Remove ${c.name}?`) && run(() => remove({ id: c.id }))}>Remove</button> : null}
      </div>
    </div>
  );
}

function AddMcp({ onClose }: { onClose(): void }) {
  const add = useMutation(api.connections.add);
  const test = useAction(api.connections.test);
  const [f, setF] = useState({ name: "", url: "", token: "" });
  const { busy, error, run } = useRun();
  return (
    <Modal title="Add an MCP server" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name || !f.url} onClick={() => run(async () => { const { id } = await add({ name: f.name, url: f.url, ...(f.token ? { token: f.token } : {}) }); await test.run({ id }); onClose(); })}>Add and test</button></>}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Address" hint="Streamable HTTP endpoint, e.g. https://tools.example.com/mcp. Private networks are refused outside development."><input className="input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
      <Field label="Bearer token (optional)" hint="Kept in the workspace's custody; sent only to this server."><input className="input" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} /></Field>
      <Failure error={error} />
    </Modal>
  );
}
