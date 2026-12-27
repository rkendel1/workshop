/**
 * Persistent context and contextual reuse.
 *
 * Three different things, kept apart:
 *   - Conversation history (messages) preserves what was said, in its conversation.
 *   - Knowledge (collections, documents, chunks) is what people explicitly connected; RAG retrieves from it.
 *   - Context (contextItems) is what Workshop learned from earlier interactions: interests, preferences, projects,
 *     decisions, constraints, topics. Contextual reuse discovers which of it may matter now, offers it to the model
 *     with its source, and records what was used.
 *
 * Who may use what (checked here, at the point of use, every time):
 *   1. The person's global switch (`preferences.reuse`). Off: nothing is retrieved, nothing new is learned. Always wins.
 *   2. The conversation's `useContext`, its project's `reuse`, its agent's `reuse`: any of them off turns reuse off there.
 *   3. Scope: `user` items reach the person's conversations outside projects, and project or agent conversations whose
 *      project/agent allows reuse; `project` items only that project's conversations; `agent` items only that agent's;
 *      `conversation` items only their conversation; `workspace` items (shared, written by admins) anyone's. Never
 *      another person's (owner is the caller's id, from the session, never from arguments).
 *   4. Status: only `active`. Dismissed in this conversation, revoked, or from a conversation excluded from reuse: not offered.
 *
 * Relevance is decided at the point of use: deterministic candidates (lexical and, when available, semantic similarity
 * to the request, plus a few standing interests and preferences), then the model is told they *may* be relevant and
 * to cite [C<n>] only for what it uses. Citations become the attribution the person sees.
 */
import { fail, s } from "@feltdb/feltkit";
import { agents, app, contextItems, conversations, messages, projects, providers } from "./app.js";
import { actorOf, audit, errorOf, me, ownConversation, settingsOf, usingOf } from "./model.js";
import { excerpt, hasDirection, hybridScore, lexicalVector, SEMANTIC_DIMENSIONS } from "../shared/text.js";
import { api } from "./_generated/api.js";

const Kind = s.enum(["interest", "preference", "project", "decision", "constraint", "topic", "fact"]);
const PROFILE_KINDS = new Set(["interest", "preference", "project", "constraint"]);

/** Why reuse is on or off for a conversation, and which scopes it may read. Pure: computed from records. */
export function reuseGate(input: {
  globalOn: boolean;
  conversation: { useContext: boolean; projectId?: string; agentId?: string; excludeFromReuse: boolean } | null;
  project: { reuse: boolean } | null;
  agent: { reuse: boolean } | null;
}): { enabled: boolean; reason: string; scopes: { user: boolean; project?: string; agent?: string; conversation: boolean; workspace: boolean } } {
  const off = (reason: string) => ({ enabled: false, reason, scopes: { user: false, conversation: false, workspace: false } });
  if (!input.globalOn) return off("Contextual reuse is off in your settings.");
  const c = input.conversation;
  if (c && !c.useContext) return off("This conversation does not use prior context.");
  if (input.project && !input.project.reuse) return off("This project does not reuse context.");
  if (input.agent && !input.agent.reuse) return off("This agent does not use prior context.");
  return {
    enabled: true,
    reason: "Contextual reuse is on.",
    scopes: { user: true, ...(c?.projectId ? { project: c.projectId } : {}), ...(c?.agentId ? { agent: c.agentId } : {}), conversation: Boolean(c), workspace: true },
  };
}

/** Whether an item may be offered under a gate, for this caller and conversation. */
function allowed(item: any, gate: ReturnType<typeof reuseGate>, caller: string, conversationId: string | undefined, dismissed: Set<string>, excluded: Set<string>): boolean {
  if (item.status !== "active" || dismissed.has(item.id)) return false;
  if (item.source && excluded.has(item.source.conversationId)) return false;
  if (item.source && conversationId && item.source.conversationId === conversationId && item.scope !== "conversation") return false; // already in this conversation's history
  switch (item.scope) {
    case "workspace": return gate.scopes.workspace;
    case "user": return gate.scopes.user && item.owner === caller;
    case "project": return gate.scopes.project !== undefined && item.projectId === gate.scopes.project && item.owner === caller;
    case "agent": return gate.scopes.agent !== undefined && item.agentId === gate.scopes.agent && item.owner === caller;
    case "conversation": return gate.scopes.conversation && item.conversationId === conversationId && item.owner === caller;
    default: return false;
  }
}

const candidateView = (item: any, score: number, reason: string) => ({
  id: item.id,
  scope: item.scope,
  kind: item.kind,
  text: item.text,
  score: Math.round(score * 1000) / 1000,
  reason,
  source: item.source ? { conversationId: item.source.conversationId, excerpt: item.source.excerpt, at: item.source.at } : null,
  origin: item.origin,
});

/**
 * Recall: the context that may matter for `query`, for the caller, under every switch and boundary above. Deterministic.
 * Also an AppPort capability, so authorized external agents and workflows get exactly what the person's own chat gets.
 */
export const recall = app.query({
  access: "workshop.chat",
  args: {
    query: s.string({ minLength: 1, maxLength: 8000 }),
    conversationId: s.optional(s.string()),
    projectId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    semantic: s.optional(s.array(s.number())),
    limit: s.optional(s.number({ minimum: 1, maximum: 12 })),
  },
  returns: s.object({
    enabled: s.boolean(),
    reason: s.string(),
    candidates: s.array(s.object({
      id: s.string(), scope: s.string(), kind: s.string(), text: s.string(), score: s.number(), reason: s.string(), origin: s.string(),
      source: s.nullable(s.object({ conversationId: s.string(), excerpt: s.string(), at: s.number() })),
    })),
  }),
  capability: {
    name: "workshop.context.recall",
    description: "Prior context (interests, preferences, projects, decisions, constraints) from the caller's earlier conversations that may be relevant to a request, each with its source. Honors the caller's contextual-reuse switches and project and agent boundaries; returns nothing when reuse is off.",
  },
  handler: async (ctx, { query, conversationId, projectId, agentId, semantic, limit }) => {
    const caller = me(ctx);
    const settings = await settingsOf(ctx, caller);
    const conversation = conversationId ? await ownConversation(ctx, conversationId) : null;
    const pid = conversation?.projectId ?? projectId;
    const aid = conversation?.agentId ?? agentId;
    const project = pid ? await ctx.db.get(projects, pid) : null;
    if (pid && !project) fail("NOT_FOUND", "No such project.");
    const agent = aid ? await ctx.db.get(agents, aid) : null;
    if (aid && !agent) fail("NOT_FOUND", "No such agent.");
    const gate = reuseGate({
      globalOn: settings.reuse,
      conversation: conversation ?? { useContext: true, excludeFromReuse: false, ...(pid ? { projectId: pid } : {}), ...(aid ? { agentId: aid } : {}) },
      project,
      agent,
    });
    if (!gate.enabled) return { enabled: false, reason: gate.reason, candidates: [] };

    const excluded = new Set((await ctx.db.find(conversations, { owner: caller, excludeFromReuse: true }, { limit: 1000 })).map((c: any) => c.id));
    const dismissed = new Set<string>(conversation?.dismissed ?? []);
    const scored = new Map<string, { item: any; lexical?: number; semantic?: number; reason: string }>();
    const consider = (item: any, field: "lexical" | "semantic" | "profile", score?: number) => {
      if (!allowed(item, gate, caller, conversation?.id, dismissed, excluded)) return;
      const entry = scored.get(item.id) ?? { item, reason: field };
      if (field === "lexical") entry.lexical = score;
      if (field === "semantic") entry.semantic = score;
      if (field === "semantic" || (field === "lexical" && entry.reason === "profile")) entry.reason = field;
      scored.set(item.id, entry);
    };
    const vector = lexicalVector(query);
    for (const where of [{ owner: caller, status: "active" as const }, { scope: "workspace" as const, status: "active" as const }]) {
      if (hasDirection(vector)) for (const m of await ctx.db.vectorSearch(contextItems, { field: "lexical", vector, where, limit: 30, minScore: 0.05 })) consider(m.record, "lexical", m.score);
      if (semantic && semantic.length === SEMANTIC_DIMENSIONS) for (const m of await ctx.db.vectorSearch(contextItems, { field: "semantic", vector: semantic, where, limit: 30, minScore: 0.2 })) consider(m.record, "semantic", m.score);
    }
    // Standing interests and preferences: offered even with no shared words, because an open request ("business
    // ideas") is exactly where they may matter. The model decides whether they do.
    const recent = await ctx.db.find(contextItems, { owner: caller, status: "active" }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 60 });
    let profile = 0;
    for (const item of recent) {
      if (profile >= 4) break;
      if (!PROFILE_KINDS.has(item.kind) || scored.has(item.id)) continue;
      const before = scored.size;
      consider(item, "profile", 0);
      if (scored.size > before) profile += 1;
    }
    const ranked = [...scored.values()]
      .map((e) => ({ e, score: e.reason === "profile" && e.lexical === undefined && e.semantic === undefined ? 0 : hybridScore(e.lexical, e.semantic) }))
      .sort((a, b) => b.score - a.score || b.e.item.createdAt - a.e.item.createdAt || (a.e.item.id < b.e.item.id ? -1 : 1))
      .slice(0, limit ?? 6);
    return { enabled: true, reason: gate.reason, candidates: ranked.map(({ e, score }) => candidateView(e.item, score, e.reason)) };
  },
});

/** Memory: what Workshop keeps about the caller, by scope, with sources. */
export const list = app.query({
  access: "workshop.read",
  args: { scope: s.optional(s.enum(["user", "project", "agent", "conversation", "workspace"])), status: s.optional(s.enum(["active", "dismissed", "revoked"])) },
  handler: async (ctx, { scope, status }) => {
    const caller = me(ctx);
    const mine = await ctx.db.find(contextItems, { owner: caller, ...(status ? { status } : {}) }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 500 });
    const shared = await ctx.db.find(contextItems, { scope: "workspace", ...(status ? { status } : {}) }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 200 });
    return [...mine, ...shared]
      .filter((i: any) => !scope || i.scope === scope)
      .map((i: any) => ({ id: i.id, scope: i.scope, kind: i.kind, text: i.text, origin: i.origin, status: i.status, projectId: i.projectId ?? null, agentId: i.agentId ?? null, conversationId: i.conversationId ?? null, source: i.source ?? null, correctedFrom: i.correctedFrom ?? null, uses: i.uses, lastUsedAt: i.lastUsedAt ?? null, createdAt: i.createdAt, semantic: Boolean(i.semantic) }));
  },
});

async function requireOwnItem(ctx: any, id: string) {
  const item = await ctx.db.get(contextItems, id);
  if (!item) fail("NOT_FOUND", "No such context.");
  if (item.scope === "workspace") {
    if (!canManageShared(ctx)) fail("FORBIDDEN", "Only a workspace owner or admin changes shared context.");
  } else if (item.owner !== me(ctx)) fail("NOT_FOUND", "No such context.");
  return item;
}

/** Shared workspace context is written by those holding `workshop.shared` (owners and admins, through `workshop.*`). */
function canManageShared(ctx: any): boolean {
  return ctx.auth.has("workshop.shared");
}

/** Remember something explicitly (a person's own context, or shared workspace context for admins). */
export const remember = app.mutation({
  access: "workshop.chat",
  args: {
    text: s.string({ minLength: 1, maxLength: 1000 }),
    kind: Kind,
    scope: s.enum(["user", "project", "agent", "conversation", "workspace"]),
    projectId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    conversationId: s.optional(s.string()),
  },
  returns: s.object({ id: s.string() }),
  capability: { name: "workshop.context.remember", description: "Remember a fact, preference, decision or constraint for the caller in a given scope (user, project, agent, conversation)." },
  handler: async (ctx, { text, kind, scope, projectId, agentId, conversationId }) => {
    const caller = me(ctx);
    if (scope === "workspace" && !canManageShared(ctx)) fail("FORBIDDEN", "Only a workspace owner or admin writes shared context.");
    if (scope === "project" && (!projectId || !(await ctx.db.get(projects, projectId)))) fail("INVALID_ARGUMENT", "Project context needs a project.");
    if (scope === "agent" && (!agentId || !(await ctx.db.get(agents, agentId)))) fail("INVALID_ARGUMENT", "Agent context needs an agent.");
    if (scope === "conversation") {
      if (!conversationId) fail("INVALID_ARGUMENT", "Conversation context needs a conversation.");
      await ownConversation(ctx, conversationId);
    }
    const id = await ctx.db.insert(contextItems, {
      scope,
      ...(scope === "workspace" ? {} : { owner: caller }),
      ...(scope === "project" ? { projectId } : {}),
      ...(scope === "agent" ? { agentId } : {}),
      ...(scope === "conversation" ? { conversationId } : {}),
      kind,
      text: text.trim(),
      lexical: lexicalVector(text),
      origin: "manual",
      status: "active",
      uses: 0,
      createdBy: actorOf(ctx),
      createdAt: ctx.now(),
    });
    await audit(ctx, "context", id, "context.remembered", { scope, kind });
    return { id };
  },
});

/** Correct an item: the old one is revoked, a corrected one takes its place, linked to it, with the same source. */
export const correct = app.mutation({
  access: "workshop.chat",
  args: { id: s.string(), text: s.string({ minLength: 1, maxLength: 1000 }) },
  handler: async (ctx, { id, text }) => {
    const item = await requireOwnItem(ctx, id);
    await ctx.db.patch(contextItems, id, { status: "revoked" });
    const { id: _id, _creationTime, tenantId, semantic, ...rest } = item;
    void _id; void _creationTime; void tenantId; void semantic;
    const fresh = await ctx.db.insert(contextItems, { ...rest, text: text.trim(), lexical: lexicalVector(text), origin: "corrected", correctedFrom: id, status: "active", uses: 0, createdBy: actorOf(ctx), createdAt: ctx.now() });
    await audit(ctx, "context", fresh, "context.corrected", { from: id });
    return { id: fresh };
  },
});

/** Revoke (forget) an item: never offered again anywhere. Or restore one. */
export const setStatus = app.mutation({
  access: "workshop.chat",
  args: { id: s.string(), status: s.enum(["active", "revoked"]) },
  handler: async (ctx, { id, status }) => {
    await requireOwnItem(ctx, id);
    await ctx.db.patch(contextItems, id, { status });
    await audit(ctx, "context", id, status === "revoked" ? "context.revoked" : "context.restored", {});
  },
});

/** Forget everything learned from one conversation. */
export const forgetConversation = app.mutation({
  access: "workshop.chat",
  args: { conversationId: s.string() },
  handler: async (ctx, { conversationId }) => {
    await ownConversation(ctx, conversationId);
    const caller = me(ctx);
    let n = 0;
    for (const item of await ctx.db.find(contextItems, { owner: caller, status: "active" }, { limit: 2000 })) {
      if (item.source?.conversationId === conversationId) {
        await ctx.db.patch(contextItems, item.id, { status: "revoked" });
        n += 1;
      }
    }
    await audit(ctx, "context", conversationId, "context.conversation_forgotten", { items: n });
    return { revoked: n };
  },
});

/** Not relevant here: this item is not offered again in this conversation. */
export const dismiss = app.mutation({
  access: "workshop.chat",
  args: { conversationId: s.string(), itemId: s.string() },
  handler: async (ctx, { conversationId, itemId }) => {
    const c = await ownConversation(ctx, conversationId);
    if (!(c.dismissed ?? []).includes(itemId)) await ctx.db.patch(conversations, conversationId, { dismissed: [...(c.dismissed ?? []), itemId].slice(-200) });
  },
});

/** Count the items a run actually used (cited), for inspection. */
export const markUsed = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { ids: s.array(s.string(), { maxItems: 40 }) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      const item = await ctx.db.get(contextItems, id);
      if (item) await ctx.db.patch(contextItems, id, { uses: (item.uses ?? 0) + 1, lastUsedAt: ctx.now() });
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Learning: after a turn, the conversation's provider extracts durable context, each item citing its messages.
// ---------------------------------------------------------------------------------------------------------------

/** What extraction needs: the conversation's recent messages, scope, and whether it may learn at all. Internal. */
export const extractionInput = app.query({
  access: "workshop.chat",
  visibility: "internal",
  args: { conversationId: s.string() },
  handler: async (ctx, { conversationId }) => {
    const c = await ownConversation(ctx, conversationId);
    const settings = await settingsOf(ctx, c.owner);
    const project = c.projectId ? await ctx.db.get(projects, c.projectId) : null;
    const agent = c.agentId ? await ctx.db.get(agents, c.agentId) : null;
    const gate = reuseGate({ globalOn: settings.reuse, conversation: c, project, agent });
    const mayLearn = settings.reuse && !c.excludeFromReuse && (!project || project.reuse) && (!agent || agent.reuse);
    const history = await ctx.db.find(messages, { conversationId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 12 });
    const providerId = c.providerId ?? agent?.providerId ?? settings.providerId;
    const provider = providerId ? await ctx.db.get(providers, providerId) : null;
    const existing = await ctx.db.find(contextItems, { owner: c.owner, status: "active" }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 60 });
    return {
      mayLearn,
      reason: mayLearn ? "ok" : !settings.reuse ? "Contextual reuse is off: nothing is retained." : c.excludeFromReuse ? "This conversation is excluded from reuse." : gate.reason,
      conversation: { id: c.id, title: c.title, projectId: c.projectId ?? null, agentId: c.agentId ?? null },
      messages: history.reverse().filter((m: any) => m.role === "user" || m.role === "assistant").map((m: any) => ({ id: m.id, role: m.role, content: m.content.slice(0, 4000) })),
      provider: provider ? { id: provider.id, provider: provider.provider, endpoint: provider.endpoint, secret: provider.secret, model: c.model ?? agent?.model ?? provider.chatModel, embeddingModel: provider.embeddingModel } : null,
      known: existing.map((i: any) => i.text),
    };
  },
});

export const storeExtracted = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: {
    conversationId: s.string(),
    items: s.array(s.object({ kind: Kind, text: s.string({ minLength: 1, maxLength: 1000 }), messageIds: s.array(s.string(), { maxItems: 20 }), excerpt: s.string({ maxLength: 1000 }), semantic: s.optional(s.array(s.number())) }), { maxItems: 12 }),
  },
  handler: async (ctx, { conversationId, items }) => {
    const c = await ownConversation(ctx, conversationId);
    const settings = await settingsOf(ctx, c.owner);
    // Checked again at write time: the switch may have been turned off while the model was working.
    if (!settings.reuse || c.excludeFromReuse) return { stored: 0, skipped: items.length };
    const scope = c.projectId ? "project" : c.agentId ? "agent" : "user";
    const known = new Set((await ctx.db.find(contextItems, { owner: c.owner }, { limit: 2000 })).map((i: any) => i.text.toLowerCase()));
    const valid = new Set((await ctx.db.find(messages, { conversationId }, { limit: 500 })).map((m: any) => m.id));
    let stored = 0;
    for (const item of items) {
      if (known.has(item.text.trim().toLowerCase())) continue;
      const ids = item.messageIds.filter((id) => valid.has(id));
      if (!ids.length) continue; // no source, no memory: every item must point at what was said
      await ctx.db.insert(contextItems, {
        scope,
        owner: c.owner,
        ...(scope === "project" ? { projectId: c.projectId } : {}),
        ...(scope === "agent" ? { agentId: c.agentId } : {}),
        kind: item.kind,
        text: item.text.trim(),
        lexical: lexicalVector(item.text),
        ...(item.semantic?.length === SEMANTIC_DIMENSIONS ? { semantic: item.semantic } : {}),
        origin: "extracted",
        source: { conversationId, messageIds: ids, excerpt: item.excerpt.slice(0, 1000), at: ctx.now() },
        status: "active",
        uses: 0,
        createdBy: actorOf(ctx),
        createdAt: ctx.now(),
      });
      known.add(item.text.trim().toLowerCase());
      stored += 1;
    }
    return { stored, skipped: items.length - stored };
  },
});

export const EXTRACTION_PROMPT = `You maintain a person's long-term context for an AI workspace. From the conversation below, extract only durable facts about the PERSON that could help in future, different conversations: interests, preferences, projects they are working on, decisions they made, constraints they have, and topics they explored in depth.
Rules:
- Each item is one short sentence about the person, written in the third person ("Is interested in puppies and dog training").
- Only what the person said or clearly confirmed. Never what the assistant suggested and the person did not adopt.
- Nothing transient (greetings, one-off arithmetic), nothing secret (passwords, keys, account numbers), nothing about other people's private lives.
- Cite the ids of the messages each item comes from.
- Skip anything already known (listed under KNOWN).
Answer with JSON only: {"items":[{"kind":"interest|preference|project|decision|constraint|topic|fact","text":"...","messageIds":["..."],"excerpt":"the person's own words, short"}]}. Return {"items":[]} when there is nothing durable.`;

/** Parse the model's extraction answer; anything malformed is dropped, never guessed at. */
export function parseExtraction(text: string): Array<{ kind: string; text: string; messageIds: string[]; excerpt: string }> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const items = (data as { items?: unknown })?.items;
  if (!Array.isArray(items)) return [];
  const kinds = new Set(["interest", "preference", "project", "decision", "constraint", "topic", "fact"]);
  return items
    .filter((i): i is Record<string, unknown> => Boolean(i) && typeof i === "object")
    .map((i) => ({ kind: String(i.kind), text: String(i.text ?? "").trim(), messageIds: Array.isArray(i.messageIds) ? i.messageIds.map(String) : [], excerpt: excerpt(String(i.excerpt ?? ""), 600) }))
    .filter((i) => kinds.has(i.kind) && i.text.length > 0 && i.text.length <= 1000)
    .slice(0, 12);
}

/** The extraction step, as an action (also run by the job after each turn). Recorded as a run. */
export const extract = app.action({
  access: "workshop.chat",
  args: { conversationId: s.string() },
  handler: async (ctx, { conversationId }) => {
    const input = (await ctx.runQuery(api.context.extractionInput, { conversationId })) as any;
    if (!input.mayLearn) return { stored: 0, reason: input.reason };
    if (!input.provider?.model) return { stored: 0, reason: "No model is configured for this conversation." };
    if (input.messages.filter((m: any) => m.role === "user").length === 0) return { stored: 0, reason: "Nothing the person said yet." };
    const { runId } = (await ctx.runMutation(api.runs.start, { kind: "extraction", title: `Learn from “${input.conversation.title}”`, conversationId, providerId: input.provider.id, provider: input.provider.provider, model: input.provider.model })) as { runId: string };
    const started = Date.now();
    try {
      const transcript = input.messages.map((m: any) => `[${m.id}] ${m.role.toUpperCase()}: ${m.content}`).join("\n\n");
      const known = input.known.length ? input.known.map((k: string) => `- ${k}`).join("\n") : "(nothing yet)";
      const g = await ctx.model.generate({
        messages: [{ role: "system", content: EXTRACTION_PROMPT }, { role: "user", content: `KNOWN:\n${known}\n\nCONVERSATION:\n${transcript}` }],
        maxTokens: 800,
        // No temperature: current Anthropic models refuse it (docs/GAPS-AND-FRICTION.md F3).
        stream: false,
        using: usingOf(input.provider, input.provider.model) as never,
      });
      const items = parseExtraction(g.text);
      let semantic: number[][] | undefined;
      if (items.length && input.provider.embeddingModel) {
        try {
          semantic = (await ctx.model.embed({ input: items.map((i) => i.text), dimensions: SEMANTIC_DIMENSIONS, using: usingOf(input.provider, input.provider.embeddingModel) as never })).vectors;
        } catch {
          semantic = undefined; // lexical retrieval still works; recorded in the run
        }
      }
      const out = (await ctx.runMutation(api.context.storeExtracted, { conversationId, items: items.map((i, n) => ({ ...i, kind: i.kind as never, ...(semantic?.[n] ? { semantic: semantic[n] } : {}) })) })) as { stored: number };
      await ctx.runMutation(api.runs.finish, {
        runId,
        status: "completed",
        output: JSON.stringify(items),
        usage: { ...(g.receipt.usage.inputTokens != null ? { inputTokens: g.receipt.usage.inputTokens } : {}), ...(g.receipt.usage.outputTokens != null ? { outputTokens: g.receipt.usage.outputTokens } : {}) },
        latencyMs: Date.now() - started,
        generations: [{ generationId: g.generationId, memoryId: g.memoryId }],
        steps: [{ type: "extraction", at: started, durationMs: Date.now() - started, summary: `${items.length} proposed, ${out.stored} stored${semantic ? " with semantic vectors" : ""}` }],
      });
      return { stored: out.stored, proposed: items.length };
    } catch (error) {
      await ctx.runMutation(api.runs.finish, { runId, status: "failed", error: errorOf(error), latencyMs: Date.now() - started, steps: [] });
      throw error;
    }
  },
});

/** Whether a conversation is excluded from reuse: excluding it also stops offering what was learned from it. */
export const setExcluded = app.mutation({
  access: "workshop.chat",
  args: { conversationId: s.string(), excluded: s.boolean() },
  handler: async (ctx, { conversationId, excluded }) => {
    await ownConversation(ctx, conversationId);
    await ctx.db.patch(conversations, conversationId, { excludeFromReuse: excluded });
    await audit(ctx, "context", conversationId, excluded ? "context.conversation_excluded" : "context.conversation_included", {});
  },
});

