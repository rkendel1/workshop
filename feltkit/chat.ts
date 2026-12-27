/**
 * Chat: a person's conversations, each with a model (direct) or an agent, and the streamed turn.
 *
 * `send` stores the person's message, runs the turn (turn.ts) with the workspace's own provider, streams the answer
 * (`delta` events) and its sources (`sources`, `tool`, `handoff` events), stores the answer with its sources, tool
 * calls and run, and queues learning (context.ts) for after the answer. Nothing here waits on learning.
 */
import { fail, s } from "@feltdb/feltkit";
import { agents, app, collections, conversations, messages, projects, providers, runs } from "./app.js";
import { errorOf, me, ownConversation, settingsOf } from "./model.js";
import { callConnectionTool } from "./connections.js";
import { runTurn } from "./turn.js";
import { excerpt } from "../shared/text.js";
import { api } from "./_generated/api.js";

const ATTACHMENT_TYPES = /^(text\/(plain|markdown|csv|html|x-markdown)|application\/json)$/;

export const list = app.query({
  access: "workshop.read",
  args: { archived: s.optional(s.boolean()), projectId: s.optional(s.string()) },
  handler: async (ctx, { archived, projectId }) =>
    (await ctx.db.find(conversations, { owner: me(ctx), archived: archived ?? false }, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 300 }))
      .filter((c: any) => projectId === undefined || c.projectId === projectId)
      .map((c: any) => ({ id: c.id, title: c.title, agentId: c.agentId ?? null, projectId: c.projectId ?? null, model: c.model ?? null, updatedAt: c.updatedAt, excludeFromReuse: c.excludeFromReuse })),
});

export const get = app.query({
  access: "workshop.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const c = await ownConversation(ctx, id);
    const thread = await ctx.db.find(messages, { conversationId: id }, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 1000 });
    return { conversation: c, messages: thread };
  },
});

export const create = app.mutation({
  access: "workshop.chat",
  args: {
    title: s.optional(s.string({ maxLength: 200 })),
    agentId: s.optional(s.string()),
    projectId: s.optional(s.string()),
    providerId: s.optional(s.string()),
    model: s.optional(s.string({ maxLength: 200 })),
    collections: s.optional(s.array(s.string(), { maxItems: 50 })),
  },
  handler: async (ctx, a) => {
    const owner = me(ctx);
    const settings = await settingsOf(ctx, owner);
    const agent = a.agentId ? await ctx.db.get(agents, a.agentId) : null;
    if (a.agentId && !agent) fail("NOT_FOUND", "No such agent.");
    const projectId = a.projectId ?? agent?.projectId;
    if (projectId && !(await ctx.db.get(projects, projectId))) fail("NOT_FOUND", "No such project.");
    if (agent?.projectId && a.projectId && agent.projectId !== a.projectId) fail("FAILED_PRECONDITION", `${agent.name} works only in its own project.`);
    for (const id of a.collections ?? []) {
      const c = await ctx.db.get(collections, id);
      if (!c) fail("NOT_FOUND", "No such knowledge collection.");
      if (c.projectId && c.projectId !== projectId) fail("FAILED_PRECONDITION", `"${c.name}" belongs to another project.`);
    }
    const providerId = a.providerId ?? (agent ? undefined : settings.providerId);
    if (providerId && !(await ctx.db.get(providers, providerId))) fail("NOT_FOUND", "No such provider connection.");
    const now = ctx.now();
    const id = await ctx.db.insert(conversations, {
      owner,
      title: a.title?.trim() || (agent ? `Chat with ${agent.name}` : "New conversation"),
      ...(projectId ? { projectId } : {}),
      ...(a.agentId ? { agentId: a.agentId } : {}),
      ...(providerId ? { providerId } : {}),
      ...(a.model ?? (agent ? undefined : settings.model) ? { model: a.model ?? settings.model } : {}),
      collections: a.collections ?? [],
      tools: [],
      useContext: true,
      excludeFromReuse: false,
      archived: false,
      createdAt: now,
      updatedAt: now,
    });
    return { id };
  },
});

/** Conversation-level settings: model, temperature, instructions, structured output, knowledge, context use. */
export const configure = app.mutation({
  access: "workshop.chat",
  args: {
    id: s.string(),
    title: s.optional(s.string({ minLength: 1, maxLength: 200 })),
    providerId: s.optional(s.string()),
    model: s.optional(s.string({ maxLength: 200 })),
    temperature: s.optional(s.number({ minimum: 0, maximum: 2 })),
    system: s.optional(s.string({ maxLength: 8000 })),
    structured: s.optional(s.string({ maxLength: 20000 })),
    collections: s.optional(s.array(s.string(), { maxItems: 50 })),
    useContext: s.optional(s.boolean()),
    archived: s.optional(s.boolean()),
  },
  handler: async (ctx, { id, ...a }) => {
    const c = await ownConversation(ctx, id);
    if (a.providerId && !(await ctx.db.get(providers, a.providerId))) fail("NOT_FOUND", "No such provider connection.");
    if (a.structured) {
      try {
        const schema = JSON.parse(a.structured);
        if (!schema || typeof schema !== "object") throw new Error("not an object");
      } catch (e) {
        fail("INVALID_ARGUMENT", `The structured output schema must be a JSON Schema object: ${(e as Error).message}`);
      }
    }
    for (const cid of a.collections ?? []) {
      const col = await ctx.db.get(collections, cid);
      if (!col) fail("NOT_FOUND", "No such knowledge collection.");
      if (col.projectId && col.projectId !== c.projectId) fail("FAILED_PRECONDITION", `"${col.name}" belongs to another project.`);
    }
    const patch: Record<string, unknown> = { updatedAt: ctx.now() };
    for (const [k, v] of Object.entries(a)) if (v !== undefined) patch[k] = k === "structured" || k === "system" ? (v === "" ? undefined : v) : v;
    await ctx.db.patch(conversations, id, patch);
  },
});

export const remove = app.mutation({
  access: "workshop.chat",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    await ownConversation(ctx, id);
    for (const m of await ctx.db.find(messages, { conversationId: id }, { limit: 5000 })) await ctx.db.delete(messages, m.id);
    await ctx.db.delete(conversations, id);
    // What was learned from it stays until the person forgets it (Memory), so deleting a chat never silently
    // changes another one; the Memory screen offers "forget what was learned from it" first.
  },
});

/** An attachment upload link, fixed to this conversation and to the caller. */
export const attachmentLink = app.mutation({
  access: "workshop.chat",
  args: { conversationId: s.string(), name: s.string({ minLength: 1, maxLength: 200 }), contentType: s.string({ maxLength: 100 }) },
  handler: async (ctx, { conversationId, name, contentType }) => {
    await ownConversation(ctx, conversationId);
    if (!ATTACHMENT_TYPES.test(contentType)) fail("INVALID_ARGUMENT", "Attach text, Markdown, CSV, JSON or HTML. Images and PDFs are not supported: the model connection carries text only.");
    return ctx.services.files.uploadLink({ name, contentType, metadata: { conversationId, purpose: "attachment" }, maxBytes: 2 * 1024 * 1024, expiresInSeconds: 600 });
  },
});

/** Internal: an agent's run target (its provider and model) for a handoff or a workflow step. */
export const agentTarget = app.query({
  access: "workshop.chat",
  visibility: "internal",
  args: { agentId: s.string() },
  handler: async (ctx, { agentId }) => {
    const a = await ctx.db.get(agents, agentId);
    if (!a) fail("NOT_FOUND", "No such agent.");
    const settings = await settingsOf(ctx, me(ctx));
    const providerId = a.providerId ?? settings.providerId;
    const p = providerId ? await ctx.db.get(providers, providerId) : null;
    return { agent: a, provider: p ? { id: p.id, name: p.name, provider: p.provider, endpoint: p.endpoint, secret: p.secret, embeddingModel: p.embeddingModel } : null, model: a.model ?? (p ? (a.providerId ? p.chatModel : settings.model ?? p.chatModel) : null) ?? null };
  },
});

/** Store the person's message and gather what the turn needs. Internal. */
export const beginTurn = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { conversationId: s.string(), content: s.string({ minLength: 1, maxLength: 50000 }), attachments: s.array(s.string(), { maxItems: 5 }) },
  handler: async (ctx, { conversationId, content, attachments }) => {
    const c = await ownConversation(ctx, conversationId);
    const owner = me(ctx);
    const files = [];
    for (const fileId of attachments) {
      const f = await ctx.services.files.get(fileId).catch(() => null);
      if (!f || f.owner !== owner || f.metadata?.conversationId !== conversationId) fail("FORBIDDEN", "That attachment is not yours to use here.");
      files.push({ fileId, name: f.name, contentType: f.contentType ?? "text/plain", chars: f.size });
    }
    const history = await ctx.db.find(messages, { conversationId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 40 });
    const now = ctx.now();
    const messageId = await ctx.db.insert(messages, { conversationId, owner, role: "user", content, attachments: files, toolCalls: [], sources: [], createdAt: now });
    const agent = c.agentId ? await ctx.db.get(agents, c.agentId) : null;
    if (c.agentId && !agent) fail("FAILED_PRECONDITION", "This conversation's agent was removed.");
    const settings = await settingsOf(ctx, owner);
    const providerId = c.providerId ?? agent?.providerId ?? settings.providerId;
    const p = providerId ? await ctx.db.get(providers, providerId) : null;
    const model = c.model ?? agent?.model ?? (p ? (providerId === settings.providerId ? settings.model ?? p.chatModel : p.chatModel) : null);
    const isFirst = history.length === 0;
    await ctx.db.patch(conversations, conversationId, { updatedAt: now, ...(isFirst && /^(New conversation|Chat with )/.test(c.title) ? { title: excerpt(content, 60) } : {}) });
    return {
      messageId,
      conversation: { ...c, title: isFirst ? excerpt(content, 60) : c.title },
      agent,
      provider: p ? { id: p.id, name: p.name, provider: p.provider, endpoint: p.endpoint, secret: p.secret, embeddingModel: p.embeddingModel } : null,
      model: agent?.kind === "external" ? agent.external!.model : model ?? null,
      history: history.reverse().filter((m: any) => m.role === "user" || m.role === "assistant").map((m: any) => ({ role: m.role, content: m.content })),
      files,
    };
  },
});

export const completeTurn = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { conversationId: s.string(), content: s.string({ maxLength: 200000 }), sources: s.array(s.unknown(), { maxItems: 40 }), toolCalls: s.array(s.unknown(), { maxItems: 50 }), structured: s.optional(s.unknown()), runId: s.string(), agentId: s.optional(s.string()), learn: s.boolean() },
  handler: async (ctx, { conversationId, content, sources, toolCalls, structured, runId, agentId, learn }) => {
    const c = await ownConversation(ctx, conversationId);
    const id = await ctx.db.insert(messages, { conversationId, owner: c.owner, role: "assistant", content, attachments: [], toolCalls: toolCalls as never, sources: sources as never, ...(structured !== undefined ? { structured } : {}), runId, ...(agentId ? { agentId } : {}), createdAt: ctx.now() });
    await ctx.db.patch(conversations, conversationId, { updatedAt: ctx.now() });
    if (learn && !c.excludeFromReuse) ctx.afterCommit.jobs.enqueue("workshop.extract", { conversationId });
    return { id };
  },
});

/**
 * Send a message and stream the answer. Events: `sources` (knowledge and context offered, and whether reuse is on),
 * `tool`, `handoff`, model `delta`s, then the result with the stored message and run.
 */
export const send = app.action({
  access: "workshop.chat",
  args: { conversationId: s.string(), content: s.string({ minLength: 1, maxLength: 50000 }), attachments: s.optional(s.array(s.string(), { maxItems: 5 })) },
  handler: async (ctx, { conversationId, content, attachments }) => {
    const prep = (await ctx.runMutation(api.chat.beginTurn, { conversationId, content, attachments: attachments ?? [] })) as any;
    const agent = prep.agent;
    const { runId } = (await ctx.runMutation(api.runs.start, {
      kind: agent ? "agent" : "chat",
      title: excerpt(content, 80),
      conversationId,
      ...(agent ? { agentId: agent.id } : {}),
      ...(prep.provider ? { providerId: prep.provider.id, provider: agent?.kind === "external" ? "custom" : prep.provider.provider } : agent?.kind === "external" ? { provider: "custom" } : {}),
      ...(prep.model ? { model: prep.model } : {}),
      input: content,
    })) as { runId: string };
    ctx.emit({ type: "run", runId });
    const started = Date.now();
    const files = [];
    for (const f of prep.files) {
      const read = await ctx.services.files.read(f.fileId);
      files.push({ name: f.name, text: read.text().slice(0, 60000) });
    }
    try {
      const r = await runTurn(ctx, { conversation: prep.conversation, agent, provider: prep.provider, model: prep.model, history: prep.history, message: content, attachments: files, runId }, (e) => ctx.emit(e));
      const usedContext = r.sources.filter((s) => s.kind === "context" && s.cited).map((s) => s.id);
      if (usedContext.length) await ctx.runMutation(api.context.markUsed, { ids: usedContext });
      const stored = (await ctx.runMutation(api.chat.completeTurn, { conversationId, content: r.text, sources: r.sources, toolCalls: r.toolCalls, ...(r.structured !== undefined ? { structured: r.structured } : {}), runId, ...(agent ? { agentId: agent.id } : {}), learn: true })) as { id: string };
      const waiting = r.toolCalls.some((t) => t.state === "proposed" || t.state === "awaiting_approval");
      await ctx.runMutation(api.runs.finish, {
        runId,
        status: waiting ? "waiting" : "completed",
        output: r.text,
        usage: r.usage,
        latencyMs: Date.now() - started,
        generations: r.generations,
        steps: [...r.steps, ...(r.structuredError ? [{ type: "structured", at: Date.now(), summary: r.structuredError }] : r.structured !== undefined ? [{ type: "structured", at: Date.now(), summary: "Answer parsed as JSON" }] : [])],
        provider: r.provider,
        model: r.model,
      });
      return { messageId: stored.id, runId, text: r.text, sources: r.sources, toolCalls: r.toolCalls, reuse: r.reuse, structured: r.structured ?? null, structuredError: r.structuredError ?? null, usage: r.usage };
    } catch (error) {
      const e = errorOf(error);
      await ctx.runMutation(api.runs.finish, { runId, status: "failed", error: e, latencyMs: Date.now() - started, steps: [] });
      await ctx.runMutation(api.chat.completeTurn, { conversationId, content: `⚠ ${e.message}`, sources: [], toolCalls: [], runId, learn: false });
      throw error;
    }
  },
});

/** Record a tool call's outcome on its message (after a person approved or rejected it). Internal. */
export const settleToolCall = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { messageId: s.string(), callId: s.string(), state: s.string(), output: s.optional(s.unknown()) },
  handler: async (ctx, { messageId, callId, state, output }) => {
    const m = await ctx.db.get(messages, messageId);
    if (!m || m.owner !== me(ctx)) fail("NOT_FOUND", "No such message.");
    await ctx.db.patch(messages, messageId, { toolCalls: m.toolCalls.map((t: any) => (t.id === callId ? { ...t, state, ...(output !== undefined ? { output } : {}) } : t)) });
    if (m.runId) {
      const run = await ctx.db.get(runs, m.runId);
      if (run) await ctx.db.patch(runs, m.runId, { steps: [...run.steps, { type: "approval", at: ctx.now(), summary: `${callId}: ${state} by ${me(ctx)}`, detail: { output } }].slice(0, 200), ...(run.status === "waiting" ? { status: "completed" } : {}) });
    }
  },
});

/**
 * A person decides a tool call that waits for them. A Workshop capability is approved through FeltKit (it runs once, as
 * the person, through AppPort); a connection tool runs here, as the person, through the egress policy.
 */
export const decideTool = app.action({
  access: "workshop.chat",
  args: { messageId: s.string(), callId: s.string(), approve: s.boolean() },
  handler: async (ctx, { messageId, callId, approve }) => {
    const m = (await ctx.runQuery(api.chat.message, { id: messageId })) as any;
    const call = m.toolCalls.find((t: any) => t.id === callId);
    if (!call) fail("NOT_FOUND", "No such tool call.");
    if (call.state !== "proposed" && call.state !== "awaiting_approval") fail("FAILED_PRECONDITION", `This tool call is already ${call.state}.`);
    if (!approve) {
      await ctx.runMutation(api.chat.settleToolCall, { messageId, callId, state: "rejected" });
      return { state: "rejected" };
    }
    if (call.state === "awaiting_approval") {
      const [cid, tool] = String(call.name).split(":");
      const out = await callConnectionTool(ctx, cid!, tool!, call.input ?? {}).then((o) => ({ state: o.isError ? "failed" : "succeeded", o }), (e) => ({ state: "failed", o: errorOf(e) as any }));
      await ctx.runMutation(api.chat.settleToolCall, { messageId, callId, state: out.state, output: out.o });
      return { state: out.state, output: out.o };
    }
    // A FeltKit proposal: approved through the same server-side rules Studio uses (a person, the owner, may perform it).
    return { state: "use-approvals", taskId: call.taskId, actionId: call.actionId };
  },
});

export const message = app.query({
  access: "workshop.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const m = await ctx.db.get(messages, id);
    if (!m || m.owner !== me(ctx)) fail("NOT_FOUND", "No such message.");
    return m;
  },
});

/** After a person approved or rejected a FeltKit proposal (useOwnActions), copy its outcome onto the message. */
export const syncToolCalls = app.action({
  access: "workshop.chat",
  args: { messageId: s.string() },
  handler: async (ctx, { messageId }) => {
    const m = (await ctx.runQuery(api.chat.message, { id: messageId })) as any;
    const tasks = [...new Set(m.toolCalls.filter((t: any) => t.taskId && t.state === "proposed").map((t: any) => t.taskId))] as string[];
    let changed = 0;
    for (const taskId of tasks) {
      for (const a of await ctx.agent.actions(taskId)) {
        const call = m.toolCalls.find((t: any) => t.actionId === a.actionId);
        if (call && call.state === "proposed" && a.state !== "proposed") {
          await ctx.runMutation(api.chat.settleToolCall, { messageId, callId: call.id, state: a.state, ...(a.output !== undefined || a.error ? { output: a.output ?? a.error } : {}) });
          changed += 1;
        }
      }
    }
    return { changed };
  },
});
