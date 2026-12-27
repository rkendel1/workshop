/**
 * Tool connections: MCP servers (Streamable HTTP) whose tools agents may use.
 *
 * Boundaries:
 *   - Registering a connection, and its credential, is an owner's or admin's (`workshop.connections`). A credential
 *     is kept in the workspace's custody (ctx.secrets) and sent only as the connection's Authorization header.
 *   - Every request goes through FeltKit's egress policy (ctx.fetch): private networks are refused outside development.
 *   - An agent offers a connection's tool to its model only if the agent lists it; a tool call runs without a person
 *     only if the agent lists it in `autoApprove`. Otherwise it waits for the person's approval in the conversation.
 *   - Every call is logged on its run (tool, input, output, duration, who approved).
 */
import { fail, s } from "@feltdb/feltkit";
import { app, connections } from "./app.js";
import { actorOf, audit, errorOf, secretName } from "./model.js";
import { McpClient } from "../shared/mcp.js";
import { api } from "./_generated/api.js";

const view = (c: any) => ({ id: c.id, name: c.name, kind: c.kind, url: c.url, hasKey: Boolean(c.secret), tools: c.tools.map((t: any) => ({ name: t.name, description: t.description, readOnly: t.readOnly })), status: c.status, lastCheckedAt: c.lastCheckedAt ?? null, lastError: c.lastError ?? null, enabled: c.enabled, createdAt: c.createdAt });

export const list = app.query({
  access: "workshop.read",
  args: {},
  handler: async (ctx) => (await ctx.db.find(connections, {}, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 100 })).map(view),
});

/** Internal: a connection with its key's reference and tools' schemas, for server code. */
export const target = app.query({
  access: "workshop.chat",
  visibility: "internal",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const c = await ctx.db.get(connections, id);
    if (!c) fail("NOT_FOUND", "No such connection.");
    return c;
  },
});

export const add = app.mutation({
  access: "workshop.connections",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), url: s.string({ minLength: 8, maxLength: 500 }), token: s.optional(s.string({ minLength: 1, maxLength: 4000 })) },
  handler: async (ctx, { name, url, token }) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      fail("INVALID_ARGUMENT", "The MCP server's address must be an absolute URL.");
    }
    if (parsed!.protocol !== "https:" && parsed!.protocol !== "http:") fail("INVALID_ARGUMENT", "The MCP server's address must be http(s).");
    if (parsed!.username || parsed!.password) fail("INVALID_ARGUMENT", "Put the credential in the token field, not the address.");
    // The token may be sent only to this server's origin (its audience), by FeltKit's runtime or AppBoundry's host.
    const secret = token ? (await ctx.secrets.register({ name: secretName("connection", name, ctx.now()), value: token, kind: "bearer-token", audience: parsed!.origin })).reference : undefined;
    const id = await ctx.db.insert(connections, { name: name.trim(), kind: "mcp", url: url.trim(), ...(secret ? { secret: { secretId: secret.secretId, tenantId: secret.tenantId, ...(secret.kind ? { kind: secret.kind } : {}) } } : {}), tools: [], status: "untested", enabled: true, createdBy: actorOf(ctx), createdAt: ctx.now() });
    await audit(ctx, "connection", id, "connection.added", { name, url });
    return { id };
  },
});

export const setEnabled = app.mutation({
  access: "workshop.connections",
  args: { id: s.string(), enabled: s.boolean() },
  handler: async (ctx, { id, enabled }) => {
    if (!(await ctx.db.get(connections, id))) fail("NOT_FOUND", "No such connection.");
    await ctx.db.patch(connections, id, { enabled });
    await audit(ctx, "connection", id, enabled ? "connection.enabled" : "connection.disabled", {});
  },
});

export const remove = app.mutation({
  access: "workshop.connections",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const c = await ctx.db.get(connections, id);
    if (!c) fail("NOT_FOUND", "No such connection.");
    if (c.secret) await ctx.secrets.revoke(c.secret.secretId).catch(() => undefined);
    await ctx.db.delete(connections, id);
    await audit(ctx, "connection", id, "connection.removed", { name: c.name });
  },
});

export const recordCheck = app.mutation({
  access: "workshop.chat",
  visibility: "internal",
  args: { id: s.string(), ok: s.boolean(), tools: s.array(s.object({ name: s.string(), description: s.string(), inputSchema: s.unknown(), readOnly: s.boolean() })), error: s.optional(s.string()) },
  handler: async (ctx, { id, ok, tools, error }) => {
    if (!(await ctx.db.get(connections, id))) return;
    await ctx.db.patch(connections, id, { status: ok ? "ok" : "failed", lastCheckedAt: ctx.now(), ...(ok ? { tools: tools.slice(0, 200), lastError: undefined } : { lastError: (error ?? "").slice(0, 1000) }) });
  },
});

/**
 * A client for a connection. Its token is named by reference on each request (`ctx.fetch(url, { credential })`): the
 * runtime (or, in an AppBoundry artifact, the host) attaches it, only to the connection's own origin. The application
 * never holds the value.
 */
export async function withClient<T>(ctx: any, c: any, use: (client: McpClient) => Promise<T>): Promise<T> {
  const fetch = (url: string, init: any) => ctx.fetch(url, { ...init, ...(c.secret ? { credential: { secret: c.secret } } : {}) });
  return use(new McpClient(c.url, fetch));
}

/** Check a connection's health and discover its tools. */
export const test = app.action({
  access: "workshop.chat",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const c = (await ctx.runQuery(api.connections.target, { id })) as any;
    const started = Date.now();
    try {
      const { server, tools } = await withClient(ctx, c, async (client) => ({ server: await client.initialize(), tools: await client.listTools() }));
      await ctx.runMutation(api.connections.recordCheck, { id, ok: true, tools });
      return { ok: true, server, tools: tools.map((t) => t.name), latencyMs: Date.now() - started };
    } catch (error) {
      const e = errorOf(error);
      await ctx.runMutation(api.connections.recordCheck, { id, ok: false, tools: [], error: e.message });
      return { ok: false, error: e, latencyMs: Date.now() - started };
    }
  },
});

/** Run one tool of a connection (a person's approval, or an agent's auto-approved call). Recorded on a run. */
export async function callConnectionTool(ctx: any, connectionId: string, tool: string, input: Record<string, unknown>) {
  const c = (await ctx.runQuery(api.connections.target, { id: connectionId })) as any;
  if (!c.enabled) fail("FAILED_PRECONDITION", `${c.name} is disabled.`);
  if (!c.tools.some((t: any) => t.name === tool)) fail("NOT_FOUND", `${c.name} has no tool "${tool}". Test the connection to refresh its tools.`);
  const started = Date.now();
  const out = await withClient(ctx, c, async (client) => {
    await client.initialize();
    return client.callTool(tool, input);
  });
  return { ...out, durationMs: Date.now() - started, connection: c.name };
}
