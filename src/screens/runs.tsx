import { useState } from "react";
import { useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Empty, go, Loading, ms, PageHead, Status } from "../ui";

const KINDS = ["chat", "agent", "workflow", "evaluation", "extraction", "ingestion"] as const;

export function Runs({ id }: { id?: string }) {
  const [kind, setKind] = useState<string>(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("kind") ?? "");
  const runId = id?.split("?")[0];
  const runs = useQuery(api.runs.list, kind ? { kind: kind as never, limit: 150 } : { limit: 150 });
  const usage = useQuery(api.runs.usage, {});
  if (runId) return <RunView id={runId} />;
  return (
    <div className="page">
      <PageHead title="Runs" subtitle="Every execution: chat turns, agent runs, workflow steps, evaluations, learning and ingestion. Usage and cost are what the provider reported; nothing is estimated." />
      {usage?.length ? (
        <div className="panel">
          <div className="panel-head"><h2>Usage by model</h2></div>
          <table className="t">
            <thead><tr><th>Model</th><th>Runs</th><th>Failed</th><th>Tokens in / out</th><th>Cost</th><th>p50 / p95 latency</th></tr></thead>
            <tbody>{usage.map((u) => (
              <tr key={`${u.provider}/${u.model}`}>
                <td><b>{u.model}</b> <span className="muted tiny">{u.provider}</span></td>
                <td>{u.runs}</td>
                <td>{u.failed || "—"}</td>
                <td>{u.inputTokens.toLocaleString()} / {u.outputTokens.toLocaleString()}{u.unreported ? <span className="tiny muted"> ({u.unreported} not reported)</span> : null}</td>
                <td>{u.costReported ? u.cost.toFixed(4) : <span className="tiny muted">not reported by provider</span>}</td>
                <td>{ms(u.p50)} / {ms(u.p95)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      <div className="tabs">
        <button className={!kind ? "on" : ""} onClick={() => setKind("")}>All</button>
        {KINDS.map((k) => <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{k}</button>)}
      </div>
      <div className="panel">
        {!runs ? <Loading /> : runs.length === 0 ? <Empty title="No runs yet" /> : (
          <table className="t">
            <thead><tr><th>Run</th><th>Kind</th><th>Model</th><th>Status</th><th>Latency</th><th>Tokens</th><th>When</th></tr></thead>
            <tbody>{runs.map((r) => (
              <tr key={r.id} className="click" onClick={() => go(`runs/${r.id}`)}>
                <td className="clip" style={{ maxWidth: 300 }}>{r.parentRunId ? "↳ " : ""}{r.title}</td>
                <td><span className="badge">{r.kind}</span></td>
                <td className="tiny">{r.model ?? "—"}</td>
                <td><Status status={r.status} /></td>
                <td>{ms(r.latencyMs)}</td>
                <td className="tiny">{r.usage?.inputTokens ?? "—"} / {r.usage?.outputTokens ?? "—"}</td>
                <td className="muted tiny">{ago(r.startedAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function RunView({ id }: { id: string }) {
  const run = useQuery(api.runs.get, { id }) as any;
  if (!run) return <Loading />;
  return (
    <div className="page">
      <PageHead title={run.title} subtitle={<>{run.kind} run · <span className="mono">{run.id}</span></>} actions={<a className="btn ghost" href="#/runs">All runs</a>} />
      <div className="grid2">
        <div className="panel panel-pad">
          <dl className="kv">
            <dt>Status</dt><dd><Status status={run.status} /></dd>
            <dt>Provider / model</dt><dd>{run.provider ?? "—"} / {run.model ?? "—"}</dd>
            <dt>Latency</dt><dd>{ms(run.latencyMs)}</dd>
            <dt>Tokens</dt><dd>{run.usage?.inputTokens ?? "not reported"} in · {run.usage?.outputTokens ?? "not reported"} out</dd>
            <dt>Cost</dt><dd>{typeof run.usage?.cost === "number" ? run.usage.cost : <span className="muted">not reported by the provider</span>}</dd>
            <dt>Started</dt><dd>{new Date(run.startedAt).toLocaleString()}</dd>
            {run.conversationId ? <><dt>Conversation</dt><dd><a href={`#/chat/${run.conversationId}`}>open</a></dd></> : null}
            {run.parentRunId ? <><dt>Part of</dt><dd><a href={`#/runs/${run.parentRunId}`}>parent run</a></dd></> : null}
            {run.generations?.length ? <><dt>Generations</dt><dd className="tiny mono">{run.generations.map((g: any) => g.generationId).join(", ")}</dd></> : null}
          </dl>
          {run.error ? <div className="error" style={{ marginTop: 12 }}><b>{run.error.code}</b>: {run.error.message}</div> : null}
          {run.children?.length ? <div className="stack tight" style={{ marginTop: 12 }}><h3>Sub-runs</h3>{run.children.map((c: any) => <a key={c.id} href={`#/runs/${c.id}`} className="small">{c.title} · {c.status}</a>)}</div> : null}
        </div>
        <div className="panel panel-pad stack tight">
          <h3>Input</h3>
          <pre className="small">{run.input ?? "—"}</pre>
          <h3>Output</h3>
          <pre className="small">{run.output ?? "—"}</pre>
        </div>
      </div>
      <div className="panel panel-pad stack">
        <h2>Trace</h2>
        {run.steps.length ? (
          <div className="steps">
            {run.steps.map((s: any, i: number) => (
              <div key={i} className="step">
                <div className="row"><span className="badge">{s.type}</span><span className="small">{s.summary}</span>{s.durationMs !== undefined ? <span className="tiny muted">{ms(s.durationMs)}</span> : null}</div>
                {s.detail ? <StepDetail type={s.type} detail={s.detail} /> : null}
              </div>
            ))}
          </div>
        ) : <span className="small muted">No steps recorded.</span>}
      </div>
    </div>
  );
}

function StepDetail({ type, detail }: { type: string; detail: any }) {
  if (type === "context") {
    return (
      <div className="stack tight">
        <span className="tiny muted">{detail.enabled ? "Contextual reuse on" : `Off: ${detail.reason}`}</span>
        {detail.candidates?.map((c: any) => <div key={c.id} className="tiny"><span className="badge context">{c.scope}</span> {c.text} <span className="muted">({c.reason}, {c.score})</span></div>)}
      </div>
    );
  }
  if (type === "retrieval") {
    return <div className="stack tight">{detail.results?.map((r: any, i: number) => <div key={i} className="tiny"><span className="badge know">{r.method}</span> {r.document} <span className="muted">score {r.score}{r.lexical !== null ? `, lexical ${r.lexical}` : ""}{r.semantic !== null ? `, semantic ${r.semantic}` : ""}</span></div>)}{detail.skipped?.length ? <span className="tiny muted">Skipped: {detail.skipped.map((s: any) => `${s.id} (${s.reason})`).join(", ")}</span> : null}</div>;
  }
  return <details><summary className="tiny muted">Details</summary><pre className="tiny">{JSON.stringify(detail, null, 2).slice(0, 6000)}</pre></details>;
}
