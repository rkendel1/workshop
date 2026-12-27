import { useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, go, Loading, ms, PageHead, Status, useTick } from "../ui";

export function Home() {
  useTick();
  const o = useQuery(api.settings.overview, {});
  const finish = useMutation(api.settings.finishOnboarding);
  if (!o) return <Loading />;
  const steps = [
    { done: o.steps.provider, title: "Connect a model provider", detail: "Bring your own key for OpenAI, Anthropic, a gateway or a local server. It is kept in your workspace's custody and never shown again.", to: "connections" },
    { done: o.steps.providerTested, title: "Test the connection", detail: "Workshop asks the provider for its models with your key.", to: "connections" },
    { done: o.steps.chat, title: "Start a conversation", detail: "Chat with a model directly. Answers stream; every turn is recorded as a run you can inspect.", to: "chat" },
    { done: o.steps.agent, title: "Create an agent", detail: "Give it instructions, a model, tools and knowledge — or connect one you already run.", to: "agents" },
    { done: o.steps.knowledge, title: "Add knowledge", detail: "Upload documents; agents retrieve from them and cite what they used.", to: "knowledge" },
  ];
  const remaining = steps.filter((s) => !s.done).length;
  return (
    <div className="page">
      <PageHead title="Home" subtitle="Your workspace at a glance." actions={<button className="btn primary" onClick={() => go("chat/new")}>New chat</button>} />
      {!o.onboarded && remaining > 0 ? (
        <div className="panel panel-pad stack">
          <div className="spread">
            <div>
              <h2>Get started</h2>
              <p className="small muted">{remaining === steps.length ? "Five steps; only the first three are needed to chat." : `${steps.length - remaining} of ${steps.length} done.`}</p>
            </div>
            <button className="btn ghost small" onClick={() => void finish({})}>Hide</button>
          </div>
          <div className="checklist">
            {steps.map((s, i) => (
              <div key={s.title} className={`checkitem ${s.done ? "done" : ""}`}>
                <span className="checkmark">{s.done ? "✓" : i + 1}</span>
                <div className="grow">
                  <div style={{ fontWeight: 600 }}>{s.title}</div>
                  <div className="small muted">{s.detail}</div>
                </div>
                {!s.done ? <button className="btn small" onClick={() => go(s.to)}>Open</button> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className="grid3">
        <div className="card stat"><span className="small muted">Providers</span><b>{o.counts.providers}</b></div>
        <div className="card stat"><span className="small muted">Agents</span><b>{o.counts.agents}</b></div>
        <div className="card stat"><span className="small muted">Knowledge collections</span><b>{o.counts.collections}</b></div>
        <div className="card stat">
          <span className="small muted">Remembered context</span>
          <b>{o.counts.memories}</b>
          <span className="tiny">{o.reuse ? <span className="badge context">Contextual reuse on</span> : <span className="badge">Contextual reuse off</span>}</span>
        </div>
      </div>
      <div className="grid2">
        <div className="panel">
          <div className="panel-head"><h2>Recent conversations</h2><button className="btn ghost small" onClick={() => go("chat")}>All</button></div>
          {o.recent.length ? (
            <div className="list">
              {o.recent.map((c) => (
                <button key={c.id} className="item click" onClick={() => go(`chat/${c.id}`)}>
                  <span className="grow clip">{c.title}</span>
                  <span className="tiny muted">{ago(c.updatedAt)}</span>
                </button>
              ))}
            </div>
          ) : (
            <Empty title="No conversations yet">Start one with a model, or with an agent.</Empty>
          )}
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Recent runs</h2><button className="btn ghost small" onClick={() => go("runs")}>All</button></div>
          {o.runs.length ? (
            <div className="list">
              {o.runs.map((r) => (
                <button key={r.id} className="item click" onClick={() => go(`runs/${r.id}`)}>
                  <span className="badge">{r.kind}</span>
                  <span className="grow clip">{r.title}</span>
                  <Status status={r.status} />
                  <span className="tiny muted">{ms(r.latencyMs)}</span>
                </button>
              ))}
            </div>
          ) : (
            <Empty title="Nothing has run yet">Every chat turn, agent run, workflow step and evaluation appears here.</Empty>
          )}
        </div>
      </div>
    </div>
  );
}
