/**
 * Runs: one record per execution (a chat turn, an agent run, a workflow step, an evaluation case, learning, ingestion),
 * with what ran on what model, every step, the retrieved knowledge and context, tool calls, usage, latency and errors.
 * Each run also cites FeltKit's own durable generation records (`generations`), which hold what the provider reported.
 *
 * A run is its owner's: another member of the workspace does not see it. Usage and cost are what the provider reported;
 * when a provider reports no cost, none is shown (never estimated here).
 */
import { fail, s } from "@feltdb/feltkit";
import { app, runs } from "./app.js";
import { me } from "./model.js";

const Kind = s.enum(["chat", "agent", "workflow", "evaluation", "extraction", "ingestion", "connection"]);
const Step = s.object({ type: s.string(), at: s.number(), durationMs: s.optional(s.number()), summary: s.string({ maxLength: 500 }), detail: s.optional(s.unknown()) });

export const start = app.mutation({
  access: "workshop.read",
  visibility: "internal",
  args: {
    kind: Kind,
    title: s.string({ maxLength: 200 }),
    conversationId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    parentRunId: s.optional(s.string()),
    workflowId: s.optional(s.string()),
    providerId: s.optional(s.string()),
    provider: s.optional(s.string()),
    model: s.optional(s.string()),
    input: s.optional(s.string({ maxLength: 20000 })),
  },
  handler: async (ctx, args) => {
    const runId = await ctx.db.insert(runs, { ...args, owner: me(ctx), status: "running", generations: [], steps: [], usage: {}, startedAt: ctx.now() });
    return { runId };
  },
});

export const finish = app.mutation({
  access: "workshop.read",
  visibility: "internal",
  args: {
    runId: s.string(),
    status: s.enum(["completed", "failed", "cancelled", "waiting"]),
    output: s.optional(s.string({ maxLength: 50000 })),
    usage: s.optional(s.object({ inputTokens: s.optional(s.number()), outputTokens: s.optional(s.number()), cost: s.optional(s.number()) })),
    latencyMs: s.optional(s.number()),
    error: s.optional(s.object({ code: s.string(), message: s.string() })),
    generations: s.optional(s.array(s.object({ generationId: s.string(), memoryId: s.string(), taskId: s.optional(s.string()) }), { maxItems: 50 })),
    steps: s.array(Step, { maxItems: 200 }),
    provider: s.optional(s.string()),
    model: s.optional(s.string()),
  },
  handler: async (ctx, { runId, status, output, usage, latencyMs, error, generations, steps, provider, model }) => {
    const run = await ctx.db.get(runs, runId);
    if (!run || run.owner !== me(ctx)) fail("NOT_FOUND", "No such run.");
    await ctx.db.patch(runs, runId, {
      status,
      ...(output !== undefined ? { output } : {}),
      ...(usage ? { usage } : {}),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
      ...(error ? { error: { code: error.code, message: error.message.slice(0, 2000) } } : {}),
      ...(generations ? { generations: [...run.generations, ...generations].slice(0, 50) } : {}),
      steps: [...run.steps, ...steps].slice(0, 200),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      finishedAt: ctx.now(),
    });
  },
});

export const list = app.query({
  access: "workshop.read",
  args: { kind: s.optional(Kind), conversationId: s.optional(s.string()), limit: s.optional(s.number({ minimum: 1, maximum: 200 })) },
  handler: async (ctx, { kind, conversationId, limit }) => {
    const rows = await ctx.db.find(runs, { owner: me(ctx), ...(conversationId ? { conversationId } : {}) }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 500 });
    return rows
      .filter((r: any) => !kind || r.kind === kind)
      .slice(0, limit ?? 100)
      .map((r: any) => ({ id: r.id, kind: r.kind, status: r.status, title: r.title, provider: r.provider ?? null, model: r.model ?? null, usage: r.usage, latencyMs: r.latencyMs ?? null, error: r.error ?? null, startedAt: r.startedAt, finishedAt: r.finishedAt ?? null, conversationId: r.conversationId ?? null, agentId: r.agentId ?? null, parentRunId: r.parentRunId ?? null, steps: r.steps.length }));
  },
});

export const get = app.query({
  access: "workshop.read",
  args: { id: s.string() },
  returns: s.unknown(),
  capability: { name: "workshop.runs.read", description: "One execution of the caller's: model, steps, retrieved knowledge and context, tool calls, usage, latency and errors." },
  handler: async (ctx, { id }) => {
    const run = await ctx.db.get(runs, id);
    if (!run || run.owner !== me(ctx)) fail("NOT_FOUND", "No such run.");
    const children = await ctx.db.find(runs, { owner: me(ctx), parentRunId: id }, { limit: 50 });
    return { ...run, children: children.map((c: any) => ({ id: c.id, kind: c.kind, title: c.title, status: c.status })) };
  },
});

/** Usage and latency by model over the caller's runs: what was reported, and how many runs reported nothing. */
export const usage = app.query({
  access: "workshop.read",
  args: { sinceMs: s.optional(s.number()) },
  handler: async (ctx, { sinceMs }) => {
    const since = sinceMs ?? 0;
    const rows = (await ctx.db.find(runs, { owner: me(ctx) }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 2000 })).filter((r: any) => r.startedAt >= since);
    const by = new Map<string, { model: string; provider: string; runs: number; failed: number; inputTokens: number; outputTokens: number; cost: number; costReported: number; latency: number[]; unreported: number }>();
    for (const r of rows as any[]) {
      if (!r.model) continue;
      const key = `${r.provider}/${r.model}`;
      const e = by.get(key) ?? { model: r.model, provider: r.provider ?? "", runs: 0, failed: 0, inputTokens: 0, outputTokens: 0, cost: 0, costReported: 0, latency: [] as number[], unreported: 0 };
      e.runs += 1;
      if (r.status === "failed") e.failed += 1;
      if (r.usage?.inputTokens == null && r.usage?.outputTokens == null) e.unreported += 1;
      e.inputTokens += r.usage?.inputTokens ?? 0;
      e.outputTokens += r.usage?.outputTokens ?? 0;
      if (typeof r.usage?.cost === "number") {
        e.cost += r.usage.cost;
        e.costReported += 1;
      }
      if (typeof r.latencyMs === "number") e.latency.push(r.latencyMs);
      by.set(key, e);
    }
    const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : null);
    return [...by.values()].map(({ latency, ...e }) => ({ ...e, p50: pct(latency, 0.5), p95: pct(latency, 0.95) }));
  },
});
