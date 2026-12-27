/**
 * Workflows: a sequence of steps a person composes (agent, knowledge, approval, condition), compiled to a FeltKit graph
 * and run durably by Graphs, as the person who starts it.
 *
 * Triggers that actually work, and nothing else:
 *   - manual: someone with `graphs.run` starts it (with an input text);
 *   - schedule: every N minutes (≥ 5). Implemented with AppPort Services delayed jobs (`runAt`): each run's job starts
 *     the graph and arms the next one, as the workflow's owner. AppPort Services' own schedules are not reachable from
 *     function code (docs/GAPS-AND-FRICTION.md G9).
 * Agent handoffs inside a step work as in chat. Approvals are FeltKit Graphs approvals (`core/approval@1`).
 */
import { fail, s } from "@feltdb/feltkit";
import { agents, app, collections, workflows } from "./app.js";
import { graphs } from "./graphs.js";
import { audit, me } from "./model.js";

const Step = s.union([
  s.object({ type: s.literal("agent"), agentId: s.string(), prompt: s.optional(s.string({ maxLength: 8000 })) }),
  s.object({ type: s.literal("knowledge"), collectionId: s.string() }),
  s.object({ type: s.literal("approval"), summary: s.string({ minLength: 1, maxLength: 500 }) }),
  s.object({ type: s.literal("condition"), contains: s.string({ minLength: 1, maxLength: 200 }) }),
]);
type StepT = { type: "agent"; agentId: string; prompt?: string } | { type: "knowledge"; collectionId: string } | { type: "approval"; summary: string } | { type: "condition"; contains: string };

/** A step list as a graph spec. Pure: the same steps always give the same spec (and so the same version digest). */
export function compile(name: string, steps: StepT[]) {
  const nodes: Record<string, unknown> = {};
  const edges: Array<{ from: string; to: string }> = [];
  const outputs: Record<string, string> = {};
  let from: string | null = null; // the output port carrying the text so far
  const inputs: Record<string, string[]> = {};
  const feed = (to: string) => {
    if (from) edges.push({ from, to });
    else inputs.input = [...(inputs.input ?? []), to];
  };
  steps.forEach((step, i) => {
    const id = `s${i + 1}`;
    if (step.type === "agent") {
      nodes[id] = { unit: "workshop/agent@1", constants: { agentId: step.agentId, ...(step.prompt ? { prompt: step.prompt } : {}) } };
      feed(`${id}.text`);
      from = `${id}.text`;
    } else if (step.type === "knowledge") {
      nodes[id] = { unit: "workshop/retrieve@1", constants: { collectionId: step.collectionId } };
      feed(`${id}.text`);
      from = `${id}.text`;
    } else if (step.type === "approval") {
      nodes[id] = { unit: "core/approval@1", constants: { summary: step.summary, allowOwner: true } };
      feed(`${id}.request`);
      outputs[`rejected_${id}`] = `${id}.rejected`;
      from = `${id}.approved`;
    } else {
      nodes[`${id}c`] = { unit: "workshop/contains@1", constants: { phrase: step.contains } };
      nodes[id] = { unit: "core/branch@1" };
      feed(`${id}c.text`);
      feed(`${id}.value`);
      edges.push({ from: `${id}c.when`, to: `${id}.when` });
      outputs[`stopped_${id}`] = `${id}.else`;
      from = `${id}.then`;
    }
  });
  if (!from) throw new Error("A workflow needs at least one step that produces text.");
  outputs.result = from;
  return { format: "feltkit.graph/1", name, nodes, edges, inputs, outputs };
}

async function checkSteps(ctx: any, steps: StepT[]) {
  if (!steps.length) fail("INVALID_ARGUMENT", "Add at least one step.");
  if (steps.length > 20) fail("INVALID_ARGUMENT", "A workflow has at most 20 steps.");
  if (!steps.some((x) => x.type === "agent" || x.type === "knowledge")) fail("INVALID_ARGUMENT", "A workflow needs an agent or knowledge step.");
  for (const step of steps) {
    if (step.type === "agent" && !(await ctx.db.get(agents, step.agentId))) fail("NOT_FOUND", "A step names an agent that does not exist.");
    if (step.type === "knowledge" && !(await ctx.db.get(collections, step.collectionId))) fail("NOT_FOUND", "A step names a knowledge collection that does not exist.");
  }
}

/** Publish and deploy a new version of the graph for these steps. */
async function deploySteps(ctx: any, graphId: string, name: string, steps: StepT[]) {
  const v = (await graphs.run(ctx, "createVersion", { graphId, spec: compile(name, steps) })) as { version: number; issues: Array<{ severity: string; message: string }> };
  const errors = v.issues.filter((i) => i.severity === "error");
  if (errors.length) fail("INVALID_ARGUMENT", `The workflow is not valid: ${errors.map((e) => e.message).join("; ")}`);
  const current = (await graphs.run(ctx, "getVersion", { graphId, version: v.version } as never).catch(() => null)) as { status?: string } | null;
  if (current?.status !== "published") await graphs.run(ctx, "publishVersion", { graphId, version: v.version });
  await graphs.run(ctx, "deploy", { graphId, version: v.version });
  return v.version;
}

export const list = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => (await ctx.db.find(workflows, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 200 })).map((w: any) => ({ id: w.id, name: w.name, description: w.description, graphId: w.graphId, steps: w.steps, trigger: w.trigger, everyMinutes: w.everyMinutes ?? null, nextRunAt: w.nextRunAt ?? null, enabled: w.enabled, owner: w.owner, createdAt: w.createdAt, updatedAt: w.updatedAt })),
});

export const byGraph = app.query({
  access: "workshop.read",
  visibility: "internal",
  args: { graphId: s.string() },
  handler: async (ctx, { graphId }) => (await ctx.db.find(workflows, { graphId }, { limit: 1 }))[0] ?? null,
});

export const create = app.mutation({
  access: "workshop.build",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), description: s.optional(s.string({ maxLength: 1000 })), steps: s.array(Step, { minItems: 1, maxItems: 20 }) },
  handler: async (ctx, { name, description, steps }) => {
    await checkSteps(ctx, steps as StepT[]);
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "workflow"}-${ctx.now().toString(36)}`;
    const graph = (await graphs.run(ctx, "createGraph", { name: slug, title: name.trim(), ...(description ? { description } : {}) })) as { id: string };
    await deploySteps(ctx, graph.id, slug, steps as StepT[]);
    const now = ctx.now();
    const id = await ctx.db.insert(workflows, { name: name.trim(), description: description?.trim() ?? "", graphId: graph.id, steps, trigger: "manual", enabled: true, owner: me(ctx), createdAt: now, updatedAt: now });
    await audit(ctx, "workflow", id, "workflow.created", { name, steps: steps.length });
    return { id, graphId: graph.id };
  },
});

export const update = app.mutation({
  access: "workshop.build",
  args: { id: s.string(), name: s.optional(s.string({ minLength: 1, maxLength: 80 })), description: s.optional(s.string({ maxLength: 1000 })), steps: s.optional(s.array(Step, { minItems: 1, maxItems: 20 })) },
  handler: async (ctx, { id, name, description, steps }) => {
    const w = await ctx.db.get(workflows, id);
    if (!w) fail("NOT_FOUND", "No such workflow.");
    if (steps) {
      await checkSteps(ctx, steps as StepT[]);
      const graph = (await graphs.run(ctx, "getGraph", { graphId: w.graphId } as never)) as { name: string };
      await deploySteps(ctx, w.graphId, graph.name, steps as StepT[]);
    }
    await ctx.db.patch(workflows, id, { ...(name ? { name: name.trim() } : {}), ...(description !== undefined ? { description } : {}), ...(steps ? { steps } : {}), updatedAt: ctx.now() });
    await audit(ctx, "workflow", id, "workflow.updated", { steps: steps?.length });
  },
});

/** Start a run now, as the caller, with an input text. */
export const run = app.mutation({
  access: "workshop.chat",
  args: { id: s.string(), input: s.string({ minLength: 1, maxLength: 20000 }), idempotencyKey: s.optional(s.string({ maxLength: 200 })) },
  handler: async (ctx, { id, input, idempotencyKey }) => {
    const w = await ctx.db.get(workflows, id);
    if (!w) fail("NOT_FOUND", "No such workflow.");
    if (!w.enabled) fail("FAILED_PRECONDITION", "This workflow is disabled.");
    const r = (await graphs.run(ctx, "startRun", { graphId: w.graphId, input: { input }, ...(idempotencyKey ? { idempotencyKey } : {}) })) as { id: string; status: string };
    return { runId: r.id, status: r.status };
  },
});

/** Run every N minutes as the caller, or back to manual. */
export const setSchedule = app.mutation({
  access: "workshop.build",
  args: { id: s.string(), everyMinutes: s.nullable(s.number({ minimum: 5, maximum: 10080 })), input: s.optional(s.string({ maxLength: 20000 })) },
  handler: async (ctx, { id, everyMinutes, input }) => {
    const w = await ctx.db.get(workflows, id);
    if (!w) fail("NOT_FOUND", "No such workflow.");
    if (w.owner !== me(ctx)) fail("FORBIDDEN", "A schedule runs as the workflow's owner; only they can set it.");
    if (everyMinutes === null) {
      await ctx.db.patch(workflows, id, { trigger: "manual", everyMinutes: undefined, nextRunAt: undefined, updatedAt: ctx.now() });
      await audit(ctx, "workflow", id, "workflow.unscheduled", {});
      return { nextRunAt: null };
    }
    const nextRunAt = ctx.now() + everyMinutes * 60_000;
    await ctx.db.patch(workflows, id, { trigger: "schedule", everyMinutes, nextRunAt, updatedAt: ctx.now() });
    ctx.afterCommit.jobs.enqueue("workshop.schedule", { workflowId: id, due: nextRunAt, input: input ?? "Scheduled run" }, { runAt: new Date(nextRunAt).toISOString() });
    await audit(ctx, "workflow", id, "workflow.scheduled", { everyMinutes });
    return { nextRunAt };
  },
});

/**
 * The scheduled job: start the run that is due and arm the next. A job for a schedule that changed since (another
 * `due`) does nothing, so rescheduling never doubles runs.
 */
export const scheduledJob = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { workflowId: s.string(), due: s.number(), input: s.string() },
  handler: async (ctx, { workflowId, due, input }) => {
    const w = await ctx.db.get(workflows, workflowId);
    if (!w || w.trigger !== "schedule" || w.nextRunAt !== due || !w.enabled || !w.everyMinutes) return { started: false };
    const r = (await graphs.run(ctx, "startRun", { graphId: w.graphId, input: { input }, idempotencyKey: `schedule-${due}` })) as { id: string };
    const next = due + w.everyMinutes * 60_000;
    await ctx.db.patch(workflows, workflowId, { nextRunAt: next });
    ctx.afterCommit.jobs.enqueue("workshop.schedule", { workflowId, due: next, input }, { runAt: new Date(next).toISOString() });
    return { started: true, runId: r.id };
  },
});

export const setEnabled = app.mutation({
  access: "workshop.build",
  args: { id: s.string(), enabled: s.boolean() },
  handler: async (ctx, { id, enabled }) => {
    const w = await ctx.db.get(workflows, id);
    if (!w) fail("NOT_FOUND", "No such workflow.");
    await ctx.db.patch(workflows, id, { enabled, updatedAt: ctx.now() });
    if (enabled) {
      const g = (await graphs.run(ctx, "getGraph", { graphId: w.graphId } as never)) as { versions: Array<{ version: number; status: string }> };
      const published = g.versions.filter((v) => v.status === "published").map((v) => v.version);
      if (!published.length) fail("FAILED_PRECONDITION", "This workflow has no published version.");
      await graphs.run(ctx, "deploy", { graphId: w.graphId, version: Math.max(...published) });
    } else await graphs.run(ctx, "disable", { graphId: w.graphId } as never);
    await audit(ctx, "workflow", id, enabled ? "workflow.enabled" : "workflow.disabled", {});
  },
});
