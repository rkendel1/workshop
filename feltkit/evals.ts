/**
 * Evaluations: suites of cases run against what Workshop actually does, with deterministic checks.
 *
 *   agent      each case runs the agent's real turn (its model, tools, knowledge, context) and checks the answer:
 *              contains / does not contain, used a tool, cited a source.
 *   retrieval  each case retrieves from a collection and checks the expected documents are among the results
 *              (hit rate, mean reciprocal rank).
 *   context    each case recalls context as the caller and checks what is (and must not be) offered: relevance and leaks.
 *   workflow   reliability from the workflow's real run history (completed vs failed), not a synthetic run.
 * The checks are string and set comparisons; no model grades another model here.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, evalRuns, evalSuites, workflows } from "./app.js";
import { actorOf, errorOf, me } from "./model.js";
import { runTurn } from "./turn.js";
import { graphs } from "./graphs.js";
import { api } from "./_generated/api.js";

const Case = s.object({
  input: s.string({ minLength: 1, maxLength: 4000 }),
  expectContains: s.optional(s.array(s.string({ maxLength: 200 }), { maxItems: 10 })),
  expectNotContains: s.optional(s.array(s.string({ maxLength: 200 }), { maxItems: 10 })),
  expectSources: s.optional(s.array(s.string({ maxLength: 200 }), { maxItems: 10 })),
  expectTool: s.optional(s.string({ maxLength: 200 })),
});

export const list = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => {
    const suites = await ctx.db.find(evalSuites, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 200 });
    const out = [];
    for (const suite of suites as any[]) {
      const [last] = await ctx.db.find(evalRuns, { suiteId: suite.id }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 1 });
      out.push({ id: suite.id, name: suite.name, target: suite.target, targetId: suite.targetId ?? null, cases: suite.cases, last: last ? { id: last.id, passed: last.passed, total: last.total, status: last.status, startedAt: last.startedAt } : null });
    }
    return out;
  },
});

export const runsOf = app.query({
  access: "workshop.read",
  args: { suiteId: s.string() },
  handler: async (ctx, { suiteId }) => ctx.db.find(evalRuns, { suiteId }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 50 }),
});

export const create = app.mutation({
  access: "workshop.build",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), target: s.enum(["agent", "retrieval", "context", "workflow"]), targetId: s.optional(s.string()), cases: s.array(Case, { maxItems: 100 }) },
  handler: async (ctx, { name, target, targetId, cases }) => {
    if ((target === "agent" || target === "retrieval" || target === "workflow") && !targetId) fail("INVALID_ARGUMENT", `A ${target} evaluation needs its ${target === "retrieval" ? "collection" : target}.`);
    if (target !== "workflow" && !cases.length) fail("INVALID_ARGUMENT", "Add at least one case.");
    const id = await ctx.db.insert(evalSuites, { name: name.trim(), target, ...(targetId ? { targetId } : {}), cases: cases.map((c) => ({ input: c.input, expectContains: c.expectContains ?? [], expectNotContains: c.expectNotContains ?? [], expectSources: c.expectSources ?? [], ...(c.expectTool ? { expectTool: c.expectTool } : {}) })), createdBy: actorOf(ctx), createdAt: ctx.now() });
    return { id };
  },
});

export const remove = app.mutation({
  access: "workshop.build",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    if (!(await ctx.db.get(evalSuites, id))) fail("NOT_FOUND", "No such evaluation.");
    for (const r of await ctx.db.find(evalRuns, { suiteId: id }, { limit: 1000 })) await ctx.db.delete(evalRuns, r.id);
    await ctx.db.delete(evalSuites, id);
  },
});

export const suite = app.query({
  access: "workshop.read",
  visibility: "internal",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const x = await ctx.db.get(evalSuites, id);
    if (!x) fail("NOT_FOUND", "No such evaluation.");
    return x;
  },
});

export const record = app.mutation({
  access: "workshop.read",
  visibility: "internal",
  args: { suiteId: s.string(), results: s.array(s.unknown(), { maxItems: 100 }), startedAt: s.number(), failed: s.optional(s.string()) },
  handler: async (ctx, { suiteId, results, startedAt, failed }) => {
    const passed = (results as any[]).filter((r) => r.passed).length;
    const id = await ctx.db.insert(evalRuns, { suiteId, owner: me(ctx), status: failed ? "failed" : "completed", results: results as never, passed, total: results.length, startedAt, finishedAt: ctx.now() });
    return { id, passed, total: results.length };
  },
});

/** Workflow reliability from its runs so far. */
export const workflowHistory = app.query({
  access: "workshop.read",
  visibility: "internal",
  args: { workflowId: s.string() },
  handler: async (ctx, { workflowId }) => {
    const w = await ctx.db.get(workflows, workflowId);
    if (!w) fail("NOT_FOUND", "No such workflow.");
    const page = (await graphs.run(ctx, "listRuns", { graphId: w.graphId, limit: 100 } as never)) as { runs: Array<{ id: string; status: string }> };
    return { name: w.name, runs: page.runs.map((r) => ({ id: r.id, status: r.status })) };
  },
});

const includes = (haystack: string, needle: string) => haystack.toLowerCase().includes(needle.toLowerCase());

export const run = app.action({
  access: "workshop.chat",
  args: { suiteId: s.string() },
  handler: async (ctx, { suiteId }): Promise<{ id: string; passed: number; total: number }> => {
    const suite = (await ctx.runQuery(api.evals.suite, { id: suiteId })) as any;
    const startedAt = Date.now();
    const results: any[] = [];
    try {
      if (suite.target === "workflow") {
        const h = (await ctx.runQuery(api.evals.workflowHistory, { workflowId: suite.targetId })) as { name: string; runs: Array<{ id: string; status: string }> };
        const ended = h.runs.filter((r) => ["completed", "failed", "cancelled"].includes(r.status));
        const ok = ended.filter((r) => r.status === "completed").length;
        results.push({ case: 0, passed: ended.length > 0 && ok === ended.length, output: `${ok}/${ended.length} finished runs completed (${h.runs.length - ended.length} still running or waiting)`, checks: [{ name: "reliability", passed: ended.length > 0 && ok === ended.length, detail: ended.length ? `${Math.round((ok / ended.length) * 100)}% completed` : "No finished runs yet" }] });
      }
      for (const [i, c] of (suite.target === "workflow" ? [] : suite.cases).entries() as Iterable<[number, any]>) {
        const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
        let output = "";
        let runId: string | undefined;
        if (suite.target === "agent") {
          const target = (await ctx.runQuery(api.chat.agentTarget, { agentId: suite.targetId })) as any;
          const started = await ctx.runMutation(api.runs.start, { kind: "evaluation", title: `${suite.name} · case ${i + 1}`, agentId: suite.targetId, input: c.input, ...(target.model ? { model: target.model } : {}), ...(target.provider ? { provider: target.provider.provider, providerId: target.provider.id } : {}) });
          runId = (started as any).runId;
          const t = Date.now();
          try {
            const r = await runTurn(ctx, { conversation: { title: suite.name, useContext: target.agent.reuse, collections: [], tools: [] }, agent: target.agent, provider: target.provider, model: target.model, history: [], message: c.input, attachments: [], runId: runId! }, () => undefined);
            output = r.text;
            await ctx.runMutation(api.runs.finish, { runId: runId!, status: "completed", output: r.text, usage: r.usage, latencyMs: Date.now() - t, generations: r.generations, steps: r.steps, provider: r.provider, model: r.model });
            for (const want of c.expectSources) checks.push({ name: `cites ${want}`, passed: r.sources.some((s) => s.cited && includes(s.title, want)), detail: r.sources.filter((s) => s.cited).map((s) => s.title).join("; ") || "nothing cited" });
            if (c.expectTool) checks.push({ name: `uses ${c.expectTool}`, passed: r.toolCalls.some((t) => t.name === c.expectTool), detail: r.toolCalls.map((t) => `${t.name}:${t.state}`).join(", ") || "no tool calls" });
          } catch (error) {
            output = `Error: ${errorOf(error).message}`;
            await ctx.runMutation(api.runs.finish, { runId: runId!, status: "failed", error: errorOf(error), latencyMs: Date.now() - t, steps: [] });
            checks.push({ name: "runs", passed: false, detail: output });
          }
        } else if (suite.target === "retrieval") {
          const found = (await ctx.runQuery(api.knowledge.retrieve, { query: c.input, collectionIds: [suite.targetId], limit: 10 })) as any;
          output = found.results.map((r: any) => `${r.document} (${r.score})`).join("; ");
          for (const want of c.expectSources) {
            const rank = found.results.findIndex((r: any) => includes(r.document, want));
            checks.push({ name: `finds ${want}`, passed: rank >= 0, detail: rank >= 0 ? `rank ${rank + 1}, reciprocal rank ${(1 / (rank + 1)).toFixed(2)}` : "not retrieved" });
          }
        } else {
          const recalled = (await ctx.runQuery(api.context.recall, { query: c.input })) as any;
          output = recalled.enabled ? recalled.candidates.map((x: any) => x.text).join("; ") || "(nothing offered)" : `(off: ${recalled.reason})`;
        }
        for (const want of c.expectContains) checks.push({ name: `contains "${want}"`, passed: includes(output, want), detail: "" });
        for (const not of c.expectNotContains) checks.push({ name: `does not contain "${not}"`, passed: !includes(output, not), detail: "" });
        results.push({ case: i, passed: checks.length > 0 && checks.every((x) => x.passed), checks, output: output.slice(0, 4000), ...(runId ? { runId } : {}) });
      }
      return (await ctx.runMutation(api.evals.record, { suiteId, results, startedAt })) as { id: string; passed: number; total: number };
    } catch (error) {
      return (await ctx.runMutation(api.evals.record, { suiteId, results, startedAt, failed: errorOf(error).message })) as { id: string; passed: number; total: number };
    }
  },
});
