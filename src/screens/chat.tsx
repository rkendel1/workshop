import { useEffect, useMemo, useRef, useState } from "react";
import { useAction, useFeltKit, useMutation, useOwnActions, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Markdown } from "../markdown";
import { ago, Checklist, Empty, Failure, Field, go, Loading, Modal, Status, Toggle, useRun } from "../ui";

type Source = { kind: "knowledge" | "context"; marker: string; id: string; title: string; excerpt: string; score: number; reason: string; cited: boolean; documentId?: string; collectionId?: string; conversationId?: string };

export function Chat({ conversationId }: { conversationId?: string }) {
  const [projectFilter, setProjectFilter] = useState<string>("");
  const list = useQuery(api.chat.list, projectFilter ? { projectId: projectFilter } : {});
  const projects = useQuery(api.settings.listProjects, {});
  const [creating, setCreating] = useState(conversationId === "new");
  useEffect(() => {
    setCreating(conversationId === "new");
  }, [conversationId]);
  const current = conversationId && conversationId !== "new" ? conversationId : undefined;
  return (
    <div className="chat">
      <div className="convs">
        <div className="convs-head">
          <button className="btn primary" onClick={() => setCreating(true)}>+ New chat</button>
          {projects?.length ? (
            <select className="input" aria-label="Project" value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
              <option value="">All conversations</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : null}
        </div>
        <div className="convs-list">
          {!list ? <Loading /> : list.length === 0 ? <p className="small muted" style={{ padding: "8px 10px" }}>No conversations yet.</p> : list.map((c) => (
            <button key={c.id} className={`conv ${c.id === current ? "on" : ""}`} onClick={() => go(`chat/${c.id}`)}>
              <div className="t clip">{c.title}</div>
              <div className="tiny muted row">{ago(c.updatedAt)}{c.excludeFromReuse ? <span title="Excluded from contextual reuse">· not reused</span> : null}</div>
            </button>
          ))}
        </div>
      </div>
      {current ? <Conversation key={current} id={current} /> : <div className="thread-wrap"><Empty title="Pick a conversation, or start one" action={<button className="btn primary" onClick={() => setCreating(true)}>New chat</button>}>Talk to a model directly, or to one of your agents. Each conversation can use your knowledge and, if you allow it, context from earlier conversations.</Empty></div>}
      {creating ? <NewChat onClose={() => (conversationId === "new" ? go("chat") : setCreating(false))} /> : null}
    </div>
  );
}

function NewChat({ onClose }: { onClose(): void }) {
  const agents = useQuery(api.agents.list, {});
  const providers = useQuery(api.providers.list, {});
  const projects = useQuery(api.settings.listProjects, {});
  const collections = useQuery(api.knowledge.listCollections, {});
  const settings = useQuery(api.settings.mine, {});
  const create = useMutation(api.chat.create);
  const [mode, setMode] = useState<"model" | "agent">("model");
  const [agentId, setAgentId] = useState("");
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [projectId, setProjectId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const { busy, error, run } = useRun();
  useEffect(() => {
    if (settings && !providerId) {
      setProviderId(settings.providerId ?? providers?.[0]?.id ?? "");
      setModel(settings.model ?? providers?.[0]?.chatModel ?? "");
    }
  }, [settings, providers, providerId]);
  const provider = providers?.find((p) => p.id === providerId);
  const usable = (collections ?? []).filter((c) => !c.projectId || c.projectId === projectId);
  return (
    <Modal title="New chat" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (mode === "agent" ? !agentId : !providerId || !model)} onClick={() => run(async () => { const { id } = await create({ ...(mode === "agent" ? { agentId } : { providerId, model }), ...(projectId ? { projectId } : {}), collections: picked }); onClose(); go(`chat/${id}`); })}>Start</button></>}>
      <div className="tabs">
        <button className={mode === "model" ? "on" : ""} onClick={() => setMode("model")}>With a model</button>
        <button className={mode === "agent" ? "on" : ""} onClick={() => setMode("agent")}>With an agent</button>
      </div>
      {mode === "model" ? (
        providers?.length ? (
          <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <Field label="Provider"><select className="input" value={providerId} onChange={(e) => { setProviderId(e.target.value); setModel(providers.find((p) => p.id === e.target.value)?.chatModel ?? ""); }}>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Model"><ModelInput provider={provider} value={model} onChange={setModel} /></Field>
          </div>
        ) : <div className="notice">Connect a model provider first. <a href="#/connections">Open Connections</a></div>
      ) : agents?.length ? (
        <Field label="Agent"><select className="input" value={agentId} onChange={(e) => setAgentId(e.target.value)}><option value="">Choose…</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.kind === "external" ? " (external)" : ""}</option>)}</select></Field>
      ) : <div className="notice">No agents yet. <a href="#/agents">Create one</a></div>}
      {projects?.length ? <Field label="Project" hint="Context learned in a project stays in it."><select className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">No project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field> : null}
      <Field label="Knowledge" hint="Collections this conversation may retrieve from (an agent's own collections are added).">
        <Checklist options={usable.map((c) => ({ id: c.id, label: c.name, hint: `${c.documents} documents` }))} value={picked} onChange={setPicked} empty="No knowledge collections yet." />
      </Field>
      <Failure error={error} />
    </Modal>
  );
}

export function ModelInput({ provider, value, onChange }: { provider?: { models: string[]; chatModel: string | null } | undefined; value: string; onChange(v: string): void }) {
  const options = [...new Set([...(provider?.chatModel ? [provider.chatModel] : []), ...(provider?.models ?? [])])];
  return (
    <>
      <input className="input" aria-label="Model" list="model-options" value={value} onChange={(e) => onChange(e.target.value)} placeholder="model id" />
      <datalist id="model-options">{options.map((m) => <option key={m} value={m} />)}</datalist>
    </>
  );
}

function Conversation({ id }: { id: string }) {
  const data = useQuery(api.chat.get, { id });
  const agents = useQuery(api.agents.list, {});
  const send = useAction(api.chat.send);
  const client = useFeltKit();
  const attachmentLink = useMutation(api.chat.attachmentLink);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<Array<{ id: string; name: string }>>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ messageId: string; marker?: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const upload = useRun();
  const messages = data?.messages ?? [];
  useEffect(() => {
    void bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, send.text]);
  if (!data) return <div className="thread-wrap"><Loading /></div>;
  const c = data.conversation;
  const agent = agents?.find((a) => a.id === c.agentId);
  const liveSources = send.events.find((e) => e.type === "sources") as unknown as { knowledge: Source[]; context: Source[]; reuse: { enabled: boolean; reason: string } } | undefined;
  const submit = async () => {
    const content = draft.trim();
    if (!content || send.running) return;
    setDraft("");
    setPending(content);
    const attached = files.map((f) => f.id);
    setFiles([]);
    try {
      const r = await send.run({ conversationId: id, content, ...(attached.length ? { attachments: attached } : {}) });
      setFocus({ messageId: (r as { messageId: string }).messageId });
    } catch {
      /* shown from send.error */
    } finally {
      setPending(null);
    }
  };
  const attach = (file: File) =>
    upload.run(async () => {
      const link = await attachmentLink({ conversationId: id, name: file.name, contentType: file.type || "text/plain" });
      const stored = await client.uploadFile(link, file, { name: file.name, contentType: file.type || "text/plain" });
      setFiles((f) => [...f, { id: stored.id, name: file.name }]);
    });
  const focused = messages.find((m: any) => m.id === focus?.messageId) ?? [...messages].reverse().find((m: any) => m.role === "assistant");
  return (
    <>
      <div className="thread-wrap">
        <div className="thread-head">
          <div className="grow">
            <div className="clip" style={{ fontWeight: 650 }}>{c.title}</div>
            <div className="tiny muted">{agent ? <>Agent · {agent.name}</> : <>Model · {c.model ?? "default"}</>}{c.excludeFromReuse ? " · excluded from reuse" : ""}{!c.useContext ? " · prior context off here" : ""}</div>
          </div>
          <button className="btn small" onClick={() => setShowSettings(true)}>Settings</button>
        </div>
        <div className="thread">
          <div className="thread-inner">
            {messages.length === 0 && !pending ? <Empty title={agent ? `Ask ${agent.name}` : "Say something"}>{agent?.description || "Answers stream as they are written. Sources and prior context appear on the right."}</Empty> : null}
            {messages.map((m: any) => <Message key={m.id} m={m} onCite={(marker) => setFocus({ messageId: m.id, marker })} conversationId={id} agentName={agent?.name} />)}
            {pending ? (
              <>
                <div className="msg user"><div className="bubble">{pending}</div></div>
                <div className="msg assistant">
                  <div className="who">{agent?.name ?? "Assistant"}{send.events.some((e) => e.type === "handoff") ? <span className="badge accent">handing off…</span> : null}</div>
                  {liveSources && liveSources.context.length ? <div className="tiny muted">Considering {liveSources.context.length} item(s) of prior context</div> : null}
                  <div className="body typing"><Markdown text={send.text} /></div>
                </div>
              </>
            ) : null}
            <Failure error={send.error} />
            <div ref={bottom} />
          </div>
        </div>
        <div className="composer">
          <div className="composer-inner">
            {files.length ? <div className="row wrap">{files.map((f) => <span key={f.id} className="badge">{f.name} <button className="btn ghost small" onClick={() => setFiles(files.filter((x) => x.id !== f.id))} aria-label={`Remove ${f.name}`}>✕</button></span>)}</div> : null}
            <textarea aria-label="Message" placeholder={agent ? `Message ${agent.name}…` : "Message…"} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); } }} />
            <div className="spread">
              <label className="btn ghost small" style={{ cursor: "pointer" }}>
                Attach
                <input type="file" hidden accept=".txt,.md,.csv,.json,.html,text/*,application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f); e.target.value = ""; }} />
              </label>
              <div className="row">
                <Failure error={upload.error} />
                {send.running ? <button className="btn" onClick={() => send.cancel()}>Stop</button> : <button className="btn primary" disabled={!draft.trim()} onClick={() => void submit()}>Send</button>}
              </div>
            </div>
          </div>
        </div>
      </div>
      <Inspector conversation={c} message={focused as any} marker={focus?.marker} live={send.running ? liveSources : undefined} />
      {showSettings ? <ConversationSettings conversation={c} onClose={() => setShowSettings(false)} /> : null}
    </>
  );
}

function Message({ m, onCite, conversationId, agentName }: { m: any; onCite(marker: string): void; conversationId: string; agentName?: string }) {
  if (m.role === "user") {
    return (
      <div className="msg user">
        <div className="bubble">{m.content}</div>
        {m.attachments?.length ? <div className="tiny muted">Attached: {m.attachments.map((a: any) => a.name).join(", ")}</div> : null}
      </div>
    );
  }
  const reused = (m.sources as Source[]).filter((s) => s.kind === "context" && s.cited);
  return (
    <div className="msg assistant">
      <div className="who">{agentName ?? "Assistant"}{m.runId ? <a className="tiny" href={`#/runs/${m.runId}`}>run</a> : null}</div>
      <div className="body"><Markdown text={m.content} onCite={onCite} /></div>
      {m.structured !== undefined ? <details><summary className="small muted">Structured output</summary><pre className="panel panel-pad">{JSON.stringify(m.structured, null, 2)}</pre></details> : null}
      {reused.length ? <Reused items={reused} conversationId={conversationId} /> : null}
      {m.toolCalls?.length ? <div className="stack tight">{m.toolCalls.map((t: any) => <ToolCall key={t.id} call={t} messageId={m.id} />)}</div> : null}
    </div>
  );
}

/** Contextual reuse, said plainly: what was used, where it came from, and the controls over it. */
function Reused({ items, conversationId }: { items: Source[]; conversationId: string }) {
  const dismiss = useMutation(api.context.dismiss);
  const revoke = useMutation(api.context.setStatus);
  const [done, setDone] = useState<Record<string, string>>({});
  return (
    <div className="attribution">
      {items.map((s) => (
        <div key={s.id} className="reused">
          <div><span className="badge context">Prior context</span> {s.title}</div>
          <div className="tiny muted">This answer drew on something from an earlier conversation. It may not apply here.</div>
          {done[s.id] ? <div className="tiny">{done[s.id]}</div> : (
            <div className="row wrap">
              {s.conversationId ? <a className="btn small" href={`#/chat/${s.conversationId}`}>Open the original conversation</a> : null}
              <button className="btn small" onClick={() => void dismiss({ conversationId, itemId: s.id }).then(() => setDone({ ...done, [s.id]: "Won't be offered again in this conversation." }))}>Not relevant here</button>
              <button className="btn small danger" onClick={() => void revoke({ id: s.id, status: "revoked" }).then(() => setDone({ ...done, [s.id]: "Forgotten everywhere. Restore it from Memory if needed." }))}>Forget this</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ToolCall({ call, messageId }: { call: any; messageId: string }) {
  const decide = useAction(api.chat.decideTool);
  const sync = useAction(api.chat.syncToolCalls);
  const own = useOwnActions({ state: "proposed" });
  const { busy, error, run } = useRun();
  const waiting = call.state === "awaiting_approval" || call.state === "proposed";
  const approve = (yes: boolean) =>
    run(async () => {
      if (call.state === "awaiting_approval") await decide.run({ messageId, callId: call.id, approve: yes });
      else {
        const action = own.actions?.find((a) => a.actionId === call.actionId);
        if (!action) throw new Error("This proposal is no longer waiting (it may have expired).");
        if (yes) await own.approve(action);
        else await own.reject(action, "Rejected in chat");
        await sync.run({ messageId });
      }
    });
  return (
    <div className="toolcall">
      <div className="spread">
        <span><span className="badge accent">tool</span> <code>{call.name}</code></span>
        <Status status={call.state} />
      </div>
      <details><summary className="tiny muted">Input{call.output !== undefined ? " and result" : ""}</summary><pre className="tiny">{JSON.stringify(call.input, null, 2)}</pre>{call.output !== undefined ? <pre className="tiny">{typeof call.output === "string" ? call.output : JSON.stringify(call.output, null, 2)}</pre> : null}</details>
      {waiting ? (
        <div className="row">
          <span className="small grow">This tool changes something. Run it?</span>
          <button className="btn small" disabled={busy} onClick={() => void approve(false)}>Reject</button>
          <button className="btn small primary" disabled={busy} onClick={() => void approve(true)}>Approve</button>
        </div>
      ) : null}
      <Failure error={error} />
    </div>
  );
}

function Inspector({ conversation, message, marker, live }: { conversation: any; message?: any; marker?: string; live?: { knowledge: Source[]; context: Source[]; reuse: { enabled: boolean; reason: string } } }) {
  const sources: Source[] = live ? [...live.knowledge, ...live.context] : (message?.sources ?? []);
  const run = useQuery(api.runs.get, message?.runId && !live ? { id: message.runId } : "skip");
  const reuseStep = (run as any)?.steps?.find((s: any) => s.type === "context");
  const knowledge = sources.filter((s) => s.kind === "knowledge");
  const context = sources.filter((s) => s.kind === "context");
  return (
    <aside className="inspector" aria-label="Sources and context">
      <div className="stack tight">
        <h3>Prior context</h3>
        {live ? (
          <span className="small muted">{live.reuse.enabled ? `${live.context.length} offered` : live.reuse.reason}</span>
        ) : reuseStep ? <span className="small muted">{reuseStep.summary}</span> : <span className="small muted">{conversation.useContext ? "Shown for each answer." : "Off in this conversation."}</span>}
        {context.map((s) => <SourceCard key={s.id} s={s} highlight={s.marker === marker} />)}
      </div>
      <div className="stack tight">
        <h3>Knowledge</h3>
        {knowledge.length ? knowledge.map((s) => <SourceCard key={s.id} s={s} highlight={s.marker === marker} />) : <span className="small muted">{conversation.collections.length ? "Nothing retrieved for this answer." : "No collections in this conversation."}</span>}
      </div>
      {run ? (
        <div className="stack tight">
          <h3>Run</h3>
          <dl className="kv">
            <dt>Model</dt><dd>{(run as any).provider}/{(run as any).model}</dd>
            <dt>Latency</dt><dd>{(run as any).latencyMs ?? "—"} ms</dd>
            <dt>Tokens</dt><dd>{(run as any).usage?.inputTokens ?? "—"} in · {(run as any).usage?.outputTokens ?? "—"} out</dd>
          </dl>
          <a className="small" href={`#/runs/${(run as any).id}`}>Open the full trace</a>
        </div>
      ) : null}
    </aside>
  );
}

function SourceCard({ s, highlight }: { s: Source; highlight: boolean }) {
  return (
    <div className={`source ${s.cited ? "cited" : ""}`} style={highlight ? { outline: "2px solid var(--accent)" } : undefined}>
      <div className="spread">
        <span className={`cite ${s.kind === "knowledge" ? "k" : "c"}`}>{s.marker}</span>
        <span className="tiny muted">{s.reason === "profile" ? "standing interest" : `${s.reason} · ${s.score.toFixed(2)}`}{s.cited ? " · cited" : " · not used"}</span>
      </div>
      <div style={{ fontWeight: 600 }} className="small">{s.title}</div>
      <div className="tiny ink2">{s.excerpt.slice(0, 280)}</div>
      {s.kind === "context" && s.conversationId ? <a className="tiny" href={`#/chat/${s.conversationId}`}>From an earlier conversation</a> : null}
      {s.kind === "knowledge" && s.collectionId ? <a className="tiny" href={`#/knowledge/${s.collectionId}`}>Open the collection</a> : null}
    </div>
  );
}

function ConversationSettings({ conversation: c, onClose }: { conversation: any; onClose(): void }) {
  const providers = useQuery(api.providers.list, {});
  const collections = useQuery(api.knowledge.listCollections, {});
  const configure = useMutation(api.chat.configure);
  const exclude = useMutation(api.context.setExcluded);
  const forget = useMutation(api.context.forgetConversation);
  const remove = useMutation(api.chat.remove);
  const [providerId, setProviderId] = useState<string>(c.providerId ?? "");
  const [model, setModel] = useState<string>(c.model ?? "");
  const [temperature, setTemperature] = useState<string>(c.temperature === undefined ? "" : String(c.temperature));
  const [system, setSystem] = useState<string>(c.system ?? "");
  const [structured, setStructured] = useState<string>(c.structured ?? "");
  const [picked, setPicked] = useState<string[]>(c.collections);
  const [useContext, setUseContext] = useState<boolean>(c.useContext);
  const [title, setTitle] = useState<string>(c.title);
  const { busy, error, run } = useRun();
  const usable = useMemo(() => (collections ?? []).filter((x) => !x.projectId || x.projectId === c.projectId), [collections, c.projectId]);
  const provider = providers?.find((p) => p.id === providerId);
  return (
    <Modal title="Conversation settings" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await configure({ id: c.id, title, ...(c.agentId ? {} : { ...(providerId ? { providerId } : {}), ...(model ? { model } : {}) }), ...(temperature ? { temperature: Number(temperature) } : {}), system, structured, collections: picked, useContext }); onClose(); })}>Save</button></>}>
      <Field label="Title"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      {!c.agentId ? (
        <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <Field label="Provider"><select className="input" value={providerId} onChange={(e) => setProviderId(e.target.value)}><option value="">Workspace default</option>{providers?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Model"><ModelInput provider={provider} value={model} onChange={setModel} /></Field>
        </div>
      ) : <p className="small muted">This conversation uses its agent's model, tools and instructions.</p>}
      <Field label="Temperature" hint="Leave empty for the model's default. Some models (current Claude models) refuse it."><input className="input" type="number" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(e.target.value)} /></Field>
      <Field label="Instructions" hint="Added to the agent's or model's instructions for this conversation."><textarea className="input" value={system} onChange={(e) => setSystem(e.target.value)} /></Field>
      <Field label="Structured output" hint="A JSON Schema the answers must follow. Answers are parsed; a parse failure is recorded on the run."><textarea className="input mono" placeholder='{"type":"object","properties":{"ideas":{"type":"array","items":{"type":"string"}}}}' value={structured} onChange={(e) => setStructured(e.target.value)} /></Field>
      <Field label="Knowledge"><Checklist options={usable.map((x) => ({ id: x.id, label: x.name, hint: `${x.documents} documents` }))} value={picked} onChange={setPicked} empty="No knowledge collections yet." /></Field>
      <div className="divider" />
      <h3>Contextual reuse</h3>
      <Toggle checked={useContext} onChange={setUseContext} label="Use context from my earlier conversations here" />
      <div className="stack tight">
        <Toggle checked={c.excludeFromReuse} onChange={(v) => void exclude({ conversationId: c.id, excluded: v })} label="Keep this conversation out of future reuse" />
        <span className="tiny muted">Nothing new is learned from it, and what was learned is no longer offered anywhere.</span>
      </div>
      <div className="row wrap">
        <button className="btn small" onClick={() => run(async () => { await forget({ conversationId: c.id }); })}>Forget what was learned from it</button>
        <button className="btn small danger" onClick={() => run(async () => { if (confirm("Delete this conversation? What was learned from it stays in Memory until you forget it.")) { await remove({ id: c.id }); onClose(); go("chat"); } })}>Delete conversation</button>
      </div>
      <Failure error={error} />
    </Modal>
  );
}
