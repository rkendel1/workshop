import { useState } from "react";
import { AccountSettings, InvitationsPanel, MembersPanel, useAuth, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { ago, Failure, Field, Loading, PageHead, Toggle, useRun } from "../ui";
import { ModelInput } from "./chat";

export function Settings() {
  const auth = useAuth();
  const mine = useQuery(api.settings.mine, {});
  const providers = useQuery(api.providers.list, {});
  const projects = useQuery(api.settings.listProjects, {});
  const setReuse = useMutation(api.settings.setReuse);
  const setDefault = useMutation(api.settings.setDefaultModel);
  const createProject = useMutation(api.settings.createProject);
  const updateProject = useMutation(api.settings.updateProject);
  const [providerId, setProviderId] = useState<string>("");
  const [model, setModel] = useState("");
  const [projectName, setProjectName] = useState("");
  const { busy, error, run } = useRun();
  if (!mine || !providers || !projects) return <Loading />;
  const pid = providerId || mine.providerId || "";
  const provider = providers.find((p) => p.id === pid);
  return (
    <div className="page">
      <PageHead title="Settings" />
      <div className="panel panel-pad stack">
        <div className="spread">
          <div>
            <h2>Contextual reuse</h2>
            <p className="small muted" style={{ maxWidth: "70ch" }}>When on, Workshop may offer relevant things you said in earlier conversations to models and agents — with their source, inside your project and agent boundaries. When off, nothing from earlier conversations is retrieved or sent anywhere, and nothing new is learned. This setting overrides every project, agent and conversation setting. Your knowledge collections are separate and keep working.</p>
          </div>
          <Toggle checked={mine.reuse} onChange={(v) => void setReuse({ reuse: v })} label={<b>{mine.reuse ? "On" : "Off"}</b>} />
        </div>
      </div>
      <div className="panel panel-pad stack">
        <h2>Default model</h2>
        <p className="small muted">Used for new conversations and for agents without their own model.</p>
        {providers.length ? (
          <div className="row wrap">
            <select className="input" style={{ width: 220 }} value={pid} onChange={(e) => { setProviderId(e.target.value); setModel(providers.find((p) => p.id === e.target.value)?.chatModel ?? ""); }}>{!pid ? <option value="">Choose…</option> : null}{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <div style={{ width: 260 }}><ModelInput provider={provider} value={model || (pid === mine.providerId ? mine.model ?? "" : "")} onChange={setModel} /></div>
            <button className="btn" disabled={busy || !pid} onClick={() => run(() => setDefault({ providerId: pid, model: model || mine.model || provider?.chatModel || "" }))}>Save</button>
          </div>
        ) : <p className="small">No providers yet. <a href="#/connections">Connect one</a>.</p>}
        <Failure error={error} />
      </div>
      <div className="panel">
        <div className="panel-head"><div><h2>Projects</h2><p className="small muted">A project is a boundary: context learned in it stays in it, and its knowledge is only searched from it.</p></div></div>
        <div className="list">
          {projects.map((p) => (
            <div key={p.id} className="item">
              <div className="grow"><div style={{ fontWeight: 600 }}>{p.name}</div><div className="tiny muted">{p.description || "No description"} · created {ago(p.createdAt)}</div></div>
              <Toggle checked={p.reuse} onChange={(v) => void updateProject({ id: p.id, reuse: v })} label="Reuse context" />
            </div>
          ))}
          <form className="item" onSubmit={(e) => { e.preventDefault(); if (projectName.trim()) void run(async () => { await createProject({ name: projectName }); setProjectName(""); }); }}>
            <input className="input grow" placeholder="New project name" value={projectName} onChange={(e) => setProjectName(e.target.value)} />
            <button className="btn" disabled={!projectName.trim()}>Add project</button>
          </form>
        </div>
      </div>
      {auth.can("tenant.members.manage") || auth.can("tenant.invitations.create") ? (
        <div className="panel panel-pad stack">
          <h2>People</h2>
          <MembersPanel />
          <InvitationsPanel />
        </div>
      ) : null}
      {auth.can("workshop.audit") ? <AuditLog /> : null}
      <div className="panel panel-pad stack">
        <h2>Your account</h2>
        <AccountSettings />
      </div>
    </div>
  );
}

function AuditLog() {
  const log = useQuery(api.settings.auditLog, { limit: 50 });
  return (
    <div className="panel">
      <div className="panel-head"><div><h2>Audit trail</h2><p className="small muted">Who changed keys, agents, connections, context and settings — written with each change.</p></div></div>
      {!log ? <Loading /> : (
        <table className="t">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Subject</th></tr></thead>
          <tbody>{(log as any[]).map((e) => <tr key={e.id}><td className="tiny muted">{ago(e.at ?? e.createdAt ?? e.timestamp)}</td><td className="tiny">{e.actor?.name ?? e.actor?.id ?? e.by ?? "—"}</td><td><code className="tiny">{e.type}</code></td><td className="tiny muted">{e.subjectType}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

void Field;
