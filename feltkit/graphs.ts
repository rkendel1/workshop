/**
 * Workflows run on FeltKit Graphs: durable runs, approvals, history, and the run owner's authority at every step.
 * Workshop adds the units its steps need; `core/approval@1` (a person decides) and `core/branch@1` (a condition) are
 * FeltKit's.
 *
 *   workshop/agent@1      an agent's turn on the incoming text (the same turn engine chat uses), as the run's owner
 *   workshop/retrieve@1   passages from a knowledge collection for the incoming text, appended to it
 *   workshop/contains@1   whether the incoming text contains a phrase (feeds core/branch@1)
 */
import { defineGraphs, defineUnit, UnitError } from "@feltdb/feltkit/graphs";
import { s } from "@feltdb/feltkit";
import { app } from "./app.js";
import { runTurn } from "./turn.js";
import { errorOf } from "./model.js";
import { api } from "./_generated/api.js";

const agentStep = defineUnit({
  name: "workshop/agent",
  version: 1,
  kind: "external",
  strategy: "idempotent",
  access: "workshop.chat",
  description: "Run an agent on the incoming text.",
  timeoutMs: 300_000,
  retry: { maxAttempts: 2, backoffMs: 5_000 },
  inputs: { text: s.string(), agentId: { schema: s.string(), constantOnly: true }, prompt: { schema: s.string({ maxLength: 8000 }), optional: true, constantOnly: true } },
  outputs: { text: s.string() },
  run: async (ctx: any, { text, agentId, prompt }, call) => {
    const target = (await ctx.runQuery(api.chat.agentTarget, { agentId })) as any;
    const workflow = (await ctx.runQuery(api.workflows.byGraph, { graphId: call.graphId })) as any;
    const message = prompt ? prompt.replaceAll("{{input}}", text) : text;
    const { runId } = (await ctx.runMutation(api.runs.start, { kind: "workflow", title: `${workflow?.name ?? "Workflow"} · ${target.agent.name}`, agentId, ...(workflow ? { workflowId: workflow.id } : {}), ...(target.provider ? { providerId: target.provider.id, provider: target.provider.provider } : {}), ...(target.model ? { model: target.model } : {}), input: message })) as { runId: string };
    const started = Date.now();
    try {
      const r = await runTurn(ctx, { conversation: { title: workflow?.name ?? "Workflow", useContext: target.agent.reuse, ...(target.agent.projectId ? { projectId: target.agent.projectId } : {}), collections: [], tools: [] }, agent: target.agent, provider: target.provider, model: target.model, history: [], message, attachments: [], runId }, () => undefined);
      await ctx.runMutation(api.runs.finish, { runId, status: r.toolCalls.some((t) => t.state === "proposed" || t.state === "awaiting_approval") ? "waiting" : "completed", output: r.text, usage: r.usage, latencyMs: Date.now() - started, generations: r.generations, steps: [{ type: "workflow", at: started, summary: `graph run ${call.runId}, node ${call.nodeId}, attempt ${call.attempt}` }, ...r.steps], provider: r.provider, model: r.model });
      return { text: r.text };
    } catch (error) {
      const e = errorOf(error);
      await ctx.runMutation(api.runs.finish, { runId, status: "failed", error: e, latencyMs: Date.now() - started, steps: [] });
      // A refusal or a configuration problem cannot succeed on retry; nothing was changed elsewhere.
      if (["FORBIDDEN", "FAILED_PRECONDITION", "INVALID_ARGUMENT", "NOT_FOUND", "CONFIGURATION"].includes(e.code)) throw new UnitError(e.code, e.message, { effect: "none" });
      throw error;
    }
  },
});

const retrieveStep = defineUnit({
  name: "workshop/retrieve",
  version: 1,
  kind: "external",
  strategy: "idempotent",
  access: "workshop.read",
  description: "Append passages from a knowledge collection to the incoming text.",
  inputs: { text: s.string(), collectionId: { schema: s.string(), constantOnly: true } },
  outputs: { text: s.string() },
  run: async (ctx: any, { text, collectionId }) => {
    const found = (await ctx.runQuery(api.knowledge.retrieve, { query: text.slice(0, 8000), collectionIds: [collectionId], limit: 5 })) as any;
    const passages = found.results.map((r: any, i: number) => `[K${i + 1}] (${r.document}) ${r.text}`).join("\n\n");
    return { text: passages ? `${text}\n\nRelevant passages:\n${passages}` : text };
  },
});

const containsStep = defineUnit({
  name: "workshop/contains",
  version: 1,
  kind: "pure",
  description: "Whether the text contains a phrase (case-insensitive).",
  inputs: { text: s.string(), phrase: { schema: s.string({ minLength: 1, maxLength: 200 }), constantOnly: true } },
  outputs: { when: s.boolean() },
  run: ({ text, phrase }) => ({ when: text.toLowerCase().includes(phrase.toLowerCase()) }),
});

export const graphs = defineGraphs(app, { units: [agentStep, retrieveStep, containsStep], tenant: true });
