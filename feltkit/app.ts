/**
 * Crew: a shared workspace where people and an agent work toward an outcome.
 *
 * What FeltKit gives this application, and where each piece lives:
 *   - Workspaces, members, roles, invitations     auth.tenant (every crew collection is per workspace)
 *   - Workstreams, tasks, discussions, claims,
 *     dependencies, follow-ups, work history       FeltKit Boards (feltkit/work.ts), one open board per workspace
 *   - Mission, context, decisions, activity        this file's collections, and app.auditTrail
 *   - The workspace agent                          an eve agent (agent/), run and supervised by FeltKit, acting
 *                                                  only through the capabilities below, as a workspace member,
 *                                                  under the person's work grant, with approvals of exact calls
 *   - Durable background work                      the agent's sessions (eve, stored in FeltDB) and AppPort
 *                                                  Services jobs (follow-ups and reminders)
 *
 * Everything is stored in this application's FeltDB instance (.feltkit/<environment>/state; the agent's sessions
 * under .feltkit/<environment>/eve). `npx feltkit inspect` shows it.
 */
import { feltkit, s } from "@feltdb/feltkit";

/**
 * The server's environment. An AppBoundry artifact has none (no `process`), and does not serve accounts either: there,
 * people sign in through the host. Read it only where it exists, so this module loads on both.
 */
const env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** Account e-mail (sign-in links and codes) where it can be delivered: development's local inbox, or a transport. */
const MAIL = Boolean(env.MAILPORT_URL) || env.NODE_ENV !== "production";

export const app = feltkit({
  name: "workshop",
  description: "A shared workspace where people and agents get things done together.",
  roles: {
    // Every account: create a workspace or accept an invitation. Everything else comes with a workspace role.
    person: [],
    // The application's operators (not a workspace role): configuration, credentials, the model and services for the
    // whole environment, in Studio. In development, Ada; in production, `npx feltkit operator grant`.
    operator: ["configuration.*", "credential.*", "intelligence.*", "apikeys.*", "webhooks.*", "jobs.*", "schedules.*", "files.read", "notifications.read", "feltkit.operations.*"],
    // Workspace roles (auth.tenant.roles), highest first.
    owner: ["crew.*", "boards.*", "tenant.*", "feltkit.agent.read", "feltkit.agent.write", "configuration.read", "feltkit.workers.write", "files.*", "notifications.*", "jobs.create", "jobs.execute"],
    admin: ["crew.*", "boards.*", "tenant.members.manage", "feltkit.agent.read", "feltkit.agent.write", "configuration.read", "feltkit.workers.write", "files.*", "notifications.*", "jobs.create", "jobs.execute"],
    member: ["crew.read", "configuration.read", "feltkit.agent.read", "feltkit.agent.write", "crew.write", "crew.decide", "crew.contribute", "crew.plan", "boards.read", "boards.post", "boards.work", "boards.manage", "files.*", "notifications.*", "jobs.create", "jobs.execute"],
    viewer: ["crew.read", "configuration.read", "boards.read", "files.read", "notifications.read"],
    // The workspace agent's role: it reads, records findings and artifacts, proposes decisions, reports progress,
    // and (with a person's approval of the exact call) adds work and changes a workstream's status.
    agent: ["crew.read", "configuration.read", "crew.contribute", "crew.plan", "feltkit.agent.write", "boards.read", "boards.post", "boards.work", "files.read", "files.write"],
  },
  auth: {
    // People sign up and sign in with an e-mail address and a password, a one-time link or code by e-mail, or GitHub
    // or Google through FeltKit's sign-in broker (no OAuth app to register, no client secret to keep). An account is
    // a person; what they may do comes from their role in each workspace. In development, e-mail goes to a local
    // inbox that `feltkit dev` prints; in production the e-mail options appear once a mail transport is set
    // (MAILPORT_URL, CREW_MAIL_FROM; docs: AUTH.md), so a first deploy needs no mail service.
    accounts: { roles: ["person"], ...(MAIL ? { magicLink: true, email: { from: env.CREW_MAIL_FROM ?? "crew@example.com" } } : {}) },
    providers: { github: { broker: true }, google: { broker: true } },
    tenant: { name: "workspace", roles: ["owner", "admin", "member", "viewer", "agent"], create: "anyone", invitations: { ttlMs: 7 * 24 * 3_600_000 } },
  },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["person", "operator"] },
      { id: "lin", name: "Lin Chen", roles: ["person"] },
    ],
  },
  services: {
    files: { maxBytes: 5 * 1024 * 1024 },
    // Variables an operator changes in Studio → Services → Configuration, live, with no redeploy. Crew reads
    // `AGENT_GUIDANCE`: standing instructions for the workspace agent (e.g. "Cite two independent sources").
    configuration: true,
    // The model Studio's own agent and any FeltKit model call use, chosen in Studio → Models (provider, model, key
    // in FeltKit's custody), per environment, with no redeploy. The workspace agent's model is agent/agent.ts's.
    intelligence: true,
    notifications: { types: ["crew.decision"] },
    jobs: { handlers: { "boards.followup": "boards:runFollowup" } },
  },
  // The workspace agent (agent/): an eve agent FeltKit builds and runs. In a workspace it is a member with the
  // "agent" role, activated by an owner or admin. It can call exactly these capabilities, and only those the
  // person working with it may call themselves.
  eve: {
    crew: {
      displayName: "Crew agent",
      roles: ["agent"],
      tenantRole: "agent",
      capabilities: ["crew.*"],
    },
  },
});

const actor = s.object({ id: s.string(), type: s.string(), name: s.optional(s.string()) });

/** The workspace's mission: one record per workspace. */
export const missions = app.collection(
  "missions",
  {
    title: s.string({ minLength: 1, maxLength: 120 }),
    outcome: s.string({ minLength: 1, maxLength: 2000 }),
    stage: s.enum(["defining", "validating", "building", "launching", "operating"]),
    boardId: s.string(),
    template: s.optional(s.string()),
    createdBy: actor,
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true },
);

/** A workstream's outcome and health, beside its Boards channel (which holds its tasks and discussions). */
export const workstreams = app.collection(
  "workstreams",
  {
    channelId: s.string(),
    name: s.string({ minLength: 1, maxLength: 80 }),
    outcome: s.string({ maxLength: 1000 }),
    status: s.enum(["not-started", "on-track", "at-risk", "blocked", "done"]),
    owner: s.optional(s.string()),
    position: s.number(),
    updatedAt: s.number(),
    updatedBy: actor,
  },
  { tenant: true, unique: [["channelId"]] },
);

/**
 * Shared context: what the workspace knows, and where it came from. `source` is who or what it came from;
 * `confidence` is what it is worth: a hypothesis or an example to test, an unverified finding, or verified
 * evidence (verified by a person, recorded with who and when).
 */
export const context = app.collection(
  "context",
  {
    kind: s.enum(["note", "finding", "research", "reference", "artifact", "report"]),
    title: s.string({ minLength: 1, maxLength: 160 }),
    body: s.string({ maxLength: 20000 }),
    source: s.enum(["person", "agent", "external", "starter"]),
    confidence: s.enum(["hypothesis", "unverified", "verified"]),
    url: s.optional(s.string({ maxLength: 2000 })),
    fileId: s.optional(s.string()),
    workstreamId: s.optional(s.string()),
    threadId: s.optional(s.string()),
    createdBy: actor,
    createdAt: s.number(),
    verifiedBy: s.optional(actor),
    verifiedAt: s.optional(s.number()),
  },
  { tenant: true, search: ["title", "body"], indexes: [{ fields: ["workstreamId"] }] },
);

/**
 * The decision log. A decision is never edited away: revisiting one records a new decision that supersedes it,
 * and the earlier one keeps its question, answer, rationale and who decided.
 */
export const decisions = app.collection(
  "decisions",
  {
    question: s.string({ minLength: 1, maxLength: 300 }),
    status: s.enum(["proposed", "decided", "superseded", "declined"]),
    decision: s.optional(s.string({ maxLength: 2000 })),
    rationale: s.optional(s.string({ maxLength: 4000 })),
    alternatives: s.array(s.string({ maxLength: 400 }), { maxItems: 10 }),
    evidence: s.array(s.string(), { maxItems: 20 }),
    workstreamId: s.optional(s.string()),
    threadId: s.optional(s.string()),
    supersedes: s.optional(s.string()),
    supersededBy: s.optional(s.string()),
    proposedBy: actor,
    proposedAt: s.number(),
    decidedBy: s.optional(actor),
    decidedAt: s.optional(s.number()),
  },
  { tenant: true, indexes: [{ fields: ["status"] }] },
);

/** The workspace's history of its own records (missions, context, decisions, the agent); Boards keeps the work's. */
export const trail = app.auditTrail("crew", { subjects: ["workspace"] as const, tenant: true });
