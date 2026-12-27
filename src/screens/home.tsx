import { useAuth, useFeltKit, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { STAGES, STAGE_LABEL } from "../../shared/rules";
import { ago, ConfidenceBadge, Failure, SourceBadge, useRun, useTick, who, WS_STATUS, type Screen } from "../ui";
import { describeEntry } from "./activity";
import type { AgentSessions } from "./agent";
import { useMembers } from "../App";

/**
 * Mission Control: what we are trying to accomplish, where we are, what changed, what needs attention, what is
 * happening automatically, and what to do next. Every number is a count of records; none is an estimate.
 */
export function Home({ o, go, sessions }: { o: any; go: (s: Screen, prompt?: string) => void; sessions: AgentSessions }) {
  useTick();
  const auth = useAuth();
  const client = useFeltKit();
  const timeline = useQueryState(api.activity.timeline, { limit: 8 });
  const activate = useRun();
  const members = useMembers();
  const stageIndex = STAGES.indexOf(o.mission.stage);
  const e = o.evidence;
  const nextButton = () => {
    switch (o.next.action) {
      case "activate-agent":
        return auth.can("feltkit.workers.write") ? (
          <button className="btn agent" disabled={activate.busy} onClick={() => activate.run(async () => { await client.eve("crew").activate(); sessions.refresh(); })}>{activate.busy ? "Activating…" : "Activate the agent"}</button>
        ) : <span className="small muted">An owner or admin activates it.</span>;
      case "invite": return <button className="btn primary" onClick={() => go("team")}>Invite people</button>;
      case "decide": return <button className="btn primary" onClick={() => go("decisions")}>Open decisions</button>;
      case "verify": return <button className="btn primary" onClick={() => go("context")}>Review findings</button>;
      case "research": return <button className="btn agent" onClick={() => go("agent", "Research our first assumption: who is the customer and what problem do they pay to solve? Record each finding with its source.")}>Ask the agent</button>;
      case "unblock": case "start": return <button className="btn primary" onClick={() => go("work")}>Open work</button>;
      default: return <button className="btn agent" onClick={() => go("agent", "What changed since we last talked, and what do you recommend next?")}>Ask the agent</button>;
    }
  };
  return (
    <div className="stack loose">
      <section className="panel mission" aria-labelledby="mission-title">
        <div className="spread">
          <div className="eyebrow">Mission</div>
          <div className="stage" aria-label="Stage">{STAGES.map((s, i) => <span key={s} className={i === stageIndex ? "on" : i < stageIndex ? "past" : ""}>{STAGE_LABEL[s]}</span>)}</div>
        </div>
        <h1 id="mission-title">{o.mission.title}</h1>
        <p className="mission-outcome">{o.mission.outcome}</p>
        <div className="measures" aria-label="Evidence">
          <div><strong>{e.verified}</strong><span className="small muted">verified findings</span></div>
          <div><strong>{e.decisions}</strong><span className="small muted">decisions made</span></div>
          <div><strong>{e.tasksDone}<span className="muted" style={{ fontSize: 14 }}>/{e.tasks}</span></strong><span className="small muted">tasks done</span></div>
          <div><strong>{e.unverified + e.hypotheses}</strong><span className="small muted">assumptions to test</span></div>
        </div>
      </section>

      <section className="next" aria-label="Next step">
        <div className="grow"><div className="eyebrow">Next</div><h2>{o.next.title}</h2><p>{o.next.detail}</p></div>
        {nextButton()}
      </section>
      <Failure error={activate.error} />

      <div className="grid-2">
        <div className="stack loose">
          <section className="panel">
            <div className="panel-head"><h2>Workstreams</h2><button className="btn ghost small" onClick={() => go("work")}>Open work</button></div>
            <div className="list">
              {o.workstreams.map((w: any) => (
                <button key={w.id} className="item click" onClick={() => go("work")}>
                  <span className={`dot-status s-${w.status}`} style={{ marginTop: 7 }} />
                  <div className="grow stack tight">
                    <div className="spread"><strong className="clip">{w.name}</strong><span className="small muted">{WS_STATUS[w.status]}</span></div>
                    <div className="meter" aria-label={`${w.done} of ${w.tasks} tasks done`}>
                      <i className="m-done" style={{ width: `${w.tasks ? (100 * w.done) / w.tasks : 0}%` }} />
                      <i className="m-active" style={{ width: `${w.tasks ? (100 * w.active) / w.tasks : 0}%` }} />
                      <i className="m-blocked" style={{ width: `${w.tasks ? (100 * w.blocked) / w.tasks : 0}%` }} />
                    </div>
                    <div className="row small muted"><span>{w.done}/{w.tasks} done</span>{w.active ? <span>· {w.active} active</span> : null}{w.blocked ? <span className="badge danger">{w.blocked} blocked</span> : null}<span>· {w.evidence} verified</span></div>
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2>Recent activity</h2><button className="btn ghost small" onClick={() => go("activity")}>All activity</button></div>
            <div className="list">
              {(timeline.data ?? []).map((entry: any) => (
                <div key={entry.id} className="item">
                  <div className="grow small"><strong>{who(entry.actor, members)}</strong> {describeEntry(entry)}</div>
                  <span className="tiny muted">{ago(entry.at)}</span>
                </div>
              ))}
              {timeline.data && timeline.data.length === 0 ? <div className="item small muted">Nothing yet.</div> : null}
            </div>
          </section>
        </div>

        <div className="stack loose">
          <section className="panel">
            <div className="panel-head"><h2>Needs attention</h2></div>
            <div className="list">
              {sessions.waiting ? (
                <button className="item click" onClick={() => go("agent")}><span className="badge warn">Approval</span><div className="grow small">The agent is waiting for {sessions.waiting === 1 ? "an approval" : `${sessions.waiting} approvals`}.</div></button>
              ) : null}
              {o.attention.blocked.map((t: any) => (
                <button key={t.id} className="item click" onClick={() => go("work")}><span className="badge danger">Blocked</span><div className="grow small"><div className="clip">{t.title}</div><div className="muted tiny">{t.workstream}</div></div></button>
              ))}
              {o.attention.decisions.map((d: any) => (
                <button key={d.id} className="item click" onClick={() => go("decisions")}><span className="badge accent">Decide</span><div className="grow small">{d.question}<div className="muted tiny">proposed by {who(d.proposedBy)}</div></div></button>
              ))}
              {o.attention.unverified.slice(0, 4).map((c: any) => (
                <button key={c.id} className="item click" onClick={() => go("context")}><ConfidenceBadge confidence="unverified" /><div className="grow small"><div className="clip">{c.title}</div><div className="tiny"><SourceBadge source={c.source} /></div></div></button>
              ))}
              {!sessions.waiting && !o.attention.blocked.length && !o.attention.decisions.length && !o.attention.unverified.length ? <div className="item small muted">Nothing needs attention.</div> : null}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2>Agent</h2><button className="btn ghost small" onClick={() => go("agent")}>Open</button></div>
            <div className="panel-pad stack">
              {!o.agentActive ? <p className="small muted">Not active in this workspace yet.</p> : sessions.latest ? (
                <>
                  <div className="row"><span className={`badge ${sessions.latest.state === "working" ? "agent" : sessions.latest.state === "waiting" ? "warn" : sessions.latest.state === "failed" ? "danger" : ""}`}>{sessions.latest.state === "working" ? "Working" : sessions.latest.state === "waiting" ? "Waiting for you" : sessions.latest.state === "failed" ? "Failed" : "Idle"}</span><span className="small muted">{ago(sessions.latest.createdAt)}</span></div>
                  <p className="small clip">{sessions.latest.title}</p>
                </>
              ) : <p className="small muted">Active. Ask it to research, record findings, or draft a plan.</p>}
              {o.agentActive ? <button className="btn agent small" onClick={() => go("agent", "What should we focus on next, given the mission and what we know so far?")}>Ask the agent</button> : null}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2>Latest findings</h2><button className="btn ghost small" onClick={() => go("context")}>Context</button></div>
            <div className="list">
              {o.recentFindings.length ? o.recentFindings.slice(0, 5).map((c: any) => (
                <div key={c.id} className="item"><div className="grow small stack tight"><div className="clip" style={{ fontWeight: 600 }}>{c.title}</div><div className="row"><SourceBadge source={c.source} /><ConfidenceBadge confidence={c.confidence} /><span className="tiny muted">{ago(c.createdAt)}</span></div></div></div>
              )) : <div className="item small muted">No findings yet. The agent records what it learns here.</div>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
