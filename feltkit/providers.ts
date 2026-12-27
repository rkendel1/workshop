/**
 * Model providers the workspace connects with its own keys.
 *
 * The key goes to the workspace's custody (ctx.secrets: sealed, versioned, audited, revocable, bound to this
 * workspace) in the same call that records the connection; Workshop keeps only its reference. A client never receives
 * a key: not on connect, not on list, not in an error. Testing a connection asks the provider for its models with the
 * key, through FeltKit (`ctx.model.models`), and records what it said.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, providers } from "./app.js";
import { actorOf, audit, errorOf, requireProvider, secretName, usingOf } from "./model.js";
import { api } from "./_generated/api.js";

const view = (p: any) => ({
  id: p.id,
  name: p.name,
  provider: p.provider,
  endpoint: p.endpoint ?? null,
  hasKey: Boolean(p.secret),
  chatModel: p.chatModel ?? null,
  embeddingModel: p.embeddingModel ?? null,
  models: p.models,
  status: p.status,
  lastCheckedAt: p.lastCheckedAt ?? null,
  lastError: p.lastError ?? null,
  createdAt: p.createdAt,
});

/**
 * The providers Workshop can connect: AppPort Services' Intelligence catalog (protocol, endpoint, key rules), asked of
 * the runtime (ctx.model.catalog()), which on AppBoundry is the host: the application bundles no provider internals.
 */
export const catalog = app.action({
  access: "workshop.read",
  args: {},
  handler: async (ctx) =>
    (await ctx.model.catalog()).map((p) => ({
      id: p.id,
      name: p.displayName,
      protocol: p.protocol,
      endpoint: p.endpoints[0]?.url ?? null,
      customEndpoint: p.customEndpoint,
      credential: p.credential,
      chat: p.modalities.includes("chat"),
      embeddings: p.modalities.includes("embeddings"),
      suggested: p.models.map((m) => m.id),
    })),
});

export const list = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => (await ctx.db.find(providers, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 100 })).map(view),
});

/** For server code only (actions resolve `using` from it). Returns the key's reference, never the key. */
export const target = app.query({
  access: "workshop.chat",
  visibility: "internal",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const p = await requireProvider(ctx, id);
    return { id: p.id, name: p.name, provider: p.provider, endpoint: p.endpoint, secret: p.secret, chatModel: p.chatModel, embeddingModel: p.embeddingModel };
  },
});

const ConnectArgs = {
  name: s.string({ minLength: 1, maxLength: 80 }),
  provider: s.string({ maxLength: 40 }),
  endpoint: s.optional(s.string({ maxLength: 500 })),
  apiKey: s.optional(s.string({ minLength: 1, maxLength: 4000 })),
  chatModel: s.optional(s.string({ maxLength: 200 })),
  embeddingModel: s.optional(s.string({ maxLength: 200 })),
};

/** Connect a provider: checked against the catalog, then recorded with its key in custody. */
export const connect = app.action({
  access: "workshop.providers",
  args: ConnectArgs,
  handler: async (ctx, args): Promise<{ id: string }> => {
    const entry = (await ctx.model.catalog()).find((p) => p.id === args.provider);
    if (!entry) fail("INVALID_ARGUMENT", `Workshop cannot connect "${args.provider}".`);
    if (entry!.credential === "required" && !args.apiKey) fail("INVALID_ARGUMENT", `${entry!.displayName} needs an API key.`);
    if (args.endpoint && !entry!.customEndpoint) fail("INVALID_ARGUMENT", `${entry!.displayName} is reached at its own endpoint.`);
    if (!args.endpoint && !entry!.endpoints.length) fail("INVALID_ARGUMENT", `${entry!.displayName} needs the endpoint of your server.`);
    if (args.embeddingModel && !entry!.modalities.includes("embeddings")) fail("INVALID_ARGUMENT", `${entry!.displayName} offers no embeddings.`);
    return (await ctx.runMutation(api.providers.record, args)) as { id: string };
  },
});

export const record = app.mutation({
  access: "workshop.providers",
  visibility: "internal",
  args: ConnectArgs,
  handler: async (ctx, { name, provider, endpoint, apiKey, chatModel, embeddingModel }) => {
    const by = actorOf(ctx);
    // The key goes to custody first (it commits on its own); the record keeps its reference.
    const secret = apiKey ? (await ctx.secrets.register({ name: secretName("provider", name, ctx.now()), value: apiKey, provider, kind: "api-key" })).reference : undefined;
    const id = await ctx.db.insert(providers, {
      name: name.trim(),
      provider,
      ...(endpoint ? { endpoint: endpoint.trim() } : {}),
      ...(secret ? { secret: { secretId: secret.secretId, tenantId: secret.tenantId, ...(secret.provider ? { provider: secret.provider } : {}), ...(secret.kind ? { kind: secret.kind } : {}) } } : {}),
      ...(chatModel ? { chatModel } : {}),
      ...(embeddingModel ? { embeddingModel } : {}),
      models: [],
      status: "untested",
      createdBy: by,
      createdAt: ctx.now(),
    });
    await audit(ctx, "provider", id, "provider.connected", { name: name.trim(), provider, withKey: Boolean(secret) });
    return { id };
  },
});

export const update = app.mutation({
  access: "workshop.providers",
  args: { id: s.string(), name: s.optional(s.string({ minLength: 1, maxLength: 80 })), chatModel: s.optional(s.string({ maxLength: 200 })), embeddingModel: s.optional(s.string({ maxLength: 200 })) },
  handler: async (ctx, { id, name, chatModel, embeddingModel }) => {
    const p = await requireProvider(ctx, id);
    await ctx.db.patch(providers, id, { ...(name ? { name: name.trim() } : {}), ...(chatModel !== undefined ? { chatModel: chatModel || undefined } : {}), ...(embeddingModel !== undefined ? { embeddingModel: embeddingModel || undefined } : {}) });
    await audit(ctx, "provider", id, "provider.updated", { name: name ?? p.name, chatModel, embeddingModel });
  },
});

/** Replace the key: a new version in custody; the previous one is retired (its material erased). */
export const rotateKey = app.mutation({
  access: "workshop.providers",
  args: { id: s.string(), apiKey: s.string({ minLength: 1, maxLength: 4000 }) },
  handler: async (ctx, { id, apiKey }) => {
    const p = await requireProvider(ctx, id);
    if (!p.secret) fail("FAILED_PRECONDITION", "This connection has no key to replace.");
    await ctx.secrets.rotate(p.secret.secretId, apiKey);
    await ctx.db.patch(providers, id, { status: "untested", lastError: undefined });
    await audit(ctx, "provider", id, "provider.key_rotated", {});
  },
});

/** Disconnect: the key is revoked (every version erased) and the connection removed. */
export const remove = app.mutation({
  access: "workshop.providers",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const p = await requireProvider(ctx, id);
    if (p.secret) await ctx.secrets.revoke(p.secret.secretId).catch((e: any) => (e?.code === "NOT_FOUND" ? undefined : Promise.reject(e)));
    await ctx.db.delete(providers, id);
    await audit(ctx, "provider", id, "provider.removed", { name: p.name });
  },
});

export const recordCheck = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { id: s.string(), ok: s.boolean(), models: s.array(s.string()), error: s.optional(s.string()) },
  handler: async (ctx, { id, ok, models, error }) => {
    await requireProvider(ctx, id);
    await ctx.db.patch(providers, id, { status: ok ? "ok" : "failed", lastCheckedAt: ctx.now(), ...(ok ? { models: models.slice(0, 500), lastError: undefined } : { lastError: (error ?? "").slice(0, 1000) }) });
  },
});

/**
 * Test a connection: ask the provider for its models with the workspace's key. A provider without a model list
 * (some local servers) is checked with a one-word generation instead.
 */
export const test = app.action({
  access: "workshop.chat",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const p = (await ctx.runQuery(api.providers.target, { id })) as any;
    const started = Date.now();
    try {
      let models: string[] = [];
      try {
        models = (await ctx.model.models({ provider: p.provider, ...(p.endpoint ? { endpoint: p.endpoint } : {}), ...(p.secret ? { secret: p.secret } : {}) })).map((m: { id: string }) => m.id);
      } catch (error) {
        const problem = (error as { details?: { problem?: string } }).details?.problem;
        if (problem === "credential_refused" || problem === "credential_missing" || !p.chatModel) throw error;
        await ctx.model.generate({ messages: [{ role: "user", content: "Reply with: ok" }], maxTokens: 5, stream: false, using: usingOf(p, p.chatModel) as never });
      }
      await ctx.runMutation(api.providers.recordCheck, { id, ok: true, models });
      return { ok: true, models, latencyMs: Date.now() - started };
    } catch (error) {
      const e = errorOf(error);
      await ctx.runMutation(api.providers.recordCheck, { id, ok: false, models: [], error: e.message });
      return { ok: false, error: e, latencyMs: Date.now() - started };
    }
  },
});
