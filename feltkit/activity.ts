/**
 * The workspace's timeline: its own history (app.auditTrail: missions, context, decisions, workstreams, the
 * agent's contributions) and its work's history (Boards: tasks created, claimed, started, completed, messages,
 * follow-ups), merged newest first. Each entry is a record FeltKit or Boards wrote when the change committed;
 * nothing here is composed after the fact.
 */
import { s } from "@feltdb/feltkit";
import { app, missions, trail } from "./app.js";
import { boards } from "./boards.js";

export const timeline = app.query({
  access: "crew.read",
  args: { limit: s.optional(s.integer({ minimum: 1, maximum: 200 })) },
  handler: async (ctx, { limit }) => {
    const [m] = await ctx.db.find(missions, {}, { limit: 1 });
    if (!m) return [];
    const take = limit ?? 60;
    const own = (await trail.history(ctx, "workspace", m.id, { limit: take })) as Array<{ type: string; actor: string; actorType: string; at: string | number; seq: number; data?: Record<string, unknown> }>;
    const work = (await boards.run(ctx, "activity", { boardId: m.boardId, limit: take })) as Array<{ id: string; type: string; at: number; actor?: { id: string; type: string; name?: string }; threadId?: string; data?: Record<string, unknown> }>;
    const entries = [
      ...own.map((e) => ({ id: `w${e.seq}`, origin: "workspace", type: e.type, at: typeof e.at === "number" ? e.at : Date.parse(e.at), actor: { id: e.actor, type: e.actorType }, data: e.data ?? {} })),
      ...work.map((e) => ({ id: `b${e.id}`, origin: "work", type: e.type, at: e.at, actor: e.actor ?? { id: "system", type: "system" }, data: { ...(e.data ?? {}), ...(e.threadId ? { threadId: e.threadId } : {}) } })),
    ];
    return entries.sort((a, b) => b.at - a.at).slice(0, take);
  },
});
