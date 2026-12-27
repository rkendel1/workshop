/**
 * The workspace: its mission, its workstreams, and Mission Control (what it is trying to do, where it is, what
 * needs attention, what to do next). Every answer here is read from the workspace's own records at the time of
 * the call; nothing is estimated.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, context, decisions, missions, workstreams } from "./app.js";
import { boards } from "./boards.js";
import { actorOf, LAUNCH_A_BUSINESS, remember, requireMission } from "./model.js";

const Stage = s.enum(["defining", "validating", "building", "launching", "operating"]);
const Status = s.enum(["not-started", "on-track", "at-risk", "blocked", "done"]);

/**
 * Set up a new workspace: its mission, a board for its work, and either the "Launch a Business" starter
 * (five workstreams, starter tasks, notes marked as hypotheses, one open decision) or one empty workstream.
 */
export const setup = app.mutation({
  access: "crew.manage",
  args: {
    title: s.string({ minLength: 1, maxLength: 120 }),
    outcome: s.string({ minLength: 1, maxLength: 2000 }),
    template: s.enum(["launch-a-business", "blank"]),
  },
  returns: s.object({ missionId: s.string(), boardId: s.string() }),
  handler: async (ctx, { title, outcome, template }) => {
    if ((await ctx.db.find(missions, {}, { limit: 1 })).length) fail("CONFLICT", "This workspace is already set up.");
    const by = actorOf(ctx);
    const at = Date.now();
    const { id: boardId } = (await boards.run(ctx, "createBoard", { name: title.trim(), description: outcome.trim(), visibility: "open" })) as { id: string };
    const missionId = await ctx.db.insert(missions, { title: title.trim(), outcome: outcome.trim(), stage: "defining", boardId, ...(template === "blank" ? {} : { template }), createdBy: by, createdAt: at, updatedAt: at });
    const plan = template === "launch-a-business" ? LAUNCH_A_BUSINESS.workstreams : [{ name: "General", outcome: "Everything that does not belong to a workstream yet.", tasks: [] as string[] }];
    const byName = new Map<string, string>();
    for (const [position, stream] of plan.entries()) {
      const { id: channelId } = (await boards.run(ctx, "createChannel", { boardId, name: stream.name, purpose: stream.outcome })) as { id: string };
      const workstreamId = await ctx.db.insert(workstreams, { channelId, name: stream.name, outcome: stream.outcome, status: "not-started", position, updatedAt: at, updatedBy: by });
      byName.set(stream.name, workstreamId);
      for (const task of stream.tasks) await boards.run(ctx, "createThread", { channelId, kind: "task", title: task, labels: [], metadata: { starter: true } });
    }
    if (template === "launch-a-business") {
      for (const note of LAUNCH_A_BUSINESS.context) {
        await ctx.db.insert(context, { kind: note.kind, title: note.title, body: note.body, source: "starter", confidence: "hypothesis", workstreamId: byName.get(note.workstream), createdBy: by, createdAt: at });
      }
      await ctx.db.insert(decisions, { question: LAUNCH_A_BUSINESS.decision.question, status: "proposed", alternatives: LAUNCH_A_BUSINESS.decision.alternatives, evidence: [], workstreamId: byName.get("Customer Discovery"), proposedBy: by, proposedAt: at });
    }
    await remember(ctx, "workspace.created", { title: title.trim(), template });
    return { missionId, boardId };
  },
});

/** Change the mission. `version` is the one you read: a mission someone else changed since is refused, not overwritten. */
export const updateMission = app.mutation({
  access: "crew.manage",
  args: { version: s.number(), title: s.optional(s.string({ minLength: 1, maxLength: 120 })), outcome: s.optional(s.string({ minLength: 1, maxLength: 2000 })), stage: s.optional(Stage) },
  handler: async (ctx, { version, title, outcome, stage }) => {
    const mission = await requireMission(ctx);
    if (mission.__version !== version) fail("CONFLICT", "Someone changed the mission since you opened it. Review their change, then edit again.");
    await ctx.db.patch(missions, mission.id, { ...(title ? { title: title.trim() } : {}), ...(outcome ? { outcome: outcome.trim() } : {}), ...(stage ? { stage } : {}), updatedAt: Date.now() });
    await remember(ctx, "mission.updated", { ...(title ? { title } : {}), ...(stage ? { stage } : {}), ...(outcome ? { outcome: true } : {}) });
  },
});

export const mission = app.query({
  access: "crew.read",
  handler: async (ctx) => {
    const [m] = await ctx.db.find(missions, {}, { limit: 1 });
    return m ?? null;
  },
});

/** The workstreams with their health and, from Boards, their work by status. */
export const listWorkstreams = app.query({
  access: "crew.read",
  handler: async (ctx) => {
    const rows = await ctx.db.find(workstreams, {}, { orderBy: [{ field: "position", direction: "asc" }] });
    const out = [];
    for (const w of rows) {
      const threads = (await boards.run(ctx, "listThreads", { channelId: w.channelId, kind: "task", limit: 500 })) as Array<{ status: string }>;
      const counts: Record<string, number> = {};
      for (const t of threads) counts[t.status] = (counts[t.status] ?? 0) + 1;
      const evidence = (await ctx.db.find(context, { workstreamId: w.id, confidence: "verified" })).length;
      out.push({ ...w, tasks: threads.length, counts, evidence });
    }
    return out;
  },
});

/** Change a workstream's health. Refused when someone changed it since `version`. */
export const updateWorkstream = app.mutation({
  access: "crew.plan",
  args: { workstreamId: s.string(), status: Status, note: s.string({ minLength: 1, maxLength: 1000 }), version: s.optional(s.number()) },
  returns: s.object({ id: s.string(), status: s.string() }),
  approval: "required",
  capability: { name: "crew.workstreams.update", description: "Change a workstream's status (not-started, on-track, at-risk, blocked, done), with the reason. A person approves it." },
  handler: async (ctx, { workstreamId, status, note, version }) => {
    const w = await ctx.db.get(workstreams, workstreamId);
    if (!w) fail("NOT_FOUND", "No such workstream.");
    if (version !== undefined && w.__version !== version) fail("CONFLICT", "Someone changed this workstream since you opened it.");
    const by = actorOf(ctx);
    await ctx.db.patch(workstreams, workstreamId, { status, updatedAt: Date.now(), updatedBy: by });
    await remember(ctx, "workstream.status", { workstreamId, name: w.name, from: w.status, to: status, note });
    return { id: workstreamId, status };
  },
});

/**
 * Mission Control: the mission and stage, the workstreams' health, what needs attention (blocked work, pending
 * decisions, unverified findings), progress as evidence (verified context, decisions made, tasks done with a
 * result), and the next thing to do, chosen by fixed rules from those records.
 */
export const overview = app.query({
  access: "crew.read",
  capability: { name: "crew.workspace.overview", description: "The workspace: mission, stage, workstreams with status and task counts, pending decisions, recent findings, what needs attention, and the operator's standing guidance for the agent (guidance)." },
  returns: s.unknown(),
  handler: async (ctx) => {
    const [m] = await ctx.db.find(missions, {}, { limit: 1 });
    if (!m) return { setup: false };
    const streams = await ctx.db.find(workstreams, {}, { orderBy: [{ field: "position", direction: "asc" }] });
    const work: Array<{ workstream: string; workstreamId: string; id: string; title: string; status: string; claimedBy?: string }> = [];
    for (const w of streams) {
      const threads = (await boards.run(ctx, "listThreads", { channelId: w.channelId, kind: "task", limit: 500 })) as Array<{ id: string; title: string; status: string; claim?: { holder?: string } | null }>;
      for (const t of threads) work.push({ workstream: w.name, workstreamId: w.id, id: t.id, title: t.title, status: t.status, ...(t.claim?.holder ? { claimedBy: t.claim.holder } : {}) });
    }
    const allContext = await ctx.db.find(context, {}, { orderBy: [{ field: "createdAt", direction: "desc" }] });
    const allDecisions = await ctx.db.find(decisions, {}, { orderBy: [{ field: "proposedAt", direction: "desc" }] });
    const pendingDecisions = allDecisions.filter((d) => d.status === "proposed");
    const blocked = work.filter((t) => t.status === "blocked");
    const done = work.filter((t) => t.status === "completed");
    const inProgress = work.filter((t) => t.status === "in_progress" || t.status === "claimed");
    const verified = allContext.filter((c) => c.confidence === "verified");
    const unverified = allContext.filter((c) => c.confidence === "unverified");
    const members = await ctx.tenancy.members();
    const people = members.filter((x: { type: string }) => x.type === "user");
    const agentActive = members.some((x: { type: string; principalId: string }) => x.type === "agent" && x.principalId.startsWith("worker:eve-crew"));
    const decided = allDecisions.filter((d) => d.status === "decided");
    const guidance = (await ctx.services.configuration.get("AGENT_GUIDANCE").catch(() => null)) ?? null;
    const next = nextAction({ people: people.length, agentActive, blocked: blocked.length, pendingDecisions: pendingDecisions.length, unverified: unverified.length, verified: verified.length, inProgress: inProgress.length, ready: work.filter((t) => t.status === "ready" || t.status === "open").length });
    return {
      setup: true,
      mission: { id: m.id, title: m.title, outcome: m.outcome, stage: m.stage, boardId: m.boardId, version: m.__version, template: m.template ?? null },
      workstreams: streams.map((w) => {
        const mine = work.filter((t) => t.workstreamId === w.id);
        return { id: w.id, channelId: w.channelId, name: w.name, outcome: w.outcome, status: w.status, version: w.__version, tasks: mine.length, done: mine.filter((t) => t.status === "completed").length, active: mine.filter((t) => t.status === "in_progress" || t.status === "claimed").length, blocked: mine.filter((t) => t.status === "blocked").length, evidence: verified.filter((c) => c.workstreamId === w.id).length };
      }),
      evidence: { verified: verified.length, unverified: unverified.length, hypotheses: allContext.filter((c) => c.confidence === "hypothesis").length, decisions: decided.length, tasksDone: done.length, tasks: work.length },
      attention: {
        blocked: blocked.slice(0, 10),
        decisions: pendingDecisions.slice(0, 10).map((d) => ({ id: d.id, question: d.question, proposedBy: d.proposedBy })),
        unverified: unverified.slice(0, 10).map((c) => ({ id: c.id, title: c.title, source: c.source })),
      },
      inProgress: inProgress.slice(0, 10),
      recentFindings: allContext.filter((c) => c.kind !== "note" || c.source !== "starter").slice(0, 8).map((c) => ({ id: c.id, kind: c.kind, title: c.title, source: c.source, confidence: c.confidence, createdAt: c.createdAt })),
      people: people.length,
      agentActive,
      guidance,
      next,
    };
  },
});

/** The next useful step, by fixed rules in priority order. */
export function nextAction(state: { people: number; agentActive: boolean; blocked: number; pendingDecisions: number; unverified: number; verified: number; inProgress: number; ready: number }): { action: string; title: string; detail: string } {
  if (!state.agentActive) return { action: "activate-agent", title: "Activate the workspace agent", detail: "It can research, record findings and propose next steps. It acts only through this workspace's capabilities, and asks before it changes your plan." };
  if (state.people < 2) return { action: "invite", title: "Invite a collaborator", detail: "Work here is shared: everyone sees the same mission, work and history as it changes." };
  if (state.blocked) return { action: "unblock", title: `Unblock ${state.blocked} task${state.blocked === 1 ? "" : "s"}`, detail: "Blocked work holds up the tasks that depend on it." };
  if (state.pendingDecisions) return { action: "decide", title: `Decide ${state.pendingDecisions} open question${state.pendingDecisions === 1 ? "" : "s"}`, detail: "Decisions record what you chose, why, and the evidence behind it." };
  if (state.unverified) return { action: "verify", title: `Review ${state.unverified} unverified finding${state.unverified === 1 ? "" : "s"}`, detail: "Check the source and mark what holds up as verified evidence." };
  if (state.verified === 0) return { action: "research", title: "Ask the agent to research your first assumption", detail: "Start with who the customer is and what problem they pay to solve." };
  if (state.inProgress === 0 && state.ready) return { action: "start", title: "Pick up a ready task", detail: "Claim it so others (and the agent) know it is yours." };
  return { action: "review", title: "Review progress with the agent", detail: "Ask it what changed and what it recommends next." };
}
