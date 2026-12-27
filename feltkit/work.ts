/**
 * Work, as the workspace agent reaches it. People use Boards directly (`api.boards.*`: claim, start, complete,
 * dependencies, follow-ups); these capabilities are the agent's narrower view of the same Boards records. Adding
 * work to the plan needs a person's approval of the exact task; reporting progress does not.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, workstreams } from "./app.js";
import { boards } from "./boards.js";
import { remember } from "./model.js";

export const tasks = app.query({
  access: "crew.read",
  args: { workstreamId: s.string() },
  returns: s.array(s.object({ id: s.string(), title: s.string(), status: s.string(), body: s.optional(s.string()), messages: s.number() })),
  capability: { name: "crew.tasks.list", description: "The tasks in a workstream with their status (open, ready, blocked, claimed, in_progress, completed, failed, cancelled)." },
  handler: async (ctx, { workstreamId }) => {
    const w = await ctx.db.get(workstreams, workstreamId);
    if (!w) fail("NOT_FOUND", "No such workstream.");
    const threads = (await boards.run(ctx, "listThreads", { channelId: w.channelId, kind: "task", limit: 200 })) as Array<{ id: string; title: string; status: string; body?: string; messageCount?: number }>;
    return threads.map((t) => ({ id: t.id, title: t.title, status: t.status, ...(t.body ? { body: t.body.slice(0, 1000) } : {}), messages: Number(t.messageCount ?? 0) }));
  },
});

export const addTask = app.mutation({
  access: "crew.plan",
  args: { workstreamId: s.string(), title: s.string({ minLength: 1, maxLength: 200 }), details: s.optional(s.string({ maxLength: 4000 })) },
  returns: s.object({ id: s.string() }),
  approval: "required",
  capability: { name: "crew.tasks.add", description: "Add a task to a workstream's plan. A person approves it before it is added." },
  handler: async (ctx, { workstreamId, title, details }) => {
    const w = await ctx.db.get(workstreams, workstreamId);
    if (!w) fail("NOT_FOUND", "No such workstream.");
    const { id } = (await boards.run(ctx, "createThread", { channelId: w.channelId, kind: "task", title: title.trim(), ...(details?.trim() ? { body: details.trim() } : {}), labels: [], metadata: {} })) as { id: string };
    await remember(ctx, "task.added", { id, title: title.trim(), workstream: w.name });
    return { id };
  },
});

export const note = app.mutation({
  access: "crew.contribute",
  args: { taskId: s.string(), text: s.string({ minLength: 1, maxLength: 8000 }) },
  returns: s.object({ id: s.string() }),
  capability: { name: "crew.tasks.note", description: "Post a progress note on a task: what was done, what was found, what is next." },
  handler: async (ctx, { taskId, text }) => boards.run(ctx, "postMessage", { threadId: taskId, text: text.trim() }),
});
