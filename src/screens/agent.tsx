import { useCallback, useEffect, useRef, useState } from "react";
import type { EveAgentStatus, EveFact, EveSessionInfo } from "@feltdb/feltkit/client";
import { useAuth, useFeltKit } from "@feltdb/feltkit/react";
import { ago, Empty, Failure, readSession, TOOL_LABEL, useRun, useTick, type SessionState } from "../ui";
import { useMembers } from "../App";

const AGENT = "crew";

export interface AgentSessions {
  status: EveAgentStatus | null;
  sessions: Array<EveSessionInfo & { state: SessionState; waiting: number }>;
  latest: (EveSessionInfo & { state: SessionState }) | null;
  waiting: number;
  error: unknown;
  refresh(): void;
}

/**
 * The workspace's sessions with its agent and their state, as eve recorded them: refreshed every few seconds
 * while the page is open (the agent's work does not depend on it; this only shows it).
 */
export function useAgentSessions(): AgentSessions {
  const client = useFeltKit();
  const [status, setStatus] = useState<EveAgentStatus | null>(null);
  const [sessions, setSessions] = useState<AgentSessions["sessions"]>([]);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const agent = client.eve(AGENT);
        const s = await agent.status();
        if (!live) return;
        setStatus(s);
        if (!s.activated) return setSessions([]);
        const list = await agent.sessions();
        const recent = await Promise.all(list.slice(0, 6).map(async (x) => {
          const read = readSession(await agent.history(x.id).catch(() => [] as EveFact[]));
          return { ...x, state: read.state, waiting: read.waiting.length };
        }));
        if (live) { setSessions([...recent, ...list.slice(6).map((x) => ({ ...x, state: "idle" as SessionState, waiting: 0 }))]); setError(null); }
      } catch (e) {
        if (live) setError(e);
      }
    };
    void load();
    const t = setInterval(load, 4000);
    return () => { live = false; clearInterval(t); };
  }, [client, tick]);
  return { status, sessions, latest: sessions[0] ?? null, waiting: sessions.reduce((n, s) => n + s.waiting, 0), error, refresh: () => setTick((n) => n + 1) };
}

const SUGGESTIONS = [
  "Research our target customer segments and record each finding with its source.",
  "Draft a customer interview guide as an artifact.",
  "Review the workspace and propose the decision we should make next.",
  "What changed since we last talked, and what do you recommend next?",
];

export function Agent({ sessions, prompt, onPromptUsed }: { sessions: AgentSessions; prompt: string | null; onPromptUsed(): void }) {
  useTick();
  const auth = useAuth();
  const client = useFeltKit();
  const [open, setOpen] = useState<string | null>(null);
  const activate = useRun();
  const s = sessions.status;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !sessions.sessions[0]) return;
    opened.current = true;
    if (!prompt) setOpen(sessions.sessions[0].id);
  }, [sessions.sessions, prompt]);
  if (!s) return sessions.error ? <Failure error={sessions.error} /> : <Empty title="Loading the agent…" />;
  return (
    <div className="stack loose">
      <div className="page-head"><div><div className="eyebrow">Agent</div><h1>{s.displayName}</h1></div>
        {s.activated ? <button className="btn agent" onClick={() => setOpen(null)}>New conversation</button> : null}</div>
      <section className="panel">
        <div className="agent-head">
          <div className="agent-avatar" aria-hidden>✦</div>
          <div className="grow stack tight">
            <div className="row wrap"><strong>{s.activated ? "Member of this workspace" : "Not active here"}</strong><span className={`badge ${s.state === "ready" ? "ok" : "warn"}`}>{s.state === "ready" ? "Running" : s.state}</span></div>
            <p className="small muted">Responsible for research, recording findings and artifacts, proposing decisions and next steps, and noting progress. It works only through this workspace's capabilities, as a member with the agent role, under the permissions of the person it works with. Changes to the plan wait for a person's approval.</p>
          </div>
          {!s.activated && auth.can("feltkit.workers.write") ? <button className="btn agent" disabled={activate.busy} onClick={() => activate.run(async () => { await client.eve(AGENT).activate(); sessions.refresh(); })}>Activate</button> : null}
        </div>
        <details className="panel-pad" style={{ borderTop: "1px solid var(--line)" }}>
          <summary className="small" style={{ cursor: "pointer" }}>What it can do ({s.capabilities.length} capabilities)</summary>
          <div className="chips" style={{ marginTop: 10 }}>
            {s.capabilities.map((c) => <span key={c.capability} className={`badge ${c.approval === "required" ? "warn" : ""}`} title={c.allowed ? "" : "You may not call this, so it cannot do it for you"}>{c.capability}{c.approval === "required" ? " · needs approval" : ""}{c.allowed ? "" : " · not for you"}</span>)}
          </div>
        </details>
        <Failure error={activate.error ?? sessions.error} />
      </section>
      {s.activated ? (
        <div className="work">
          <div className="stack tight streams" aria-label="Conversations">
            {sessions.sessions.map((x) => (
              <button key={x.id} aria-current={open === x.id} onClick={() => setOpen(x.id)}>
                <span className="small clip" style={{ fontWeight: 600 }}>{x.title}</span>
                <span className="row tiny muted">{x.waiting ? <span className="badge warn">Waiting</span> : x.state === "working" ? <span className="badge agent">Working</span> : null}{ago(x.createdAt)}</span>
              </button>
            ))}
            {!sessions.sessions.length ? <p className="small muted" style={{ padding: 8 }}>No conversations yet.</p> : null}
          </div>
          {open ? <Session key={open} id={open} onChanged={sessions.refresh} /> : <NewSession prompt={prompt} onPromptUsed={onPromptUsed} onStarted={(id) => { setOpen(id); sessions.refresh(); }} />}
        </div>
      ) : <Empty title="Activate the agent to work with it">Activation makes it a member of this workspace with the agent role. You can remove it from Team at any time.</Empty>}
    </div>
  );
}

function NewSession({ prompt, onPromptUsed, onStarted }: { prompt: string | null; onPromptUsed(): void; onStarted(id: string): void }) {
  const client = useFeltKit();
  const [text, setText] = useState(prompt ?? "");
  const { busy, error, run } = useRun();
  useEffect(() => { if (prompt) { setText(prompt); onPromptUsed(); } }, [prompt]);
  const start = (message: string) => run(async () => onStarted((await client.eve(AGENT).start(message)).sessionId));
  return (
    <section className="panel">
      <div className="panel-head"><h2>New conversation</h2></div>
      <div className="suggest" style={{ paddingTop: 14 }}>{SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => setText(s)}>{s}</button>)}</div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void start(text.trim()); }}>
        <label className="sr" htmlFor="agent-new">Message the agent</label>
        <textarea id="agent-new" className="textarea grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Give it instructions, context or a question" style={{ height: 88 }} />
        <button className="btn agent" disabled={busy || !text.trim()}>{busy ? "Starting…" : "Send"}</button>
      </form>
      <div style={{ padding: "0 14px 14px" }}><Failure error={error} /></div>
    </section>
  );
}

function Session({ id, onChanged }: { id: string; onChanged(): void }) {
  const client = useFeltKit();
  const members = useMembers();
  const [facts, setFacts] = useState<EveFact[] | null>(null);
  const [text, setText] = useState("");
  const send = useRun();
  const answer = useRun();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => client.eve(AGENT).follow(id, setFacts), [client, id]);
  const read = facts ? readSession(facts) : null;
  useEffect(() => { if (read) onChanged(); }, [read?.state, read?.waiting.length]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [read?.entries.length]);
  const respond = useCallback((interactionId: string, decision: "approve" | "deny") => answer.run(async () => { await client.eve(AGENT).answer(id, interactionId, decision); onChanged(); }), [client, id]);
  if (!read) return <section className="panel"><Empty title="Loading the conversation…" /></section>;
  return (
    <section className="panel" aria-label="Conversation">
      <div className="panel-head">
        <div className="row"><span className={`badge ${read.state === "working" ? "agent" : read.state === "waiting" ? "warn" : read.state === "failed" ? "danger" : ""}`}>{read.state === "working" ? "Working" : read.state === "waiting" ? "Waiting for approval" : read.state === "failed" ? "Failed" : "Idle"}</span></div>
        <span className="tiny muted">Recorded durably: it continues if you close this page.</span>
      </div>
      <div className="transcript">
        {read.entries.map((e) => {
          if (e.kind === "user") return <div key={e.key} className="bubble user"><div className="tiny" style={{ opacity: 0.8 }}>{members.get(e.by) ?? e.by}</div>{e.text}</div>;
          if (e.kind === "assistant") return <div key={e.key} className="bubble assistant">{e.text}</div>;
          if (e.kind === "call") return (
            <details key={e.key} className="call">
              <summary className="row"><span className={`badge ${e.outcome === "completed" ? "ok" : e.outcome ? "danger" : "agent"}`}>{e.outcome === "completed" ? "Done" : e.outcome ? e.outcome : "Running"}</span><span>{TOOL_LABEL[e.tool] ?? e.tool}</span><span className="tiny muted">{e.tool.replace(/_/g, ".")}</span>{e.clearedBy ? <span className="badge accent">approved</span> : null}</summary>
              <code>in: {JSON.stringify(e.input)}</code>
              {e.output !== undefined ? <code>out: {JSON.stringify(e.output).slice(0, 600)}</code> : null}
            </details>
          );
          return (
            <div key={e.key} className="approval">
              <div className="spread"><strong>{e.prompt}</strong>{e.outcome ? <span className={`badge ${e.outcome === "approved" ? "ok" : "danger"}`}>{e.outcome}</span> : <span className="badge warn">Needs a person</span>}</div>
              {!e.outcome ? (
                <>
                  <p className="small">Approving records an approval of exactly this request, by you; the agent then runs it under your workspace's rules.</p>
                  <div className="row"><button className="btn primary" disabled={answer.busy} onClick={() => respond(e.interactionId, "approve")}>Approve</button><button className="btn" disabled={answer.busy} onClick={() => respond(e.interactionId, "deny")}>Deny</button></div>
                </>
              ) : null}
            </div>
          );
        })}
        {read.state === "working" ? <div className="tiny muted">The agent is working…</div> : null}
        <div ref={end} />
      </div>
      <Failure error={answer.error ?? send.error} />
      <form className="composer" onSubmit={(e) => { e.preventDefault(); const m = text.trim(); if (m) void send.run(async () => { await client.eve(AGENT).send(id, m); setText(""); onChanged(); }); }}>
        <label className="sr" htmlFor="agent-reply">Reply</label>
        <textarea id="agent-reply" className="textarea grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={read.state === "working" ? "Steer it: add context or change direction" : "Reply, or give it the next instruction"} />
        <button className="btn agent" disabled={send.busy || !text.trim()}>Send</button>
      </form>
    </section>
  );
}
