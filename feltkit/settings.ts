/**
 * A person's settings in the workspace (the global contextual-reuse switch, their default model), projects, and the
 * onboarding checklist computed from what exists (never from flags that could drift from reality).
 */
import { fail, s } from "@feltdb/feltkit";
import { agents, app, collections, contextItems, conversations, documents, preferences, projects, providers, runs, trail } from "./app.js";
import { actorOf, audit, me, requireProvider, settingsOf } from "./model.js";

export const mine = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => {
    const s = await settingsOf(ctx, me(ctx));
    return { reuse: s.reuse, providerId: s.providerId ?? null, model: s.model ?? null, onboarded: s.onboarded };
  },
});

async function upsert(ctx: any, patch: Record<string, unknown>) {
  const owner = me(ctx);
  const [row] = await ctx.db.find(preferences, { owner }, { limit: 1 });
  if (row) await ctx.db.patch(preferences, row.id, { ...patch, updatedAt: ctx.now() });
  else await ctx.db.insert(preferences, { owner, reuse: true, onboarded: false, ...patch, updatedAt: ctx.now() });
}

/** The global contextual-reuse switch. Off: nothing is retrieved or injected from prior interactions, nothing new is learned. */
export const setReuse = app.mutation({
  access: "workshop.read",
  args: { reuse: s.boolean() },
  handler: async (ctx, { reuse }) => {
    await upsert(ctx, { reuse });
    await audit(ctx, "settings", me(ctx), reuse ? "settings.reuse_on" : "settings.reuse_off", {});
  },
});

export const setDefaultModel = app.mutation({
  access: "workshop.chat",
  args: { providerId: s.string(), model: s.string({ minLength: 1, maxLength: 200 }) },
  handler: async (ctx, { providerId, model }) => {
    await requireProvider(ctx, providerId);
    await upsert(ctx, { providerId, model });
  },
});

export const finishOnboarding = app.mutation({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => upsert(ctx, { onboarded: true }),
});

/** Where the person is: each step is true only when the thing exists. */
export const overview = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => {
    const owner = me(ctx);
    const settings = await settingsOf(ctx, owner);
    const [provider] = await ctx.db.find(providers, {}, { limit: 1 });
    const okProviders = await ctx.db.count(providers, { status: "ok" });
    const recent = await ctx.db.find(conversations, { owner, archived: false }, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 5 });
    const lastRuns = await ctx.db.find(runs, { owner }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 5 });
    return {
      steps: {
        provider: Boolean(provider),
        providerTested: okProviders > 0,
        chat: (await ctx.db.count(conversations, { owner })) > 0,
        agent: (await ctx.db.count(agents, {})) > 0,
        knowledge: (await ctx.db.count(documents, { status: "ready" })) > 0,
      },
      counts: {
        providers: await ctx.db.count(providers, {}),
        agents: await ctx.db.count(agents, {}),
        collections: await ctx.db.count(collections, {}),
        memories: await ctx.db.count(contextItems, { owner, status: "active" }),
      },
      reuse: settings.reuse,
      onboarded: settings.onboarded,
      recent: recent.map((c: any) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, agentId: c.agentId ?? null })),
      runs: lastRuns.map((r: any) => ({ id: r.id, kind: r.kind, title: r.title, status: r.status, startedAt: r.startedAt, latencyMs: r.latencyMs ?? null })),
    };
  },
});

export const listProjects = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => (await ctx.db.find(projects, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 200 })).map((p: any) => ({ id: p.id, name: p.name, description: p.description, reuse: p.reuse, createdAt: p.createdAt })),
});

export const createProject = app.mutation({
  access: "workshop.build",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), description: s.optional(s.string({ maxLength: 2000 })), reuse: s.optional(s.boolean()) },
  handler: async (ctx, { name, description, reuse }) => {
    const id = await ctx.db.insert(projects, { name: name.trim(), description: description?.trim() ?? "", reuse: reuse ?? true, createdBy: actorOf(ctx), createdAt: ctx.now() });
    await audit(ctx, "workspace", id, "project.created", { name });
    return { id };
  },
});

/** A project's own reuse switch: off keeps its conversations from using or adding context. */
export const updateProject = app.mutation({
  access: "workshop.build",
  args: { id: s.string(), name: s.optional(s.string({ minLength: 1, maxLength: 80 })), description: s.optional(s.string({ maxLength: 2000 })), reuse: s.optional(s.boolean()) },
  handler: async (ctx, { id, name, description, reuse }) => {
    const p = await ctx.db.get(projects, id);
    if (!p) fail("NOT_FOUND", "No such project.");
    await ctx.db.patch(projects, id, { ...(name ? { name: name.trim() } : {}), ...(description !== undefined ? { description } : {}), ...(reuse !== undefined ? { reuse } : {}) });
    if (reuse !== undefined) await audit(ctx, "workspace", id, reuse ? "project.reuse_on" : "project.reuse_off", {});
  },
});

/** The workspace's audit trail (owners and admins). */
export const auditLog = app.query({
  access: "workshop.audit",
  args: { limit: s.optional(s.number({ minimum: 1, maximum: 200 })) },
  handler: async (ctx, { limit }) => {
    return trail.feed(ctx, { limit: limit ?? 100 });
  },
});
