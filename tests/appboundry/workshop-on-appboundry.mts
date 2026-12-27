// Workshop's real artifact on the modified AppBoundry host: real Anthropic (model@2 + secrets@1), host jobs (learning),
// MCP over network@1 granted origins with the workspace's token attached by the host, and streamed deltas.
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The AppBoundry host build to run against (a checkout of rkendel1/appboundry with secrets@1, model@2 and workspace
// egress, compiled): APPBOUNDRY_HOST=/path/to/appboundry/packages/appboundry-host/dist/index.js
const { ArtifactHost, loadArtifact, parseNetworkPolicy } = await import(process.env.APPBOUNDRY_HOST ?? "/home/user/appboundry/packages/appboundry-host/dist/index.js");
import { startMcpServer } from "../support/mcp-server.ts";

// Workshop built for AppBoundry (npx feltkit build --target appboundry), on a real AppBoundry host, with a real Anthropic
// key as the workspace's own: npx tsx tests/appboundry/workshop-on-appboundry.mts (ANTHROPIC_API_KEY or BENCH_API_KEY).
const KEY = process.env.ANTHROPIC_API_KEY ?? process.env.BENCH_API_KEY!;
if (!KEY) throw new Error("Set ANTHROPIC_API_KEY to run this check.");
const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const mcp = await startMcpServer();
const mcpOrigin = new URL(mcp.url).origin;
const stateDir = await mkdtemp(join(tmpdir(), "workshop-ab-"));
const host = await ArtifactHost.open({
  artifact: await loadArtifact(new URL("../../workshop.app", import.meta.url).pathname),
  stateDir,
  environment: "development",
  jobIntervalMs: 250,
  secretsKey: randomBytes(32),
  networkPolicy: parseNetworkPolicy({ application: "workshop", grants: [{ destination: "fetch", origins: [mcpOrigin], insecureLoopback: true }] }, {}),
  logger: { info: () => {}, warn: (m: string) => log("WARN", m.slice(0, 200)), error: (m: string) => log("ERROR", m.slice(0, 200)) },
} as never);
// A real workspace: provisioned by the operator (tenancy@1), Ada its owner; her principal resolved through the host.
const provisioned = (await (host as any).tenancy("provision", { name: "Acme", principal: { id: "ada", type: "user", displayName: "Ada Lovelace" }, role: "owner" }, null, { operator: "e2e-operator" })) as any;
const tenantId = provisioned.value?.tenant?.id ?? provisioned.tenant?.id;
const devAda = { id: "ada", type: "user", roles: ["person", "operator"], displayName: "Ada Lovelace" };
const ada = await host.withTenant(devAda as never, tenantId);
log("workspace provisioned:", tenantId, "role:", (ada as any).tenant?.role);
const call = async (name: string, args: unknown, onEvent?: (e: any) => void) => {
  const r = (await host.call(name, args, { principal: ada as never, via: "e2e", ...(onEvent ? { onEvent } : {}) })) as any;
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error)}`);
  return r.value;
};
const until = async (what: string, check: () => Promise<boolean>, ms = 60_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 500)); }
  throw new Error(`timed out waiting for ${what}`);
};
const results: Record<string, unknown> = {};
try {
  const catalog = await call("providers:catalog", {});
  log("catalog from the host (model.catalog):", catalog.map((p: any) => p.id).join(", "));
  const { id: providerId } = await call("providers:connect", { name: "Anthropic", provider: "anthropic", apiKey: KEY, chatModel: "claude-haiku-5-5" });
  const tested = await call("providers:test", { id: providerId });
  log("provider test (model.models with the workspace key, host-side):", tested.ok, `${tested.models?.length} models`);
  results.providerTest = { ok: tested.ok, models: tested.models?.length };
  await call("settings:setDefaultModel", { providerId, model: "claude-haiku-5-5" });

  const { id: monday } = await call("chat:create", {});
  let deltas = 0;
  const first = await call("chat:send", { conversationId: monday, content: "We're adopting two puppies next month and I'm reading everything about puppy training. What should I do in week one?" }, (e) => { if (e.type === "delta") deltas++; });
  log(`puppies answer: ${first.text.length} chars, ${deltas} streamed deltas`);
  await new Promise((r) => setTimeout(r, 3000));
  {
    const db = (host as any).collections.db;
    const names = (await db.listCollections?.()) ?? [];
    log("collections with outbox/job:", JSON.stringify((names.map?.((n: any) => n.name ?? n) ?? []).filter((n: string) => /outbox|job/i.test(n))));
    for (const c of ["jobs", "_appboundry_outbox", "_feltkit_outbox"]) {
      try { const rows = await db.collection(c).find({}); log(c, rows.length, JSON.stringify(rows.slice(0, 3).map((j: any) => ({ type: j.type ?? j.op, status: j.status, attempts: j.attempts, error: j.lastError ?? j.error }))).slice(0, 900)); } catch (e) { log(c, "err", (e as Error).message.slice(0, 100)); }
    }
  }
  results.streamedDeltas = deltas;
  await until("learning (host job)", async () => (await call("context:list", {})).some((i: any) => /pupp|dog/i.test(i.text)));
  const learned = (await call("context:list", {})).filter((i: any) => /pupp|dog/i.test(i.text));
  log("learned:", learned.map((i: any) => i.text));
  results.learned = learned.map((i: any) => ({ text: i.text, source: i.source.conversationId === monday }));

  const { id: wednesday } = await call("chat:create", {});
  const ideas = await call("chat:send", { conversationId: wednesday, content: "I want to start a small side business. Suggest three ideas that would suit me." });
  const ctx = ideas.sources.filter((s: any) => s.kind === "context");
  log("reuse on — offered:", ctx.length, "cited:", ctx.filter((s: any) => s.cited).length);
  log("answer:", ideas.text.slice(0, 300).replace(/\n/g, " "));
  results.reuseOn = { offered: ctx.length, cited: ctx.filter((s: any) => s.cited).length, mentionsPuppies: /pupp|dog/i.test(ideas.text), answer: ideas.text };

  await call("settings:setReuse", { reuse: false });
  const { id: off } = await call("chat:create", {});
  const without = await call("chat:send", { conversationId: off, content: "I want to start a small side business. Suggest three ideas that would suit me." });
  log("reuse off — enabled:", without.reuse.enabled, "context sources:", without.sources.filter((s: any) => s.kind === "context").length, "reason:", without.reuse.reason);
  results.reuseOff = { enabled: without.reuse.enabled, contextSources: without.sources.filter((s: any) => s.kind === "context").length, reason: without.reuse.reason };
  await call("settings:setReuse", { reuse: true });

  const { id: conn } = await call("connections:add", { name: "Helpdesk", url: mcp.url, token: "mcp-token" });
  const checked = await call("connections:test", { id: conn });
  log("MCP over net.fetch (granted origin, workspace token attached by the host):", checked.ok, checked.tools);
  results.mcp = { ok: checked.ok, tools: checked.tools, serverCalls: mcp.calls.length };
  const { id: agent } = await call("agents:create", { name: "Helper", instructions: "Use the weather tool when asked about weather, then answer in one sentence.", tools: [`${conn}:get_weather`], autoApprove: [`${conn}:get_weather`] });
  const { id: ac } = await call("chat:create", { agentId: agent });
  const weather = await call("chat:send", { conversationId: ac, content: "What's the weather in Lisbon right now?" });
  log("agent tool call on AppBoundry:", weather.toolCalls.map((t: any) => `${t.name}:${t.state}`), "|", weather.text.slice(0, 160).replace(/\n/g, " "));
  results.agentTool = { calls: weather.toolCalls.map((t: any) => ({ name: t.name, state: t.state })), mcpServerCalls: mcp.calls.map((c) => c.tool), answer: weather.text };

  // Each section below records its own outcome, so one failure does not hide the others.
  const section = async (name: string, work: () => Promise<Record<string, unknown>>) => {
    try {
      const r = await work();
      results[name] = { ok: true, ...r };
      log(`${name}: ok`, JSON.stringify(r).slice(0, 300));
    } catch (e) {
      results[name] = { ok: false, error: (e as Error).message.slice(0, 400) };
      log(`${name}: FAILED`, (e as Error).message.slice(0, 400));
      process.exitCode = 1;
    }
  };

  // Knowledge: ingestion on the host's job runner, lexical retrieval, RAG with a cited source, project isolation.
  let policies = "";
  await section("knowledge", async () => {
    const { id: col } = await call("knowledge:createCollection", { name: "Policies" });
    policies = col;
    await call("knowledge:addText", { collectionId: col, name: "refunds.md", text: "# Refund policy\n\nCustomers can ask for a refund within 30 days of purchase. Refunds are paid to the original card within five business days.", tags: ["policy"] });
    await call("knowledge:addText", { collectionId: col, name: "shipping.md", text: "# Shipping\n\nOrders ship within two days. International shipping takes up to three weeks.", tags: ["logistics"] });
    try {
      await until("ingestion (host jobs)", async () => (await call("knowledge:listDocuments", { collectionId: col })).every((d: any) => d.status === "ready"));
    } catch (e) {
      const docs = await call("knowledge:listDocuments", { collectionId: col });
      log("documents:", JSON.stringify(docs.map((d: any) => ({ name: d.name, status: d.status, error: d.error }))).slice(0, 600));
      const jobs = await (host as any).collections.db.collection("jobs").find({});
      log("ingest jobs:", JSON.stringify(jobs.filter((j: any) => j.type === "workshop.ingest").map((j: any) => ({ status: j.status, attempts: j.attempts, error: j.lastError ?? j.error }))).slice(0, 900));
      throw e;
    }
    const found = await call("knowledge:retrieve", { query: "how many days do I have for a refund", collectionIds: [col] });
    if (found.results[0]?.document !== "refunds.md") throw new Error(`retrieval ranked ${found.results[0]?.document} first`);
    const { id: c } = await call("chat:create", { collections: [col] });
    const r = await call("chat:send", { conversationId: c, content: "What is the refund window? Answer from the policies." });
    const cited = r.sources.filter((x: any) => x.kind === "knowledge" && x.cited).map((x: any) => x.title);
    if (!cited.some((t: string) => t.startsWith("refunds.md"))) throw new Error(`refunds.md not cited (cited: ${cited.join(", ")}); answer: ${r.text.slice(0, 200)}`);
    const { id: proj } = await call("settings:createProject", { name: "Internal" });
    const { id: internal } = await call("knowledge:createCollection", { name: "Internal", projectId: proj });
    const outside = await call("knowledge:retrieve", { query: "anything", collectionIds: [internal] });
    if (outside.skipped?.[0]?.reason !== "belongs to another project") throw new Error("project isolation not reported");
    return { top: found.results[0].document, cited, answer: r.text.slice(0, 160), isolation: outside.skipped[0].reason };
  });

  // A Workshop capability as a tool: proposed through agenttasks@1, nothing changes until the person approves on the
  // host, then it runs as them.
  await section("capabilityTool", async () => {
    const { id: agent } = await call("agents:create", { name: "Rememberer", instructions: "When the person asks you to remember something, call the workshop.context.remember tool with it. Do not answer before calling it.", tools: ["workshop.context.remember"] });
    const { id: c } = await call("chat:create", { agentId: agent });
    const r = await call("chat:send", { conversationId: c, content: "Please remember that I prefer short answers." });
    const proposed = r.toolCalls.find((t: any) => t.name === "workshop.context.remember");
    if (!proposed) throw new Error(`the model called no remember tool: ${JSON.stringify(r.toolCalls)} | ${r.text.slice(0, 160)}`);
    if (proposed.state !== "proposed") throw new Error(`state ${proposed.state}, expected proposed`);
    const before = (await call("context:list", {})).filter((i: any) => i.origin === "manual").length;
    if (before !== 0) throw new Error("something was remembered before approval");
    const decided = await host.agentActions("approve", ada as never, { taskId: proposed.taskId, actionId: proposed.actionId });
    await call("chat:syncToolCalls", { messageId: r.messageId });
    const state = (await call("chat:message", { id: r.messageId })).toolCalls.find((t: any) => t.name === "workshop.context.remember").state;
    const manual = (await call("context:list", {})).filter((i: any) => i.origin === "manual").map((i: any) => i.text);
    if (state !== "succeeded" || !manual.length) throw new Error(`after approval: state ${state}, manual items ${manual.length}`);
    return { approvedOnHost: (decided as any).state, toolState: state, remembered: manual };
  });

  // Workflow on FeltKit Graphs: agent → approval → condition → agent, run on the host's job runner.
  let workflowId = "";
  await section("workflow", async () => {
    const { id: writer } = await call("agents:create", { name: "Writer", instructions: "Write briefly.", reuse: false });
    const { id: wf } = await call("workflows:create", { name: "Weekly brief", steps: [{ type: "agent", agentId: writer, prompt: "Draft two business ideas about: {{input}}. Use the word business." }, { type: "approval", summary: "Publish this draft?" }, { type: "condition", contains: "business" }, { type: "agent", agentId: writer }] });
    workflowId = wf;
    const { runId } = await call("workflows:run", { id: wf, input: "coffee" });
    await until("the approval step", async () => (await call("graphs:listApprovals", {})).approvals.length === 1, 120_000);
    const pending = (await call("graphs:listApprovals", {})).approvals[0];
    await call("graphs:decide", { approvalId: pending.id, decision: "approved" });
    await until("the run to complete", async () => ["completed", "failed"].includes((await call("graphs:getRun", { runId })).status), 240_000);
    const run = await call("graphs:getRun", { runId });
    if (run.status !== "completed") throw new Error(`run ${run.status}: ${JSON.stringify(run).slice(0, 300)}`);
    const steps = (await call("runs:list", { kind: "workflow" })).filter((r: any) => r.title.startsWith("Weekly brief")).length;
    return { approval: pending.summary, status: run.status, agentStepRuns: steps };
  });

  // Evaluations: retrieval (deterministic), an agent's answers with real Claude, and the workflow's reliability.
  await section("evaluations", async () => {
    if (!policies) throw new Error("no knowledge collection (knowledge section failed)");
    const { id: retrieval } = await call("evals:create", { name: "Finds the refund policy", target: "retrieval", targetId: policies, cases: [{ input: "refund window", expectSources: ["refunds.md"] }, { input: "shipping time", expectSources: ["shipping.md"] }] });
    const rr = await call("evals:run", { suiteId: retrieval });
    const { id: support } = await call("agents:create", { name: "Support", instructions: "Answer from the policies, citing them.", collections: [policies], reuse: false });
    const { id: agentSuite } = await call("evals:create", { name: "Support answers", target: "agent", targetId: support, cases: [{ input: "What is the refund window?", expectContains: ["30"], expectSources: ["refunds.md"] }, { input: "What is the refund window?", expectContains: ["sixty days"] }] });
    const ar = await call("evals:run", { suiteId: agentSuite });
    const out: Record<string, unknown> = { retrieval: `${rr.passed}/${rr.total}`, agent: `${ar.passed}/${ar.total} (case 2 is designed to fail)` };
    if (rr.passed !== 2 || ar.passed !== 1) throw new Error(JSON.stringify(out));
    if (workflowId) {
      const { id: wfSuite } = await call("evals:create", { name: "Reliability", target: "workflow", targetId: workflowId, cases: [] });
      const wr = await call("evals:run", { suiteId: wfSuite });
      out.workflow = `${wr.passed}/${wr.total}`;
      if (wr.passed !== 1) throw new Error(JSON.stringify(out));
    }
    return out;
  });

  const runs = await call("runs:list", {});
  log("runs recorded:", runs.length, "kinds:", [...new Set(runs.map((r: any) => r.kind))].join(","));
  results.runs = runs.length;
  console.log("RESULTS " + JSON.stringify(results));
} catch (error) {
  log("FAILED", error instanceof Error ? error.message : error);

  console.log("RESULTS " + JSON.stringify(results));
  process.exitCode = 1;
} finally {
  await host.close();
  await mcp.close();
  // Neither key is anywhere in the host's stored state (both are sealed in secrets@1 custody).
  const { readdir, readFile, stat } = await import("node:fs/promises");
  const files: string[] = [];
  const walk = async (d: string) => { for (const e of await readdir(d)) { const p = join(d, e); (await stat(p)).isDirectory() ? await walk(p) : files.push(p); } };
  await walk(stateDir);
  let hits = 0;
  for (const f of files) { const b = await readFile(f); if (b.includes(Buffer.from(KEY)) || b.includes(Buffer.from("mcp-token"))) hits++; }
  log(`state files scanned: ${files.length}; files containing either key: ${hits}`);
}
