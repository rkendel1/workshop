/**
 * The decision log. Anyone who contributes may propose a question (with a recommendation); a person decides it,
 * with the rationale, the alternatives considered and the evidence. Revisiting a decision records a new one that
 * supersedes it: the earlier decision, and who made it, stays in the log.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, context, decisions } from "./app.js";
import { actorOf, remember } from "./model.js";

async function checkEvidence(ctx: any, evidence: string[]) {
  for (const id of evidence) if (!(await ctx.db.get(context, id))) fail("NOT_FOUND", `No context item ${id} to cite as evidence.`);
}

export const list = app.query({
  access: "crew.read",
  args: { status: s.optional(s.enum(["proposed", "decided", "superseded", "declined"])) },
  handler: async (ctx, { status }) => ctx.db.find(decisions, status ? { status } : {}, { orderBy: [{ field: "proposedAt", direction: "desc" }], limit: 500 }),
});

/** A decision and the chain it belongs to (what it superseded, what superseded it). */
export const history = app.query({
  access: "crew.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const chain = [];
    let at = await ctx.db.get(decisions, id);
    if (!at) fail("NOT_FOUND", "No such decision.");
    while (at?.supersededBy) at = await ctx.db.get(decisions, at.supersededBy);
    while (at) {
      chain.push(at);
      at = at.supersedes ? await ctx.db.get(decisions, at.supersedes) : null;
    }
    const cited = new Set(chain.flatMap((d) => d.evidence));
    const evidence = [];
    for (const ref of cited) {
      const c = await ctx.db.get(context, ref);
      if (c) evidence.push({ id: c.id, title: c.title, source: c.source, confidence: c.confidence });
    }
    return { chain, evidence };
  },
});

export const propose = app.mutation({
  access: "crew.contribute",
  args: {
    question: s.string({ minLength: 1, maxLength: 300 }),
    recommendation: s.optional(s.string({ maxLength: 2000 })),
    rationale: s.optional(s.string({ maxLength: 4000 })),
    alternatives: s.optional(s.array(s.string({ maxLength: 400 }), { maxItems: 10 })),
    evidence: s.optional(s.array(s.string(), { maxItems: 20 })),
    workstreamId: s.optional(s.string()),
  },
  returns: s.object({ id: s.string() }),
  capability: { name: "crew.decisions.propose", description: "Propose a decision for the workspace: the question, your recommendation, the rationale, alternatives considered, and context items as evidence. A person decides it." },
  handler: async (ctx, { question, recommendation, rationale, alternatives, evidence, workstreamId }) => {
    await checkEvidence(ctx, evidence ?? []);
    const by = actorOf(ctx);
    const id = await ctx.db.insert(decisions, { question: question.trim(), status: "proposed", ...(recommendation ? { decision: recommendation.trim() } : {}), ...(rationale ? { rationale: rationale.trim() } : {}), alternatives: alternatives ?? [], evidence: evidence ?? [], ...(workstreamId ? { workstreamId } : {}), proposedBy: by, proposedAt: Date.now() });
    await remember(ctx, "decision.proposed", { id, question: question.trim() });
    return { id };
  },
});

/** A person decides a proposed question: what was decided, and why. Or declines to decide it. */
export const decide = app.mutation({
  access: "crew.decide",
  args: { id: s.string(), outcome: s.enum(["decided", "declined"]), decision: s.optional(s.string({ minLength: 1, maxLength: 2000 })), rationale: s.optional(s.string({ maxLength: 4000 })), evidence: s.optional(s.array(s.string(), { maxItems: 20 })) },
  handler: async (ctx, { id, outcome, decision, rationale, evidence }) => {
    const d = await ctx.db.get(decisions, id);
    if (!d) fail("NOT_FOUND", "No such decision.");
    if (d.status !== "proposed") fail("CONFLICT", `This question was already ${d.status}.`);
    const by = actorOf(ctx);
    if (by.type !== "person") fail("FORBIDDEN", "A person decides.");
    if (outcome === "decided" && !(decision ?? d.decision)) fail("INVALID_ARGUMENT", "Say what was decided.");
    if (evidence) await checkEvidence(ctx, evidence);
    await ctx.db.patch(decisions, id, { status: outcome, ...(decision ? { decision: decision.trim() } : {}), ...(rationale ? { rationale: rationale.trim() } : {}), ...(evidence ? { evidence } : {}), decidedBy: by, decidedAt: Date.now() });
    await remember(ctx, outcome === "decided" ? "decision.made" : "decision.declined", { id, question: d.question });
  },
});

/** Revisit a decision: a new decision that supersedes it. The earlier one is kept, marked superseded. */
export const revisit = app.mutation({
  access: "crew.decide",
  args: { id: s.string(), decision: s.string({ minLength: 1, maxLength: 2000 }), rationale: s.string({ minLength: 1, maxLength: 4000 }), evidence: s.optional(s.array(s.string(), { maxItems: 20 })) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { id, decision, rationale, evidence }) => {
    const d = await ctx.db.get(decisions, id);
    if (!d) fail("NOT_FOUND", "No such decision.");
    if (d.status !== "decided") fail("FAILED_PRECONDITION", "Only a decision that was made can be revisited.");
    const by = actorOf(ctx);
    if (by.type !== "person") fail("FORBIDDEN", "A person decides.");
    if (evidence) await checkEvidence(ctx, evidence);
    const at = Date.now();
    const next = await ctx.db.insert(decisions, { question: d.question, status: "decided", decision: decision.trim(), rationale: rationale.trim(), alternatives: d.alternatives, evidence: evidence ?? d.evidence, ...(d.workstreamId ? { workstreamId: d.workstreamId } : {}), supersedes: id, proposedBy: by, proposedAt: at, decidedBy: by, decidedAt: at });
    await ctx.db.patch(decisions, id, { status: "superseded", supersededBy: next });
    await remember(ctx, "decision.revisited", { id: next, supersedes: id, question: d.question });
    return { id: next };
  },
});
