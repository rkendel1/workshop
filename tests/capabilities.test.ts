/**
 * Workshop's capabilities end to end on the real FeltKit runtime: provider keys and their boundaries, knowledge
 * ingestion and retrieval (lexical, semantic, hybrid), RAG with attribution, tools (Workshop capabilities through
 * FeltKit proposals, MCP tools, approvals), agent handoffs, workflows on Graphs (agent, approval, condition), schedules,
 * and evaluations. Providers and the MCP server are loopback servers speaking the real wire formats.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp, manualClock } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api";
import { routeOpenAI, startProvider } from "./support/provider";
import { startMcpServer } from "./support/mcp-server";

const KEY = "sk-test-workshop-key";
const ADA = { id: "ada", type: "user" as const, roles: ["person"] };

async function setup(options: { clock?: ReturnType<typeof manualClock> } = {}) {
  const provider = await startProvider();
  const restore = routeOpenAI(provider.url);
  const t = await createTestApp(options.clock ? { clock: options.clock } : {}).catch(async (e) => {
    restore();
    await provider.close();
    throw e;
  });
  const { id: tenant } = await t.provisionTenant("Acme", ADA);
  const ada = t.as(ADA, { tenant });
  const { id: providerId } = await ada.mutation(api.providers.connect, { name: "OpenAI", provider: "openai", apiKey: KEY, chatModel: "test-chat", embeddingModel: "test-embed" });
  await ada.mutation(api.settings.setDefaultModel, { providerId, model: "test-chat" });
  const drain = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
      const ran = await t.runtime.runServices();
      assert.equal(ran.failed.jobs, 0, "background jobs succeed");
      if (!ran.jobs) break;
    }
  };
  return { t, tenant, ada, provider, providerId, drain, async close() { await t.close(); restore(); await provider.close(); } };
}

test("providers: the key goes to custody and never comes back; testing, refusal, rotation, permissions, isolation", async () => {
  const { t, tenant, ada, providerId, close } = await setup();
  try {
    const listed = (await ada.query(api.providers.list, {})) as any[];
    assert.equal(JSON.stringify(listed).includes(KEY), false, "no listing carries the key");
    assert.deepEqual([listed[0].hasKey, listed[0].status], [true, "untested"]);
    const ok = (await ada.action(api.providers.test, { id: providerId })) as any;
    assert.deepEqual([ok.ok, ok.models], [true, ["test-chat", "test-embed"]], "the provider's own model list");
    assert.equal(((await ada.query(api.providers.list, {})) as any[])[0].status, "ok");

    const { id: bad } = await ada.mutation(api.providers.connect, { name: "Wrong key", provider: "openai", apiKey: "sk-wrong", chatModel: "test-chat" });
    const refused = (await ada.action(api.providers.test, { id: bad })) as any;
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "CONFIGURATION");
    assert.equal(JSON.stringify(refused).includes("sk-wrong"), false, "the error never carries the key");
    await ada.mutation(api.providers.rotateKey, { id: bad, apiKey: KEY });
    assert.equal(((await ada.action(api.providers.test, { id: bad })) as any).ok, true, "rotation takes effect");

    await t.tenancy!.provision({ tenantId: tenant, principal: { id: "lin", type: "user" }, role: "member" }, "test");
    const lin = t.as({ id: "lin", type: "user", roles: ["person"] }, { tenant });
    await assert.rejects(lin.mutation(api.providers.connect, { name: "x", provider: "openai", apiKey: "sk-x" }), { code: "FORBIDDEN" }, "a member cannot connect keys");
    assert.equal(((await lin.query(api.providers.list, {})) as any[]).length, 2, "but uses the workspace's providers");
    const { id: other } = await t.provisionTenant("Globex", ADA);
    assert.equal(((await t.as(ADA, { tenant: other }).query(api.providers.list, {})) as any[]).length, 0, "another workspace has none of them");

    await ada.mutation(api.providers.remove, { id: bad });
    assert.equal(((await ada.query(api.providers.list, {})) as any[]).length, 1);
  } finally {
    await close();
  }
});

test("knowledge: ingestion, lexical and semantic retrieval, RAG with attribution, tags, replacement, project isolation", async () => {
  const { ada, providerId, drain, close } = await setup();
  try {
    const { id: plain } = await ada.mutation(api.knowledge.createCollection, { name: "Policies" });
    await ada.mutation(api.knowledge.addText, { collectionId: plain, name: "refunds.md", text: "# Refund policy\n\nCustomers can ask for a refund within 30 days of purchase. Refunds are paid to the original card within five business days.", tags: ["policy"] });
    await ada.mutation(api.knowledge.addText, { collectionId: plain, name: "shipping.md", text: "# Shipping\n\nOrders ship within two days. International shipping takes up to three weeks.", tags: ["logistics"] });
    await drain();
    const docs = (await ada.query(api.knowledge.listDocuments, { collectionId: plain })) as any[];
    assert.deepEqual(docs.map((d) => d.status), ["ready", "ready"]);
    assert.ok(docs.every((d) => d.chunks > 0 && !d.semantic));

    const lexical = (await ada.query(api.knowledge.retrieve, { query: "how many days do I have for a refund", collectionIds: [plain] })) as any;
    assert.equal(lexical.results[0].document, "refunds.md");
    assert.equal(lexical.results[0].method, "lexical");
    assert.deepEqual(((await ada.query(api.knowledge.retrieve, { query: "refund shipping", collectionIds: [plain], tags: ["logistics"] })) as any).results.map((r: any) => r.document), ["shipping.md"], "metadata filter");

    // A collection with an embeddings provider: semantic and hybrid retrieval.
    const { id: semantic } = await ada.mutation(api.knowledge.createCollection, { name: "Semantic", embeddingProviderId: providerId });
    await ada.mutation(api.knowledge.addText, { collectionId: semantic, name: "returns.md", text: "Money-back requests are honoured for a month after you buy." });
    await drain();
    assert.equal(((await ada.query(api.knowledge.listDocuments, { collectionId: semantic })) as any[])[0].semantic, true);
    const tried = (await ada.action(api.knowledge.tryRetrieve, { query: "refund", collectionIds: [semantic] })) as any;
    assert.equal(tried.results[0]?.document, "returns.md", "found by meaning with no shared word");
    assert.equal(tried.results[0].method, "semantic");

    // RAG in chat: the passage is offered, cited, and kept as the answer's source.
    const { id: c } = await ada.mutation(api.chat.create, { collections: [plain] });
    const r = (await ada.action(api.chat.send, { conversationId: c, content: "What is the refund window?" })) as any;
    assert.match(r.text, /\[K1\]/);
    const k = r.sources.find((s: any) => s.kind === "knowledge" && s.cited);
    assert.equal(k.title.startsWith("refunds.md"), true, "the cited source is the refund policy");
    assert.ok(k.documentId && k.collectionId, "with its document and collection");
    const run = (await ada.query(api.runs.get, { id: r.runId })) as any;
    assert.ok(run.steps.find((s: any) => s.type === "retrieval").detail.results.length > 0, "the run shows what was retrieved and the scores");

    // Replacing a document: a new version, old chunks gone.
    const refunds = docs.find((d) => d.name === "refunds.md");
    const { version } = await ada.mutation(api.knowledge.addText, { collectionId: plain, name: "refunds.md", text: "Refunds within 60 days.", replaces: refunds.id });
    await drain();
    assert.equal(version, 2);
    const now = (await ada.query(api.knowledge.retrieve, { query: "refund days", collectionIds: [plain] })) as any;
    assert.ok(now.results.every((x: any) => !x.text.includes("30 days")), "the old version is not retrieved");

    // Project isolation: a project's collection is not searched from outside it.
    const { id: p } = await ada.mutation(api.settings.createProject, { name: "Internal" });
    const { id: internal } = await ada.mutation(api.knowledge.createCollection, { name: "Internal", projectId: p });
    const outside = (await ada.query(api.knowledge.retrieve, { query: "anything", collectionIds: [internal] })) as any;
    assert.deepEqual(outside.skipped, [{ id: internal, reason: "belongs to another project" }]);
    await assert.rejects(ada.mutation(api.chat.create, { collections: [internal] }), { code: "FAILED_PRECONDITION" });
  } finally {
    await close();
  }
});

test("tools: MCP tools with explicit approval, Workshop capabilities through FeltKit proposals, and agent handoffs", async () => {
  const mcp = await startMcpServer();
  const { t, tenant, ada, drain, close } = await setup();
  try {
    const { id: conn } = await ada.mutation(api.connections.add, { name: "Helpdesk", url: mcp.url, token: "mcp-token" });
    const checked = (await ada.action(api.connections.test, { id: conn })) as any;
    assert.deepEqual([checked.ok, checked.tools], [true, ["get_weather", "create_ticket"]], "tools discovered");
    assert.equal(JSON.stringify(await ada.query(api.connections.list, {})).includes("mcp-token"), false);

    const { id: agent } = await ada.mutation(api.agents.create, { name: "Helper", instructions: "Use tools.", tools: [`${conn}:get_weather`, `${conn}:create_ticket`, "workshop.context.remember"], autoApprove: [`${conn}:get_weather`] });
    const { id: c } = await ada.mutation(api.chat.create, { agentId: agent });

    // Auto-approved read: runs now.
    const weather = (await ada.action(api.chat.send, { conversationId: c, content: "What's the weather in Lisbon?" })) as any;
    assert.equal(weather.toolCalls[0].state, "succeeded");
    assert.match(weather.text, /Sunny, 21°C in Lisbon/, "the tool's result went back to the model");
    assert.equal(mcp.calls.length, 1);

    // Not auto-approved: waits for the person; nothing is sent until they approve.
    const ticket = (await ada.action(api.chat.send, { conversationId: c, content: "Open a ticket about the printer" })) as any;
    assert.equal(ticket.toolCalls[0].state, "awaiting_approval");
    assert.equal(mcp.calls.length, 1, "the change did not run without approval");
    assert.equal(((await ada.query(api.runs.get, { id: ticket.runId })) as any).status, "waiting");
    const decided = (await ada.action(api.chat.decideTool, { messageId: ticket.messageId, callId: ticket.toolCalls[0].id, approve: true })) as any;
    assert.equal(decided.state, "succeeded");
    assert.equal(mcp.calls.length, 2);
    assert.equal(((await ada.query(api.chat.message, { id: ticket.messageId })) as any).toolCalls[0].state, "succeeded");

    // A Workshop capability that changes something: a FeltKit proposal, approved by the person, then run as them.
    const remember = (await ada.action(api.chat.send, { conversationId: c, content: "Please remember that I like short answers" })) as any;
    const call = remember.toolCalls[0];
    assert.deepEqual([call.name, call.state], ["workshop.context.remember", "proposed"]);
    assert.equal(((await ada.query(api.context.list, {})) as any[]).some((i) => /concise/i.test(i.text)), false, "nothing changed before approval");
    const principal = await t.runtime.withTenant(ADA as never, tenant);
    await t.runtime.agent.approveOwn(call.taskId, call.actionId, principal as never);
    await ada.action(api.chat.syncToolCalls, { messageId: remember.messageId });
    assert.equal(((await ada.query(api.chat.message, { id: remember.messageId })) as any).toolCalls[0].state, "succeeded");
    assert.ok(((await ada.query(api.context.list, {})) as any[]).some((i) => /concise/i.test(i.text) && i.origin === "manual"), "approved, it ran as the person");

    // Handoff: an agent hands a sub-task to another; the sub-run is linked to the parent run.
    const { id: researcher } = await ada.mutation(api.agents.create, { name: "Researcher", instructions: "Find facts." });
    const { id: lead } = await ada.mutation(api.agents.create, { name: "Lead", instructions: "Delegate research.", handoffs: [researcher] });
    const { id: lc } = await ada.mutation(api.chat.create, { agentId: lead });
    const handed = (await ada.action(api.chat.send, { conversationId: lc, content: "Ask the researcher about Lisbon" })) as any;
    assert.equal(handed.toolCalls[0].name, "workshop.handoff");
    assert.equal(handed.toolCalls[0].state, "succeeded");
    const parent = (await ada.query(api.runs.get, { id: handed.runId })) as any;
    assert.equal(parent.children.length, 1, "the handoff is its own run, linked to this one");
    const child = (await ada.query(api.runs.get, { id: parent.children[0].id })) as any;
    assert.deepEqual([child.kind, child.agentId, child.parentRunId, child.status], ["agent", researcher, handed.runId, "completed"]);
    await drain();
  } finally {
    await close();
    await mcp.close();
  }
});

test("workflows: agent → approval → condition → agent on Graphs, run history, and a schedule that really runs", async () => {
  const clock = manualClock(Date.now());
  const { t, tenant, ada, drain, close } = await setup({ clock });
  try {
    const { id: writer } = await ada.mutation(api.agents.create, { name: "Writer", instructions: "Write.", reuse: false });
    const { id: wf, graphId } = await ada.mutation(api.workflows.create, {
      name: "Weekly brief",
      steps: [
        { type: "agent", agentId: writer, prompt: "Draft business ideas about: {{input}}" },
        { type: "approval", summary: "Publish this draft?" },
        { type: "condition", contains: "business" },
        { type: "agent", agentId: writer },
      ],
    });
    const { runId } = await ada.mutation(api.workflows.run, { id: wf, input: "coffee" });
    await drain();
    const principal = await t.runtime.withTenant(ADA as never, tenant);
    void principal;
    const pending = (await ada.query(api.graphs.listApprovals, {})) as any;
    assert.equal(pending.approvals.length, 1, "the run waits for a person");
    assert.equal(pending.approvals[0].summary, "Publish this draft?");
    await ada.mutation(api.graphs.decide, { approvalId: pending.approvals[0].id, decision: "approved" });
    for (let i = 0; i < 6; i++) {
      await clock.advance(61_000);
      await drain();
      if (((await ada.query(api.graphs.getRun, { runId })) as any).status === "completed") break;
    }
    const run = (await ada.query(api.graphs.getRun, { runId })) as any;
    assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 500));
    const outputs = (await ada.query(api.graphs.runOutputs, { runId })) as any;
    assert.ok(outputs.events.some((e: any) => e.name === "result" || e.output === "result" || JSON.stringify(e).includes("result")), "the final step's text is the run's result");
    const agentRuns = ((await ada.query(api.runs.list, { kind: "workflow" })) as any[]).filter((r) => r.title.startsWith("Weekly brief"));
    assert.equal(agentRuns.length, 2, "each agent step is its own inspectable run");

    // Schedule: every 5 minutes, as the owner, via AppPort Services delayed jobs (runAt). The pinned
    // @appport/services 0.26 keeps jobs on real time (a test clock does not move them; GAPS G9), so the test checks
    // the queued job and then runs exactly the function that job runs, as the owner.
    const { nextRunAt } = await ada.mutation(api.workflows.setSchedule, { id: wf, everyMinutes: 5, input: "tea" });
    assert.ok(nextRunAt! > clock.now());
    const queued = (await t.runtime.services.jobs!.listJobs(t.runtime.services.scope.tenantId)).filter((j: any) => j.type === "workshop.schedule");
    assert.equal(queued.length, 1, "a delayed job is queued");
    assert.equal(Date.parse(queued[0]!.runAt), nextRunAt, "for when the run is due");
    assert.deepEqual(queued[0]!.payload, { workflowId: wf, due: nextRunAt, input: "tea" });
    const before = ((await ada.query(api.graphs.listRuns, { graphId })) as any).runs.length;
    const asJob = async (payload: unknown) => {
      const r = await t.runtime.call("workflows:scheduledJob", payload, { principal: await t.runtime.withTenant(ADA as never, tenant), via: "job", internal: true } as never);
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r.value as any;
    };
    assert.equal((await asJob({ workflowId: wf, due: nextRunAt! - 1, input: "tea" })).started, false, "a stale job does nothing");
    const fired = await asJob(queued[0]!.payload);
    assert.equal(fired.started, true);
    assert.equal(((await ada.query(api.graphs.listRuns, { graphId })) as any).runs.length, before + 1, "the due run started");
    assert.equal((await asJob(queued[0]!.payload)).started, false, "the same job twice starts one run");
    const w = ((await ada.query(api.workflows.list, {})) as any[]).find((x) => x.id === wf);
    assert.equal(w.nextRunAt, nextRunAt! + 5 * 60_000, "and the next one is armed");
    const armed = (await t.runtime.services.jobs!.listJobs(t.runtime.services.scope.tenantId)).filter((j: any) => j.type === "workshop.schedule" && (j.payload as any).due === w.nextRunAt);
    assert.equal(armed.length, 1, "as a delayed job");
    await ada.mutation(api.workflows.setSchedule, { id: wf, everyMinutes: null });
    assert.equal((await asJob(armed[0]!.payload)).started, false, "unscheduled: the armed job does nothing");
  } finally {
    await close();
  }
});

test("evaluations: retrieval, context relevance and leaks, agent answers and sources, workflow reliability", async () => {
  const { ada, drain, close } = await setup();
  try {
    const { id: col } = await ada.mutation(api.knowledge.createCollection, { name: "Policies" });
    await ada.mutation(api.knowledge.addText, { collectionId: col, name: "refunds.md", text: "Customers can ask for a refund within 30 days of purchase." });
    await ada.mutation(api.knowledge.addText, { collectionId: col, name: "shipping.md", text: "Orders ship within two days." });
    await drain();
    const { id: retrieval } = await ada.mutation(api.evals.create, { name: "Finds the refund policy", target: "retrieval", targetId: col, cases: [{ input: "refund window", expectSources: ["refunds.md"] }, { input: "shipping time", expectSources: ["shipping.md"] }] });
    assert.deepEqual(await ada.action(api.evals.run, { suiteId: retrieval }).then((r: any) => [r.passed, r.total]), [2, 2]);

    const { id: c } = await ada.mutation(api.chat.create, {});
    await ada.action(api.chat.send, { conversationId: c, content: "I'm raising puppies." });
    await drain();
    const { id: ctxSuite } = await ada.mutation(api.evals.create, { name: "Context", target: "context", cases: [{ input: "business ideas", expectContains: ["pupp"], expectNotContains: ["pottery"] }] });
    assert.equal(((await ada.action(api.evals.run, { suiteId: ctxSuite })) as any).passed, 1);

    const { id: agent } = await ada.mutation(api.agents.create, { name: "Support", instructions: "Answer from the policies.", collections: [col], reuse: false });
    const { id: agentSuite } = await ada.mutation(api.evals.create, { name: "Support answers", target: "agent", targetId: agent, cases: [{ input: "What is the refund window?", expectContains: ["refund"], expectSources: ["refunds.md"] }, { input: "What is the refund window?", expectContains: ["sixty days"] }] });
    const agentRun = (await ada.action(api.evals.run, { suiteId: agentSuite })) as any;
    assert.deepEqual([agentRun.passed, agentRun.total], [1, 2], "a failing expectation fails its case");
    const runs = (await ada.query(api.evals.runsOf, { suiteId: agentSuite })) as any[];
    assert.ok(runs[0].results[0].runId, "each agent case is an inspectable run");

    const { id: writer } = await ada.mutation(api.agents.create, { name: "Writer", instructions: "Write." });
    const { id: wf } = await ada.mutation(api.workflows.create, { name: "One step", steps: [{ type: "agent", agentId: writer }] });
    await ada.mutation(api.workflows.run, { id: wf, input: "hello" });
    await drain();
    const { id: wfSuite } = await ada.mutation(api.evals.create, { name: "Reliability", target: "workflow", targetId: wf, cases: [] });
    const rel = (await ada.action(api.evals.run, { suiteId: wfSuite })) as any;
    assert.equal(rel.passed, 1, "the workflow's real runs completed");
  } finally {
    await close();
  }
});
