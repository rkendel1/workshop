import { useEffect, useMemo, useState } from "react";
import { AcceptInvitation, SignIn, TenantSwitcher, useAuth, useAuthRedirect, useConnectionState, useFeltKit, useMutation, useQueryState, useTenant } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { ThemeToggle } from "./theme";
import { Failure, Loading, useRun, type Screen } from "./ui";
import { Home } from "./screens/home";
import { Work } from "./screens/work";
import { ContextScreen } from "./screens/context";
import { Decisions } from "./screens/decisions";
import { Agent, useAgentSessions } from "./screens/agent";
import { Activity } from "./screens/activity";
import { Team } from "./screens/team";

export function App() {
  const auth = useAuth();
  const { redirect } = useAuthRedirect();
  if (auth.loading) return <Loading label="Opening Crew" />;
  if (!auth.user) {
    // An invitation link asks for sign-in itself (as the invited address), so it is the only form shown.
    return (
      <div className="center">
        <div className="welcome">
          {redirect?.kind === "invitation" ? <AcceptInvitation brand={{ name: "Crew" }} /> : <SignIn brand={{ name: "Crew" }} title="Sign in to Crew" />}
        </div>
      </div>
    );
  }
  if (!auth.tenant) return <ChooseWorkspace />;
  return <Workspace key={auth.tenant.id} />;
}

/** Signed in, working in no workspace yet: accept an invitation, open one of yours, or start one. */
function ChooseWorkspace() {
  const tenant = useTenant();
  const [name, setName] = useState("Launch a Business");
  const { busy, error, run } = useRun();
  return (
    <div className="center">
      <div className="welcome">
        <div>
          <div className="eyebrow">Crew</div>
          <h1>Where people and agents get things done together</h1>
          <p className="muted" style={{ marginTop: 8 }}>A workspace holds one mission: the people working on it, the plan, what you have learned and decided, and an agent that works beside you.</p>
        </div>
        <AcceptInvitation brand={{ name: "Crew" }} />
        {tenant.tenants.length ? (
          <div className="panel">
            <div className="panel-head"><h2>Your workspaces</h2></div>
            <div className="list">
              {tenant.tenants.map((t) => (
                <button key={t.id} className="item click" onClick={() => run(() => tenant.switchTo(t.id))}>
                  <div className="grow"><div style={{ fontWeight: 600 }}>{t.name}</div><div className="small muted">{t.role}</div></div>
                  <span className="btn small">Open</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(() => tenant.create(name.trim())); }}>
          <h2>Start a workspace</h2>
          <div className="field">
            <label htmlFor="ws-name">Workspace name</label>
            <input id="ws-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          </div>
          <Failure error={error ?? tenant.error} />
          <div><button className="btn primary" disabled={busy || !name.trim()}>Create workspace</button></div>
        </form>
      </div>
    </div>
  );
}

const NAV: Array<{ id: Screen; label: string; icon: string }> = [
  { id: "home", label: "Home", icon: "◎" },
  { id: "work", label: "Work", icon: "☰" },
  { id: "context", label: "Context", icon: "❏" },
  { id: "decisions", label: "Decisions", icon: "◆" },
  { id: "agent", label: "Agent", icon: "✦" },
  { id: "activity", label: "Activity", icon: "↻" },
  { id: "team", label: "Team", icon: "☺" },
];

function screenFromHash(): Screen {
  const id = location.hash.replace(/^#\/?/, "").split("/")[0] as Screen;
  return NAV.some((n) => n.id === id) ? id : "home";
}

function Workspace() {
  const auth = useAuth();
  const overview = useQueryState(api.workspace.overview);
  const [screen, setScreenState] = useState<Screen>(screenFromHash);
  const [agentPrompt, setAgentPrompt] = useState<string | null>(null);
  const connection = useConnectionState();
  const sessions = useAgentSessions();
  useEffect(() => {
    const on = () => setScreenState(screenFromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = (next: Screen, prompt?: string) => {
    if (prompt) setAgentPrompt(prompt);
    location.hash = `/${next}`;
    setScreenState(next);
    scrollTo({ top: 0 });
  };
  const o = overview.data as any;
  if (overview.error) return <div className="center"><Failure error={overview.error} /></div>;
  if (!o) return <Loading label="Opening the workspace" />;
  if (!o.setup) return <Setup canManage={auth.can("crew.manage")} />;
  const waiting = sessions.waiting;
  const pendingDecisions = o.attention.decisions.length;
  const counts: Partial<Record<Screen, number>> = { agent: waiting, decisions: pendingDecisions };
  const live = connection;
  return (
    <div className="shell">
      <aside className="side" aria-label="Workspace">
        <div className="brand"><span className="brand-mark">C</span>Crew</div>
        <TenantSwitcher allowCreate />
        <nav className="nav">
          {NAV.map((n) => (
            <button key={n.id} aria-current={screen === n.id ? "page" : undefined} onClick={() => go(n.id)}>
              <span aria-hidden>{n.icon}</span>{n.label}
              {counts[n.id] ? <span className="count" aria-label={`${counts[n.id]} waiting`}>{counts[n.id]}</span> : null}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <span className={`live ${live ? "" : "off"}`}>{live ? "Live" : "Reconnecting"}</span>
          <div className="spread small">
            <span className="clip">{auth.user?.displayName ?? auth.user?.id}</span>
            <button className="btn ghost small" onClick={() => void auth.signOut()}>Sign out</button>
          </div>
          <ThemeToggle />
        </div>
      </aside>
      <main className="main">
        <div className="mobile-head">
          <div className="brand"><span className="brand-mark">C</span>{auth.tenant?.name}</div>
          <div className="row"><span className={`live ${live ? "" : "off"}`}>{live ? "Live" : "Reconnecting"}</span><button className="btn small" onClick={() => go("team")}>Team</button></div>
        </div>
        {screen === "home" && <Home o={o} go={go} sessions={sessions} />}
        {screen === "work" && <Work workstreams={o.workstreams} />}
        {screen === "context" && <ContextScreen workstreams={o.workstreams} />}
        {screen === "decisions" && <Decisions workstreams={o.workstreams} />}
        {screen === "agent" && <Agent sessions={sessions} prompt={agentPrompt} onPromptUsed={() => setAgentPrompt(null)} />}
        {screen === "activity" && <Activity />}
        {screen === "team" && <Team />}
      </main>
      <nav className="tabs" aria-label="Workspace">
        {NAV.filter((n) => n.id !== "team").map((n) => (
          <button key={n.id} aria-current={screen === n.id ? "page" : undefined} onClick={() => go(n.id)}>
            <span aria-hidden style={{ fontSize: 17 }}>{n.icon}</span>{n.label}
            {counts[n.id] ? <span className="dot" /> : null}
          </button>
        ))}
      </nav>
    </div>
  );
}

const TEMPLATE = {
  title: "Launch a Business",
  outcome: "Validate and launch a viable business by identifying a real customer problem, validating demand, defining an offer, establishing operational readiness, and executing a launch.",
};

/** The workspace's first minutes: what it is trying to accomplish, and how to start. */
function Setup({ canManage }: { canManage: boolean }) {
  const auth = useAuth();
  const setup = useMutation(api.workspace.setup);
  const [template, setTemplate] = useState<"launch-a-business" | "blank">("launch-a-business");
  const [title, setTitle] = useState(TEMPLATE.title);
  const [outcome, setOutcome] = useState(TEMPLATE.outcome);
  const { busy, error, run } = useRun();
  const pick = (next: "launch-a-business" | "blank") => {
    setTemplate(next);
    if (next === "blank") { if (title === TEMPLATE.title) setTitle(auth.tenant?.name ?? ""); if (outcome === TEMPLATE.outcome) setOutcome(""); }
    else { setTitle(TEMPLATE.title); setOutcome(TEMPLATE.outcome); }
  };
  if (!canManage) return <div className="center"><div className="welcome panel panel-pad"><h2>{auth.tenant?.name}</h2><p className="muted">An owner or admin is setting this workspace up. It will open here as soon as they do.</p></div></div>;
  return (
    <div className="center">
      <form className="welcome" onSubmit={(e) => { e.preventDefault(); void run(() => setup({ title: title.trim(), outcome: outcome.trim(), template })); }}>
        <div>
          <div className="eyebrow">Step 1 of 3 · {auth.tenant?.name}</div>
          <h1>What is this workspace trying to accomplish?</h1>
        </div>
        <div className="choice" role="group" aria-label="Start from">
          <button type="button" aria-pressed={template === "launch-a-business"} onClick={() => pick("launch-a-business")}>
            <strong>Launch a Business</strong>
            <span className="small muted">Five workstreams from customer discovery to go-to-market, with starter tasks and hypotheses to test.</span>
          </button>
          <button type="button" aria-pressed={template === "blank"} onClick={() => pick("blank")}>
            <strong>Start blank</strong>
            <span className="small muted">Your own mission and one workstream. Add the rest as you go.</span>
          </button>
        </div>
        <div className="panel panel-pad stack">
          <div className="field"><label htmlFor="m-title">Mission</label><input id="m-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} /></div>
          <div className="field"><label htmlFor="m-outcome">Desired outcome</label><textarea id="m-outcome" className="textarea" value={outcome} onChange={(e) => setOutcome(e.target.value)} required maxLength={2000} placeholder="What will be true when this succeeds?" /></div>
          {template === "launch-a-business" ? <p className="small muted">Starter content is marked as hypotheses and examples. Nothing in it counts as evidence until someone verifies what they found.</p> : null}
          <Failure error={error} />
          <div className="row"><button className="btn primary" disabled={busy || !title.trim() || !outcome.trim()}>{busy ? "Setting up…" : "Set up the workspace"}</button><span className="small muted">Next: invite people and activate the agent.</span></div>
        </div>
      </form>
    </div>
  );
}

export function useMembers(): Map<string, string> {
  const client = useFeltKit();
  const [names, setNames] = useState(new Map<string, string>());
  useEffect(() => {
    let live = true;
    client.members().then((m) => live && setNames(new Map(m.map((x: any) => [x.principalId, x.displayName ?? x.email ?? x.principalId])))).catch(() => undefined);
    return () => { live = false; };
  }, [client]);
  return useMemo(() => names, [names]);
}
