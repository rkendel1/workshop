/**
 * Shared context: notes, research, findings, references, reports and artifacts, each with its source (a person,
 * the agent, an external reference, or starter content) and its standing (hypothesis, unverified, verified).
 * Only a person verifies; verifying records who and when. Artifacts are files (AppPort Services Files) with a
 * context record that says what they are and where they came from.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, context, workstreams } from "./app.js";
import { actorOf, remember } from "./model.js";

const Kind = s.enum(["note", "finding", "research", "reference", "report"]);

async function checkWorkstream(ctx: any, workstreamId: string | undefined) {
  if (workstreamId !== undefined && !(await ctx.db.get(workstreams, workstreamId))) fail("NOT_FOUND", "No such workstream.");
}

export const list = app.query({
  access: "crew.read",
  args: { workstreamId: s.optional(s.string()), kind: s.optional(s.enum(["note", "finding", "research", "reference", "report", "artifact"])), confidence: s.optional(s.enum(["hypothesis", "unverified", "verified"])) },
  handler: async (ctx, { workstreamId, kind, confidence }) => {
    const where = { ...(workstreamId ? { workstreamId } : {}), ...(kind ? { kind } : {}), ...(confidence ? { confidence } : {}) };
    return ctx.db.find(context, where, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 500 });
  },
});

export const search = app.query({
  access: "crew.read",
  args: { text: s.string({ minLength: 1, maxLength: 200 }) },
  returns: s.array(s.object({ id: s.string(), kind: s.string(), title: s.string(), excerpt: s.string(), source: s.string(), confidence: s.string(), workstreamId: s.optional(s.string()) })),
  capability: { name: "crew.context.search", description: "Search the workspace's context (notes, research, findings, references, reports, artifacts) by text. Each result says its source and whether it is a hypothesis, unverified, or verified." },
  handler: async (ctx, { text }) => {
    const rows = await ctx.db.search(context, { text: text.trim(), limit: 20 });
    return rows.map((c) => ({ id: c.id, kind: c.kind, title: c.title, excerpt: c.body.slice(0, 400), source: c.source, confidence: c.confidence, ...(c.workstreamId ? { workstreamId: c.workstreamId } : {}) }));
  },
});

export const get = app.query({
  access: "crew.read",
  args: { id: s.string() },
  returns: s.unknown(),
  capability: { name: "crew.context.read", description: "Read one context item in full: its text, source, standing and links." },
  handler: async (ctx, { id }) => {
    const item = await ctx.db.get(context, id);
    if (!item) fail("NOT_FOUND", "No such context item.");
    return item;
  },
});

/** Add to the workspace's context. A person's addition is "unverified" unless they mark it verified; the agent's is always unverified. */
export const record = app.mutation({
  access: "crew.contribute",
  args: {
    kind: Kind,
    title: s.string({ minLength: 1, maxLength: 160 }),
    body: s.string({ minLength: 1, maxLength: 20000 }),
    url: s.optional(s.string({ maxLength: 2000 })),
    workstreamId: s.optional(s.string()),
    threadId: s.optional(s.string()),
  },
  returns: s.object({ id: s.string() }),
  capability: { name: "crew.context.record", description: "Record a finding, research, reference, note or progress report in the workspace's shared context. Name the source URL for external information. It is stored as unverified until a person verifies it." },
  handler: async (ctx, { kind, title, body, url, workstreamId, threadId }) => {
    await checkWorkstream(ctx, workstreamId);
    const by = actorOf(ctx);
    const source = url ? "external" : by.type === "agent" ? "agent" : "person";
    const id = await ctx.db.insert(context, { kind, title: title.trim(), body: body.trim(), source, confidence: "unverified", ...(url ? { url } : {}), ...(workstreamId ? { workstreamId } : {}), ...(threadId ? { threadId } : {}), createdBy: by, createdAt: Date.now() });
    await remember(ctx, "context.recorded", { id, kind, title: title.trim(), source });
    return { id };
  },
});

/** A person marks a context item as verified evidence (or takes that back). */
export const verify = app.mutation({
  access: "crew.decide",
  args: { id: s.string(), verified: s.boolean() },
  handler: async (ctx, { id, verified }) => {
    const item = await ctx.db.get(context, id);
    if (!item) fail("NOT_FOUND", "No such context item.");
    const by = actorOf(ctx);
    if (by.type !== "person") fail("FORBIDDEN", "Only a person verifies evidence.");
    if (item.source === "starter" && verified) fail("FAILED_PRECONDITION", "Starter content is an example or a hypothesis. Record what you found, and verify that.");
    await ctx.db.patch(context, id, verified ? { confidence: "verified", verifiedBy: by, verifiedAt: Date.now() } : { confidence: "unverified", verifiedBy: undefined, verifiedAt: undefined });
    await remember(ctx, verified ? "context.verified" : "context.unverified", { id, title: item.title });
  },
});

/** Write an artifact (a document: a plan, a brief, an interview guide) as a file, with a context record for it. */
export const createArtifact = app.mutation({
  access: "crew.contribute",
  args: {
    title: s.string({ minLength: 1, maxLength: 160 }),
    filename: s.string({ minLength: 1, maxLength: 120, pattern: "^[A-Za-z0-9][A-Za-z0-9 ._-]*\\.(md|txt|csv)$" }),
    content: s.string({ minLength: 1, maxLength: 200000 }),
    summary: s.string({ minLength: 1, maxLength: 2000 }),
    workstreamId: s.optional(s.string()),
  },
  returns: s.object({ id: s.string(), fileId: s.string() }),
  capability: { name: "crew.artifacts.create", description: "Create a document artifact (Markdown, text or CSV) such as a plan, brief, guide or analysis, stored as a file in the workspace with a summary." },
  handler: async (ctx, { title, filename, content, summary, workstreamId }) => {
    await checkWorkstream(ctx, workstreamId);
    const by = actorOf(ctx);
    const type = filename.endsWith(".csv") ? "text/csv" : filename.endsWith(".md") ? "text/markdown" : "text/plain";
    const file = await ctx.services.files.upload({ name: filename, contentType: type, content, metadata: { kind: "artifact" } });
    const id = await ctx.db.insert(context, { kind: "artifact", title: title.trim(), body: summary.trim(), source: by.type === "agent" ? "agent" : "person", confidence: "unverified", fileId: file.id, ...(workstreamId ? { workstreamId } : {}), createdBy: by, createdAt: Date.now() });
    await remember(ctx, "artifact.created", { id, title: title.trim(), filename });
    return { id, fileId: file.id };
  },
});

/** A short-lived link to read an artifact's file. */
export const artifactLink = app.query({
  access: "crew.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const item = await ctx.db.get(context, id);
    if (!item?.fileId) fail("NOT_FOUND", "No such artifact.");
    return ctx.services.files.link(item.fileId, { expiresInSeconds: 600, disposition: "inline" });
  },
});
