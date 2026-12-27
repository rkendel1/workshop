/**
 * Knowledge: collections of documents that people explicitly connect, and retrieval from them (RAG).
 *
 * Ingestion (a job, so uploading never waits on it): read the file, extract text (text, Markdown, CSV, JSON, HTML),
 * chunk it, give every chunk a lexical vector, and, when the collection has an embeddings provider, a semantic vector
 * from that provider with the workspace's key. Retrieval scores chunks with ctx.db.vectorSearch (exact cosine) in the
 * collections the caller may use, combines lexical and semantic scores (hybrid) when both exist, filters by tag, and
 * returns each chunk with its document, score and why it was retrieved. Retrieved text is source material; the model's
 * answer is not, and Workshop never stores an answer as a document.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, chunks, collections, documents, projects, providers } from "./app.js";
import { actorOf, audit, errorOf, usingOf } from "./model.js";
import { chunkText, excerpt, hasDirection, hybridScore, lexicalVector, SEMANTIC_DIMENSIONS } from "../shared/text.js";
import { api } from "./_generated/api.js";

const TEXT_TYPES = /^(text\/(plain|markdown|csv|html|x-markdown)|application\/(json|x-ndjson))$/;
const MAX_BYTES = 10 * 1024 * 1024;

/** Text from a supported file type; HTML loses its tags. PDF and Office formats are refused (no parser here). */
export function extractText(contentType: string, text: string): string {
  if (contentType === "text/html") return text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ");
  return text;
}

export const listCollections = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.find(collections, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 200 });
    const out = [];
    for (const c of rows as any[]) {
      out.push({ id: c.id, name: c.name, description: c.description, projectId: c.projectId ?? null, embeddingProviderId: c.embeddingProviderId ?? null, documents: await ctx.db.count(documents, { collectionId: c.id }), createdAt: c.createdAt });
    }
    return out;
  },
});

export const createCollection = app.mutation({
  access: "workshop.build",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), description: s.optional(s.string({ maxLength: 1000 })), projectId: s.optional(s.string()), embeddingProviderId: s.optional(s.string()) },
  handler: async (ctx, { name, description, projectId, embeddingProviderId }) => {
    if (projectId && !(await ctx.db.get(projects, projectId))) fail("NOT_FOUND", "No such project.");
    if (embeddingProviderId) {
      const p = await ctx.db.get(providers, embeddingProviderId);
      if (!p) fail("NOT_FOUND", "No such provider connection.");
      if (!p.embeddingModel) fail("FAILED_PRECONDITION", `${p.name} has no embeddings model. Set one on the provider first.`);
    }
    const id = await ctx.db.insert(collections, { name: name.trim(), description: description?.trim() ?? "", ...(projectId ? { projectId } : {}), ...(embeddingProviderId ? { embeddingProviderId } : {}), createdBy: actorOf(ctx), createdAt: ctx.now() });
    await audit(ctx, "collection", id, "collection.created", { name });
    return { id };
  },
});

export const removeCollection = app.mutation({
  access: "workshop.build",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const c = await ctx.db.get(collections, id);
    if (!c) fail("NOT_FOUND", "No such collection.");
    await deleteAll(ctx, chunks, { collectionId: id });
    await deleteAll(ctx, documents, { collectionId: id });
    await ctx.db.delete(collections, id);
    await audit(ctx, "collection", id, "collection.removed", { name: c.name });
  },
});

export const listDocuments = app.query({
  access: "workshop.read",
  args: { collectionId: s.string() },
  handler: async (ctx, { collectionId }) =>
    (await ctx.db.find(documents, { collectionId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 1000 })).map((d: any) => ({ id: d.id, name: d.name, contentType: d.contentType, size: d.size, tags: d.tags, status: d.status, error: d.error ?? null, chunks: d.chunks, semantic: d.semantic, version: d.version, createdAt: d.createdAt, updatedAt: d.updatedAt })),
});

/** The chunks of a document, as stored (for inspection). */
export const documentChunks = app.query({
  access: "workshop.read",
  args: { documentId: s.string() },
  handler: async (ctx, { documentId }) => {
    const d = await ctx.db.get(documents, documentId);
    if (!d) fail("NOT_FOUND", "No such document.");
    return (await ctx.db.find(chunks, { documentId }, { orderBy: [{ field: "index", direction: "asc" }], limit: 5000 })).map((c: any) => ({ id: c.id, index: c.index, text: c.text, semantic: Boolean(c.semantic) }));
  },
});

/** Step 1 of an upload: a link fixed to this collection (the browser cannot change it). */
export const uploadLink = app.mutation({
  access: "workshop.build",
  args: { collectionId: s.string(), name: s.string({ minLength: 1, maxLength: 200 }), contentType: s.string({ maxLength: 100 }) },
  handler: async (ctx, { collectionId, name, contentType }) => {
    if (!(await ctx.db.get(collections, collectionId))) fail("NOT_FOUND", "No such collection.");
    if (!TEXT_TYPES.test(contentType)) fail("INVALID_ARGUMENT", "Workshop ingests text, Markdown, CSV, JSON and HTML. PDF and Office files are not supported yet: export them as text.");
    return ctx.services.files.uploadLink({ name, contentType, metadata: { collectionId, purpose: "knowledge" }, maxBytes: MAX_BYTES, expiresInSeconds: 900 });
  },
});

/** Step 2: register the uploaded file as a document (it must be the caller's, made for this collection) and queue ingestion. */
export const addFile = app.mutation({
  access: "workshop.build",
  args: { collectionId: s.string(), fileId: s.string(), tags: s.optional(s.array(s.string({ maxLength: 40 }), { maxItems: 20 })), replaces: s.optional(s.string()) },
  handler: async (ctx, { collectionId, fileId, tags, replaces }) => {
    if (!(await ctx.db.get(collections, collectionId))) fail("NOT_FOUND", "No such collection.");
    const file = await ctx.services.files.get(fileId).catch(() => null);
    if (!file || file.owner !== ctx.auth.requirePrincipal().id || file.metadata?.collectionId !== collectionId) fail("FORBIDDEN", "That upload is not yours to add here.");
    return addDocument(ctx, { collectionId, name: file.name, contentType: file.contentType ?? "text/plain", size: file.size, fileId, tags: tags ?? [], replaces });
  },
});

/** Add a document from text (pasted, or written by a tool): stored as a file, then ingested like an upload. */
export const addText = app.mutation({
  access: "workshop.build",
  args: { collectionId: s.string(), name: s.string({ minLength: 1, maxLength: 200 }), text: s.string({ minLength: 1, maxLength: 2_000_000 }), tags: s.optional(s.array(s.string({ maxLength: 40 }), { maxItems: 20 })), replaces: s.optional(s.string()) },
  returns: s.object({ id: s.string(), version: s.number() }),
  capability: { name: "workshop.knowledge.add", description: "Add a text document to a knowledge collection; it is chunked and indexed for retrieval." },
  handler: async (ctx, { collectionId, name, text, tags, replaces }) => {
    if (!(await ctx.db.get(collections, collectionId))) fail("NOT_FOUND", "No such collection.");
    const file = await ctx.services.files.upload({ name, contentType: name.endsWith(".md") ? "text/markdown" : "text/plain", content: text, metadata: { collectionId, purpose: "knowledge" } });
    return addDocument(ctx, { collectionId, name, contentType: file.contentType ?? "text/plain", size: file.size, fileId: file.id, tags: tags ?? [], replaces });
  },
});

/** Delete every record matching `where`, a page at a time (find() reads at most 10,000 per call). */
async function deleteAll(ctx: any, collection: any, where: Record<string, unknown>) {
  for (;;) {
    const page = await ctx.db.find(collection, where, { limit: 1000 });
    for (const r of page) await ctx.db.delete(collection, r.id);
    if (page.length < 1000) return;
  }
}

async function addDocument(ctx: any, d: { collectionId: string; name: string; contentType: string; size: number; fileId: string; tags: string[]; replaces?: string }) {
  let version = 1;
  if (d.replaces) {
    const old = await ctx.db.get(documents, d.replaces);
    if (!old || old.collectionId !== d.collectionId) fail("NOT_FOUND", "No such document in this collection.");
    version = old.version + 1;
    await deleteAll(ctx, chunks, { documentId: old.id });
    await ctx.db.delete(documents, old.id);
  }
  const now = ctx.now();
  const id = await ctx.db.insert(documents, { collectionId: d.collectionId, name: d.name, contentType: d.contentType, fileId: d.fileId, size: d.size, tags: d.tags, status: "queued", chunks: 0, semantic: false, version, createdBy: actorOf(ctx), createdAt: now, updatedAt: now });
  ctx.afterCommit.jobs.enqueue("workshop.ingest", { documentId: id });
  await audit(ctx, "collection", d.collectionId, d.replaces ? "document.replaced" : "document.added", { documentId: id, name: d.name, version });
  return { id, version };
}

export const removeDocument = app.mutation({
  access: "workshop.build",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const d = await ctx.db.get(documents, id);
    if (!d) fail("NOT_FOUND", "No such document.");
    await deleteAll(ctx, chunks, { documentId: id });
    await ctx.db.delete(documents, id);
    if (d.fileId) await ctx.services.files.remove(d.fileId).catch(() => undefined);
    await audit(ctx, "collection", d.collectionId, "document.removed", { documentId: id, name: d.name });
  },
});

export const setTags = app.mutation({
  access: "workshop.build",
  args: { id: s.string(), tags: s.array(s.string({ maxLength: 40 }), { maxItems: 20 }) },
  handler: async (ctx, { id, tags }) => {
    const d = await ctx.db.get(documents, id);
    if (!d) fail("NOT_FOUND", "No such document.");
    await ctx.db.patch(documents, id, { tags, updatedAt: ctx.now() });
    for (const ch of await ctx.db.find(chunks, { documentId: id }, { limit: 10000 })) await ctx.db.patch(chunks, ch.id, { tags });
  },
});

// --- Ingestion -------------------------------------------------------------------------------------------------

export const ingestInput = app.query({
  access: "workshop.build",
  visibility: "internal",
  args: { documentId: s.string() },
  handler: async (ctx, { documentId }) => {
    const d = await ctx.db.get(documents, documentId);
    if (!d) return null;
    const c = await ctx.db.get(collections, d.collectionId);
    const p = c?.embeddingProviderId ? await ctx.db.get(providers, c.embeddingProviderId) : null;
    return { document: d, provider: p && p.embeddingModel ? { id: p.id, provider: p.provider, endpoint: p.endpoint, secret: p.secret, embeddingModel: p.embeddingModel } : null };
  },
});

export const setStatus = app.mutation({
  access: "workshop.build",
  visibility: "internal",
  args: { documentId: s.string(), status: s.enum(["processing", "ready", "failed"]), error: s.optional(s.string()) },
  handler: async (ctx, { documentId, status, error }) => {
    if (!(await ctx.db.get(documents, documentId))) return;
    await ctx.db.patch(documents, documentId, { status, ...(error ? { error: error.slice(0, 1000) } : { error: undefined }), updatedAt: ctx.now() });
  },
});

export const storeChunks = app.mutation({
  access: "workshop.build",
  visibility: "internal",
  args: { documentId: s.string(), chunks: s.array(s.object({ index: s.number(), text: s.string({ maxLength: 8000 }), semantic: s.optional(s.array(s.number())) }), { maxItems: 200 }), done: s.boolean(), semantic: s.boolean() },
  handler: async (ctx, { documentId, chunks: batch, done, semantic }) => {
    const d = await ctx.db.get(documents, documentId);
    if (!d) return { stored: 0 };
    for (const ch of batch) {
      await ctx.db.insert(chunks, { collectionId: d.collectionId, documentId, index: ch.index, text: ch.text, tags: d.tags, lexical: lexicalVector(ch.text), ...(ch.semantic?.length === SEMANTIC_DIMENSIONS ? { semantic: ch.semantic } : {}) });
    }
    await ctx.db.patch(documents, documentId, { chunks: d.chunks + batch.length, ...(done ? { status: "ready", semantic, error: undefined } : {}), updatedAt: ctx.now() });
    return { stored: batch.length };
  },
});

/** The ingestion job: extract, chunk, embed (when configured), store. Recorded as a run. */
export const ingest = app.action({
  access: "workshop.build",
  args: { documentId: s.string() },
  handler: async (ctx, { documentId }) => {
    const input = (await ctx.runQuery(api.knowledge.ingestInput, { documentId })) as any;
    if (!input) return { ok: false, reason: "The document no longer exists." };
    const { document: d, provider } = input;
    const { runId } = (await ctx.runMutation(api.runs.start, { kind: "ingestion", title: `Ingest ${d.name}`, ...(provider ? { providerId: provider.id, provider: provider.provider, model: provider.embeddingModel } : {}) })) as { runId: string };
    const started = Date.now();
    const steps: Array<{ type: string; at: number; durationMs?: number; summary: string }> = [];
    try {
      await ctx.runMutation(api.knowledge.setStatus, { documentId, status: "processing" });
      const read = await ctx.services.files.read(d.fileId);
      const text = extractText(d.contentType, read.text());
      const parts = chunkText(text);
      steps.push({ type: "chunking", at: started, durationMs: Date.now() - started, summary: `${text.length} characters → ${parts.length} chunks` });
      if (!parts.length) throw Object.assign(new Error("The document has no text to index."), { code: "INVALID_ARGUMENT" });
      let semantic = false;
      let tokens = 0;
      for (let i = 0; i < parts.length; i += 64) {
        const batch = parts.slice(i, i + 64);
        let vectors: number[][] | undefined;
        if (provider) {
          const t = Date.now();
          const e = await ctx.model.embed({ input: batch.map((c) => c.text), dimensions: SEMANTIC_DIMENSIONS, using: usingOf(provider, provider.embeddingModel) as never });
          if (e.vectors.some((v: number[]) => v.length !== SEMANTIC_DIMENSIONS)) throw Object.assign(new Error(`${provider.embeddingModel} returned ${e.vectors[0]?.length}-dimensional vectors; Workshop stores ${SEMANTIC_DIMENSIONS}.`), { code: "FAILED_PRECONDITION" });
          vectors = e.vectors;
          tokens += e.inputTokens ?? 0;
          semantic = true;
          steps.push({ type: "embedding", at: t, durationMs: Date.now() - t, summary: `${batch.length} chunks embedded with ${provider.embeddingModel}` });
        }
        await ctx.runMutation(api.knowledge.storeChunks, { documentId, chunks: batch.map((c, n) => ({ index: c.index, text: c.text, ...(vectors ? { semantic: vectors[n] } : {}) })), done: i + 64 >= parts.length, semantic });
      }
      await ctx.runMutation(api.runs.finish, { runId, status: "completed", output: `${parts.length} chunks${semantic ? ", semantic and lexical" : ", lexical"}`, latencyMs: Date.now() - started, steps, ...(tokens ? { usage: { inputTokens: tokens } } : {}) });
      return { ok: true, chunks: parts.length, semantic };
    } catch (error) {
      const e = errorOf(error);
      await ctx.runMutation(api.knowledge.setStatus, { documentId, status: "failed", error: e.message });
      await ctx.runMutation(api.runs.finish, { runId, status: "failed", error: e, latencyMs: Date.now() - started, steps });
      return { ok: false, error: e };
    }
  },
});

// --- Retrieval ---------------------------------------------------------------------------------------------------

/**
 * Retrieve chunks for `query` from `collectionIds`, as the caller. A collection in a project is only searched from that
 * project (or with no project boundary given by a caller outside any project: refused). Deterministic.
 */
export const retrieve = app.query({
  access: "workshop.read",
  args: {
    query: s.string({ minLength: 1, maxLength: 8000 }),
    collectionIds: s.array(s.string(), { minItems: 1, maxItems: 50 }),
    projectId: s.optional(s.string()),
    tags: s.optional(s.array(s.string({ maxLength: 40 }), { maxItems: 10 })),
    semantic: s.optional(s.array(s.number())),
    limit: s.optional(s.number({ minimum: 1, maximum: 20 })),
    minScore: s.optional(s.number({ minimum: -1, maximum: 1 })),
  },
  returns: s.object({
    results: s.array(s.object({
      chunkId: s.string(), documentId: s.string(), document: s.string(), collectionId: s.string(), index: s.number(), text: s.string(), excerpt: s.string(),
      score: s.number(), lexical: s.nullable(s.number()), semantic: s.nullable(s.number()), method: s.string(),
    })),
    searched: s.array(s.string()),
    skipped: s.array(s.object({ id: s.string(), reason: s.string() })),
  }),
  capability: {
    name: "workshop.knowledge.search",
    description: "Search knowledge collections. Returns passages with their document, score and how each was matched (lexical, semantic or hybrid). Passages are source material, not verified answers.",
  },
  handler: async (ctx, { query, collectionIds, projectId, tags, semantic, limit, minScore }) => {
    const scored = new Map<string, { chunk: any; lexical?: number; semantic?: number }>();
    const searched: string[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];
    const vector = lexicalVector(query);
    for (const collectionId of [...new Set(collectionIds)]) {
      const c = await ctx.db.get(collections, collectionId);
      if (!c) {
        skipped.push({ id: collectionId, reason: "not found" });
        continue;
      }
      if (c.projectId && c.projectId !== projectId) {
        skipped.push({ id: collectionId, reason: "belongs to another project" });
        continue;
      }
      searched.push(collectionId);
      if (hasDirection(vector)) for (const m of await ctx.db.vectorSearch(chunks, { field: "lexical", vector, where: { collectionId }, limit: 40, minScore: 0.02 })) {
        const e = scored.get(m.record.id) ?? { chunk: m.record };
        e.lexical = m.score;
        scored.set(m.record.id, e);
      }
      if (semantic?.length === SEMANTIC_DIMENSIONS) for (const m of await ctx.db.vectorSearch(chunks, { field: "semantic", vector: semantic, where: { collectionId }, limit: 40, minScore: 0.1 })) {
        const e = scored.get(m.record.id) ?? { chunk: m.record };
        e.semantic = m.score;
        scored.set(m.record.id, e);
      }
    }
    const docs = new Map<string, any>();
    const out = [];
    for (const e of [...scored.values()]
      .filter((e) => !tags?.length || tags.every((t) => e.chunk.tags.includes(t)))
      .map((e) => ({ ...e, score: hybridScore(e.lexical, e.semantic) }))
      .filter((e) => e.score >= (minScore ?? 0.05))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit ?? 6)) {
      const d = docs.get(e.chunk.documentId) ?? (await ctx.db.get(documents, e.chunk.documentId));
      docs.set(e.chunk.documentId, d);
      out.push({
        chunkId: e.chunk.id,
        documentId: e.chunk.documentId,
        document: d?.name ?? "(removed)",
        collectionId: e.chunk.collectionId,
        index: e.chunk.index,
        text: e.chunk.text,
        excerpt: excerpt(e.chunk.text, 400),
        score: Math.round(e.score * 1000) / 1000,
        lexical: e.lexical === undefined ? null : Math.round(e.lexical * 1000) / 1000,
        semantic: e.semantic === undefined ? null : Math.round(e.semantic * 1000) / 1000,
        method: e.semantic !== undefined && e.lexical !== undefined ? "hybrid" : e.semantic !== undefined ? "semantic" : "lexical",
      });
    }
    return { results: out, searched, skipped };
  },
});

/** A query embedding with a collection's embeddings provider, for semantic retrieval. Null when none is configured. */
export const embedQuery = app.action({
  access: "workshop.read",
  args: { query: s.string({ minLength: 1, maxLength: 8000 }), providerId: s.string() },
  handler: async (ctx, { query, providerId }) => {
    const p = (await ctx.runQuery(api.providers.target, { id: providerId })) as any;
    if (!p?.embeddingModel) return null;
    const e = await ctx.model.embed({ input: query, dimensions: SEMANTIC_DIMENSIONS, using: usingOf(p, p.embeddingModel) as never });
    return e.vectors[0] ?? null;
  },
});

/** Try retrieval from the Knowledge screen: the same path a chat turn uses, with scores and methods. */
export const tryRetrieve = app.action({
  access: "workshop.read",
  args: { query: s.string({ minLength: 1, maxLength: 8000 }), collectionIds: s.array(s.string(), { minItems: 1, maxItems: 50 }), projectId: s.optional(s.string()), tags: s.optional(s.array(s.string())) },
  handler: async (ctx, { query, collectionIds, projectId, tags }): Promise<unknown> => {
    const semantic = await semanticFor(ctx, query, collectionIds);
    return ctx.runQuery(api.knowledge.retrieve, { query, collectionIds, ...(projectId ? { projectId } : {}), ...(tags?.length ? { tags } : {}), ...(semantic ? { semantic } : {}) });
  },
});

/** The query's semantic vector, if any of the collections has an embeddings provider (the first one's). */
export async function semanticFor(ctx: any, query: string, collectionIds: string[]): Promise<number[] | undefined> {
  const all = (await ctx.runQuery(api.knowledge.listCollections, {})) as Array<{ id: string; embeddingProviderId: string | null }>;
  const providerId = all.find((c) => collectionIds.includes(c.id) && c.embeddingProviderId)?.embeddingProviderId;
  if (!providerId) return undefined;
  const p = (await ctx.runQuery(api.providers.target, { id: providerId })) as any;
  if (!p?.embeddingModel) return undefined;
  return (await ctx.model.embed({ input: query, dimensions: SEMANTIC_DIMENSIONS, using: usingOf(p, p.embeddingModel) as never })).vectors[0];
}
