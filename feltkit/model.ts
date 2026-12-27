/**
 * Shared rules for Workshop's functions. Not callable from a client.
 */
import { fail } from "@feltdb/feltkit";
import { conversations, preferences, projects, providers, trail } from "./app.js";

export type Actor = { id: string; type: string; name?: string };

/** The verified caller as an actor. */
export function actorOf(ctx: any): Actor {
  const p = ctx.auth.requirePrincipal();
  return { id: p.id, type: p.type === "user" ? "person" : p.type, ...(p.displayName ? { name: p.displayName } : {}) };
}

export function me(ctx: any): string {
  return ctx.auth.requirePrincipal().id;
}

/** One entry in the workspace's audit trail, in the same transaction as the change it describes. */
export async function audit(ctx: any, subject: "workspace" | "provider" | "agent" | "context" | "connection" | "workflow" | "collection" | "settings", id: string, type: string, data: Record<string, unknown> = {}) {
  await trail.record(ctx, { subject, id, type, data });
}

/** The caller's own conversation; another person's does not exist for them. */
export async function ownConversation(ctx: any, id: string) {
  const c = await ctx.db.get(conversations, id);
  if (!c || c.owner !== me(ctx)) fail("NOT_FOUND", "No such conversation.");
  return c;
}

export async function requireProject(ctx: any, id: string | undefined) {
  if (id === undefined) return null;
  const p = await ctx.db.get(projects, id);
  if (!p) fail("NOT_FOUND", "No such project.");
  return p;
}

export async function requireProvider(ctx: any, id: string) {
  const p = await ctx.db.get(providers, id);
  if (!p) fail("NOT_FOUND", "No such provider connection.");
  return p;
}

/** The caller's settings in this workspace (defaults until they change one). */
export async function settingsOf(ctx: any, owner: string) {
  const [row] = await ctx.db.find(preferences, { owner }, { limit: 1 });
  return row ?? { owner, reuse: true, onboarded: false, updatedAt: 0 };
}

/** What `ctx.model.generate({ using })` needs for a provider connection: never the key, only its reference. */
export function usingOf(provider: { provider: string; endpoint?: string; secret?: unknown }, model: string) {
  return { provider: provider.provider, model, ...(provider.endpoint ? { endpoint: provider.endpoint } : {}), ...(provider.secret ? { secret: provider.secret } : {}) };
}

/** A workspace secret's name: `<kind>.<slug>.<time>`, within ctx.secrets' rules (letters, digits, '.', '_', '-'). */
export function secretName(kind: string, name: string, now: number): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "key";
  return `${kind}.${slug}.${now.toString(36)}`;
}

/** A FeltKit error's code and message, for a run's record. */
export function errorOf(error: unknown): { code: string; message: string } {
  const e = error as { code?: string; message?: string };
  return { code: String(e?.code ?? "INTERNAL"), message: String(e?.message ?? error).slice(0, 2000) };
}
