/**
 * Agents: a native agent is a configuration Workshop runs (instructions, a provider and model, the tools and knowledge
 * it may use, whether prior context informs it, which agents it may hand work to, and a project boundary). An external
 * agent is an OpenAI-compatible chat endpoint someone already runs (their own agent server, a gateway, an agent
 * framework's HTTP surface): Workshop calls it with the conversation and records the run the same way.
 *
 * External agents can also work *in* Workshop: every Workshop capability (knowledge search, context recall, ...) is
 * on AppPort and MCP (`/mcp`), under the same permissions as a person.
 */
import { fail, s } from "@feltdb/feltkit";
import { agents, app, collections, connections, projects, providers } from "./app.js";
import { actorOf, audit, secretName } from "./model.js";

const fields = {
  name: s.string({ minLength: 1, maxLength: 80 }),
  description: s.optional(s.string({ maxLength: 500 })),
  instructions: s.optional(s.string({ maxLength: 20000 })),
  providerId: s.optional(s.string()),
  model: s.optional(s.string({ maxLength: 200 })),
  temperature: s.optional(s.number({ minimum: 0, maximum: 2 })),
  tools: s.optional(s.array(s.string({ maxLength: 200 }), { maxItems: 100 })),
  autoApprove: s.optional(s.array(s.string({ maxLength: 200 }), { maxItems: 100 })),
  collections: s.optional(s.array(s.string(), { maxItems: 50 })),
  handoffs: s.optional(s.array(s.string(), { maxItems: 20 })),
  projectId: s.optional(s.string()),
  reuse: s.optional(s.boolean()),
};

/** Built-in tools: Workshop's own capabilities an agent may be given. */
export const BUILT_IN_TOOLS = [
  { name: "workshop.knowledge.search", description: "Search the agent's knowledge collections", effect: "observation" },
  { name: "workshop.context.recall", description: "Recall the person's prior context (honors their reuse switches)", effect: "observation" },
  { name: "workshop.context.remember", description: "Remember something for the person (needs approval unless auto-approved)", effect: "consequential" },
  { name: "workshop.knowledge.add", description: "Add a text document to a collection (needs approval unless auto-approved)", effect: "consequential" },
];

async function check(ctx: any, a: { providerId?: string; projectId?: string; collections?: string[]; handoffs?: string[]; tools?: string[]; autoApprove?: string[] }, self?: string) {
  if (a.providerId && !(await ctx.db.get(providers, a.providerId))) fail("NOT_FOUND", "No such provider connection.");
  if (a.projectId && !(await ctx.db.get(projects, a.projectId))) fail("NOT_FOUND", "No such project.");
  for (const id of a.collections ?? []) {
    const c = await ctx.db.get(collections, id);
    if (!c) fail("NOT_FOUND", "No such knowledge collection.");
    if (c.projectId && c.projectId !== a.projectId) fail("FAILED_PRECONDITION", `"${c.name}" belongs to a project; only an agent in that project may use it.`);
  }
  for (const id of a.handoffs ?? []) {
    if (id === self) fail("INVALID_ARGUMENT", "An agent cannot hand work to itself.");
    if (!(await ctx.db.get(agents, id))) fail("NOT_FOUND", "No such agent to hand work to.");
  }
  for (const tool of a.tools ?? []) {
    if (BUILT_IN_TOOLS.some((t) => t.name === tool)) continue;
    const [connectionId, name] = tool.split(":");
    const c = connectionId ? await ctx.db.get(connections, connectionId) : null;
    if (!c || !name || !c.tools.some((t: any) => t.name === name)) fail("INVALID_ARGUMENT", `Unknown tool "${tool}". Use a built-in tool or "<connectionId>:<tool>" of a tested connection.`);
  }
  for (const tool of a.autoApprove ?? []) if (!(a.tools ?? []).includes(tool)) fail("INVALID_ARGUMENT", `"${tool}" is auto-approved but not among the agent's tools.`);
}

const view = (a: any) => ({ id: a.id, name: a.name, description: a.description, kind: a.kind, instructions: a.instructions, providerId: a.providerId ?? null, model: a.model ?? null, temperature: a.temperature ?? null, tools: a.tools, autoApprove: a.autoApprove, collections: a.collections, handoffs: a.handoffs, projectId: a.projectId ?? null, reuse: a.reuse, external: a.external ? { url: a.external.url, model: a.external.model, hasKey: Boolean(a.external.secret) } : null, createdAt: a.createdAt, updatedAt: a.updatedAt });

const AgentView = s.object({
  id: s.string(), name: s.string(), description: s.string(), kind: s.string(), instructions: s.string(),
  providerId: s.nullable(s.string()), model: s.nullable(s.string()), temperature: s.nullable(s.number()),
  tools: s.array(s.string()), autoApprove: s.array(s.string()), collections: s.array(s.string()), handoffs: s.array(s.string()),
  projectId: s.nullable(s.string()), reuse: s.boolean(),
  external: s.nullable(s.object({ url: s.string(), model: s.string(), hasKey: s.boolean() })),
  createdAt: s.number(), updatedAt: s.number(),
});

export const list = app.query({
  access: "workshop.read",
  args: {},
  returns: s.array(AgentView),
  capability: { name: "workshop.agents.list", description: "The workspace's agents: name, description, model, tools, knowledge and whether they use prior context." },
  handler: async (ctx) => (await ctx.db.find(agents, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 200 })).map(view),
});

export const get = app.query({
  access: "workshop.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(agents, id);
    if (!a) fail("NOT_FOUND", "No such agent.");
    return view(a);
  },
});

export const tools = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => {
    const conns = await ctx.db.find(connections, { enabled: true }, { limit: 100 });
    return [
      ...BUILT_IN_TOOLS.map((t) => ({ id: t.name, name: t.name, description: t.description, source: "workshop", readOnly: t.effect === "observation" })),
      ...conns.flatMap((c: any) => c.tools.map((t: any) => ({ id: `${c.id}:${t.name}`, name: t.name, description: t.description, source: c.name, readOnly: t.readOnly }))),
    ];
  },
});

export const create = app.mutation({
  access: "workshop.build",
  args: fields,
  handler: async (ctx, a) => {
    await check(ctx, a);
    const now = ctx.now();
    const id = await ctx.db.insert(agents, {
      name: a.name.trim(),
      description: a.description?.trim() ?? "",
      kind: "native",
      instructions: a.instructions ?? "",
      ...(a.providerId ? { providerId: a.providerId } : {}),
      ...(a.model ? { model: a.model } : {}),
      ...(a.temperature !== undefined ? { temperature: a.temperature } : {}),
      tools: a.tools ?? [],
      autoApprove: a.autoApprove ?? [],
      collections: a.collections ?? [],
      handoffs: a.handoffs ?? [],
      ...(a.projectId ? { projectId: a.projectId } : {}),
      reuse: a.reuse ?? true,
      createdBy: actorOf(ctx),
      createdAt: now,
      updatedAt: now,
    });
    await audit(ctx, "agent", id, "agent.created", { name: a.name, tools: a.tools ?? [], autoApprove: a.autoApprove ?? [] });
    return { id };
  },
});

/** Connect an external agent: an OpenAI-compatible chat endpoint, its key (if any) kept in custody. */
export const connectExternal = app.mutation({
  access: "workshop.connections",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), description: s.optional(s.string({ maxLength: 500 })), url: s.string({ minLength: 8, maxLength: 500 }), model: s.string({ minLength: 1, maxLength: 200 }), apiKey: s.optional(s.string({ minLength: 1, maxLength: 4000 })), projectId: s.optional(s.string()), reuse: s.optional(s.boolean()) },
  handler: async (ctx, a) => {
    let url: URL;
    try {
      url = new URL(a.url);
    } catch {
      fail("INVALID_ARGUMENT", "The agent's endpoint must be an absolute URL (its OpenAI-compatible base, e.g. https://agent.example.com/v1).");
    }
    if (url!.username || url!.password) fail("INVALID_ARGUMENT", "Put the key in the key field, not the address.");
    await check(ctx, { ...(a.projectId ? { projectId: a.projectId } : {}) });
    const secret = a.apiKey ? (await ctx.secrets.register({ name: secretName("agent", a.name, ctx.now()), value: a.apiKey, provider: "custom", kind: "api-key" })).reference : undefined;
    const now = ctx.now();
    const id = await ctx.db.insert(agents, {
      name: a.name.trim(),
      description: a.description?.trim() ?? "",
      kind: "external",
      instructions: "",
      tools: [],
      autoApprove: [],
      collections: [],
      handoffs: [],
      ...(a.projectId ? { projectId: a.projectId } : {}),
      reuse: a.reuse ?? false,
      external: { url: url!.toString().replace(/\/+$/, ""), model: a.model, ...(secret ? { secret: { secretId: secret.secretId, tenantId: secret.tenantId, ...(secret.provider ? { provider: secret.provider } : {}), ...(secret.kind ? { kind: secret.kind } : {}) } } : {}) },
      createdBy: actorOf(ctx),
      createdAt: now,
      updatedAt: now,
    });
    await audit(ctx, "agent", id, "agent.connected", { name: a.name, url: a.url });
    return { id };
  },
});

export const update = app.mutation({
  access: "workshop.build",
  args: { id: s.string(), ...fields, name: s.optional(s.string({ minLength: 1, maxLength: 80 })) },
  handler: async (ctx, { id, ...a }) => {
    const current = await ctx.db.get(agents, id);
    if (!current) fail("NOT_FOUND", "No such agent.");
    const next = { ...current, ...Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)) };
    await check(ctx, next, id);
    const { id: _i, _creationTime: _c, tenantId: _t, ...rest } = next as any;
    void _i; void _c; void _t;
    await ctx.db.replace(agents, id, { ...rest, updatedAt: ctx.now() });
    await audit(ctx, "agent", id, "agent.updated", { changed: Object.keys(a).filter((k) => (a as any)[k] !== undefined) });
  },
});

export const remove = app.mutation({
  access: "workshop.build",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(agents, id);
    if (!a) fail("NOT_FOUND", "No such agent.");
    if (a.external?.secret) await ctx.secrets.revoke(a.external.secret.secretId).catch(() => undefined);
    for (const other of await ctx.db.find(agents, {}, { limit: 200 })) if (other.handoffs.includes(id)) await ctx.db.patch(agents, other.id, { handoffs: other.handoffs.filter((h: string) => h !== id) });
    await ctx.db.delete(agents, id);
    await audit(ctx, "agent", id, "agent.removed", { name: a.name });
  },
});
