import { FeltKitAuthStyles, MembersPanel, TenantSettings, useAuth } from "@feltdb/feltkit/react";

/** The people (and the agent) in this workspace, their roles, and invitations: FeltKit's own panels. */
export function Team() {
  const auth = useAuth();
  return (
    <div className="stack loose">
      <FeltKitAuthStyles />
      <div className="page-head"><div><div className="eyebrow">Team</div><h1>{auth.tenant?.name}</h1><p className="muted small" style={{ marginTop: 6 }}>Owners and admins invite people and set roles. Members work; viewers read. The agent is a member with the agent role.</p></div></div>
      {auth.can("tenant.update") ? <TenantSettings /> : <MembersPanel />}
    </div>
  );
}
