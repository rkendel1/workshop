import { useState } from "react";
import { AcceptInvitation, SignIn, useAuth, useAuthRedirect, useQuery, useTenant } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { ThemeToggle } from "./theme";
import { Failure, Loading, go, useRoute, useRun, type Screen } from "./ui";
import { Home } from "./screens/home";
import { Chat } from "./screens/chat";
import { Agents } from "./screens/agents";
import { Knowledge } from "./screens/knowledge";
import { Connections } from "./screens/connections";
import { Workflows } from "./screens/workflows";
import { Memory } from "./screens/memory";
import { Runs } from "./screens/runs";
import { Evaluations } from "./screens/evaluations";
import { Settings } from "./screens/settings";

export function App() {
  const auth = useAuth();
  const { redirect } = useAuthRedirect();
  if (auth.loading) return <Loading label="Opening Workshop" />;
  if (!auth.user) {
    return (
      <div className="center">
        <div className="welcome">
          {redirect?.kind === "invitation" ? <AcceptInvitation brand={{ name: "Workshop" }} /> : <SignIn brand={{ name: "Workshop" }} title="Sign in to Workshop" />}
        </div>
      </div>
    );
  }
  if (!auth.tenant) return <ChooseWorkspace />;
  return <Shell key={auth.tenant.id} />;
}

/** Signed in, in no workspace yet: open one, accept an invitation, or start one. */
function ChooseWorkspace() {
  const tenant = useTenant();
  const [name, setName] = useState("My workshop");
  const { busy, error, run } = useRun();
  return (
    <div className="center">
      <div className="welcome">
        <div className="hero">
          <div className="brand"><span className="brand-mark">W</span> Workshop</div>
          <h1>Your AI workspace</h1>
          <p className="muted">Bring your own models and agents, give them your knowledge and tools, and keep the context that matters from one conversation to the next — with everything inspectable.</p>
        </div>
        <AcceptInvitation brand={{ name: "Workshop" }} />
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
          <p className="small muted">A workspace is private to its members: its keys, agents, knowledge and runs are never visible to another.</p>
          <input className="input" aria-label="Workspace name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          <Failure error={error ?? tenant.error} />
          <div><button className="btn primary" disabled={busy || !name.trim()}>Create workspace</button></div>
        </form>
      </div>
    </div>
  );
}

const NAV: Array<{ id: Screen; label: string; icon: string }> = [
  { id: "home", label: "Home", icon: "⌂" },
  { id: "chat", label: "Chat", icon: "✎" },
  { id: "agents", label: "Agents", icon: "✦" },
  { id: "knowledge", label: "Knowledge", icon: "❏" },
  { id: "connections", label: "Connections", icon: "⇄" },
  { id: "workflows", label: "Workflows", icon: "⟶" },
  { id: "memory", label: "Memory", icon: "◎" },
  { id: "runs", label: "Runs", icon: "≡" },
  { id: "evaluations", label: "Evaluations", icon: "✓" },
  { id: "settings", label: "Settings", icon: "⚙" },
];

function Shell() {
  const auth = useAuth();
  const tenant = useTenant();
  const route = useRoute();
  const screen = (NAV.some((n) => n.id === route[0]) ? route[0] : "home") as Screen;
  const [navOpen, setNavOpen] = useState(false);
  const settings = useQuery(api.settings.mine, {});
  const open = (id: Screen) => {
    setNavOpen(false);
    go(id);
  };
  return (
    <div className={`shell ${navOpen ? "nav-open" : ""}`}>
      <aside className="side">
        <div className="brand"><span className="brand-mark">W</span> Workshop</div>
        <nav className="nav" aria-label="Main">
          {NAV.map((n) => (
            <button key={n.id} className={screen === n.id ? "on" : ""} onClick={() => open(n.id)} aria-current={screen === n.id ? "page" : undefined}>
              <span className="ico" aria-hidden>{n.icon}</span>
              {n.label}
              {n.id === "memory" && settings && !settings.reuse ? <span className="count">off</span> : null}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          {tenant.tenants.length > 1 ? (
            <select className="input" aria-label="Workspace" value={auth.tenant?.id} onChange={(e) => void tenant.switchTo(e.target.value)}>
              {tenant.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          ) : (
            <div className="small" style={{ fontWeight: 600 }}>{auth.tenant?.name}</div>
          )}
          <div className="spread">
            <span className="small muted clip" title={auth.user?.displayName ?? auth.user?.id}>{auth.user?.displayName ?? auth.user?.id}</span>
            <button className="btn ghost small" onClick={() => void auth.signOut()}>Sign out</button>
          </div>
          <ThemeToggle />
        </div>
      </aside>
      <main className="main">
        <div className="mobile-bar">
          <button className="btn small" onClick={() => setNavOpen(!navOpen)} aria-label="Menu">☰</button>
          <strong>{NAV.find((n) => n.id === screen)?.label}</strong>
        </div>
        {screen === "home" ? <Home /> : null}
        {screen === "chat" ? <Chat conversationId={route[1]} /> : null}
        {screen === "agents" ? <Agents id={route[1]} /> : null}
        {screen === "knowledge" ? <Knowledge id={route[1]} /> : null}
        {screen === "connections" ? <Connections /> : null}
        {screen === "workflows" ? <Workflows id={route[1]} /> : null}
        {screen === "memory" ? <Memory /> : null}
        {screen === "runs" ? <Runs id={route[1]} /> : null}
        {screen === "evaluations" ? <Evaluations /> : null}
        {screen === "settings" ? <Settings /> : null}
      </main>
    </div>
  );
}
