/**
 * Workshop: an AI workspace. People connect their own model providers, build and connect agents, give them knowledge
 * and tools, and keep the context that carries from one conversation to the next, with every execution inspectable.
 *
 * Where each piece lives (and which layer owns it):
 *   - Accounts, sign-in, workspaces, members, roles      FeltKit auth (auth.tenant): a workspace is the isolation unit
 *   - Provider keys                                      FeltKit workspace custody (ctx.secrets): never in FeltDB
 *   - Generation, streaming, tool proposals, approvals   FeltKit ctx.model (with `using`: the workspace's own provider)
 *                                                        and ctx.agent (proposals run through AppPort, as the caller)
 *   - Vector retrieval                                   FeltKit ctx.db.vectorSearch (exact cosine over FeltDB records)
 *   - Workflows                                          FeltKit Graphs (durable runs, approvals, history)
 *   - Background work                                    AppPort Services jobs
 *   - Discoverable interface for people, agents, tools   AppPort: every capability below, also on /appport and /mcp
 *   - Application records                                this file's collections, all per workspace
 */
import { feltkit, s } from "@feltdb/feltkit";
import { LEXICAL_DIMENSIONS, SEMANTIC_DIMENSIONS } from "../shared/text.js";

const env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const MAIL = Boolean(env.MAILPORT_URL) || env.NODE_ENV !== "production";

/** What a member does: chat, build agents, knowledge, workflows and evaluations, and use the workspace's keys. */
const MEMBER = [
  "workshop.read", "workshop.chat", "workshop.build",
  "secrets.read", "secrets.use", "feltkit.agent.read", "feltkit.agent.write",
  "files.*", "notifications.*", "jobs.create", "jobs.execute",
  "graphs.read", "graphs.write", "graphs.publish", "graphs.deploy", "graphs.run", "graphs.approve",
];

export const app = feltkit({
  name: "workshop",
  description: "An AI workspace: your providers, agents, knowledge, context, tools, workflows and runs in one place.",
  roles: {
    person: [],
    operator: ["configuration.*", "credential.*", "intelligence.*", "apikeys.*", "webhooks.*", "jobs.*", "schedules.*", "files.read", "notifications.read", "feltkit.operations.*"],
    // Workspace roles, highest first. Owners and admins manage the workspace's keys, connections and shared context.
    owner: [...MEMBER, "workshop.*", "secrets.*", "tenant.*", "graphs.*", "configuration.read"],
    admin: [...MEMBER, "workshop.*", "secrets.*", "tenant.members.manage", "graphs.*", "configuration.read"],
    member: [...MEMBER, "configuration.read"],
    viewer: ["workshop.read", "secrets.read", "feltkit.agent.read", "files.read", "graphs.read", "configuration.read"],
  },
  auth: {
    accounts: { roles: ["person"], ...(MAIL ? { magicLink: true, email: { from: env.WORKSHOP_MAIL_FROM ?? "workshop@example.com" } } : {}) },
    providers: { github: { broker: true }, google: { broker: true } },
    tenant: { name: "workspace", roles: ["owner", "admin", "member", "viewer"], create: "anyone", invitations: { ttlMs: 7 * 24 * 3_600_000 } },
  },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["person", "operator"] },
      { id: "lin", name: "Lin Chen", roles: ["person"] },
    ],
  },
  // In an AppBoundry artifact, ctx.fetch (MCP connections) reaches only origins the deployment's operator grants.
  egress: { development: "loopback", artifact: "granted-origins" },
  agent: { generationTimeoutMs: 180_000 },
  services: {
    files: { maxBytes: 10 * 1024 * 1024 },
    notifications: { types: ["workshop.approval", "workshop.run"] },
    jobs: {
      handlers: {
        "workshop.ingest": "knowledge:ingest",
        "workshop.extract": "context:extract",
        "workshop.schedule": "workflows:scheduledJob",
        "graphs.step": "graphs:step",
        "graphs.effect": "graphs:performEffect",
      },
    },
  },
});

const actor = s.object({ id: s.string(), type: s.string(), name: s.optional(s.string()) });
const secretRef = s.object({ secretId: s.string(), tenantId: s.string(), provider: s.optional(s.string()), kind: s.optional(s.string()) });
const usage = s.object({ inputTokens: s.optional(s.number()), outputTokens: s.optional(s.number()), cost: s.optional(s.number()) });

/** A model provider the workspace connected with its own key (the key is in ctx.secrets; here only its reference). */
export const providers = app.collection(
  "providers",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    provider: s.string({ maxLength: 40 }),
    endpoint: s.optional(s.string({ maxLength: 500 })),
    secret: s.optional(secretRef),
    chatModel: s.optional(s.string({ maxLength: 200 })),
    embeddingModel: s.optional(s.string({ maxLength: 200 })),
    models: s.array(s.string({ maxLength: 200 }), { maxItems: 500 }),
    status: s.enum(["untested", "ok", "failed"]),
    lastCheckedAt: s.optional(s.number()),
    lastError: s.optional(s.string({ maxLength: 1000 })),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true },
);

/** A project: a boundary for conversations, agents, knowledge and the context they may share. */
export const projects = app.collection(
  "projects",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    description: s.string({ maxLength: 2000 }),
    /** Whether context from this project's conversations may be reused at all (inside the project only). */
    reuse: s.boolean(),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true },
);

/** A person's own settings in this workspace. `reuse` is the global contextual-reuse switch: off always wins. */
export const preferences = app.collection(
  "preferences",
  {
    owner: s.string(),
    reuse: s.boolean(),
    providerId: s.optional(s.string()),
    model: s.optional(s.string({ maxLength: 200 })),
    onboarded: s.boolean(),
    updatedAt: s.number(),
  },
  { tenant: true, unique: [["owner"]] },
);

/**
 * An agent: a native one (instructions, a provider and model, tools, knowledge, permissions) that Workshop runs, or an
 * external one (an OpenAI-compatible chat endpoint) Workshop calls under the same records.
 */
export const agents = app.collection(
  "agents",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    description: s.string({ maxLength: 500 }),
    kind: s.enum(["native", "external"]),
    instructions: s.string({ maxLength: 20000 }),
    providerId: s.optional(s.string()),
    model: s.optional(s.string({ maxLength: 200 })),
    temperature: s.optional(s.number({ minimum: 0, maximum: 2 })),
    /** Capabilities (AppPort names) and connection tools ("<connectionId>:<tool>") it may use. */
    tools: s.array(s.string({ maxLength: 200 }), { maxItems: 100 }),
    /** Tools that run without a person's approval (only observations, or ones a person marked so). */
    autoApprove: s.array(s.string({ maxLength: 200 }), { maxItems: 100 }),
    collections: s.array(s.string(), { maxItems: 50 }),
    /** Other agents it may hand work to. */
    handoffs: s.array(s.string(), { maxItems: 20 }),
    projectId: s.optional(s.string()),
    /** Whether prior context may inform this agent's runs (still subject to the person's and project's switches). */
    reuse: s.boolean(),
    external: s.optional(s.object({ url: s.string({ maxLength: 500 }), model: s.string({ maxLength: 200 }), secret: s.optional(secretRef) })),
    createdBy: actor,
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true },
);

/** A conversation: a person's own, with a model or an agent, optionally in a project. */
export const conversations = app.collection(
  "conversations",
  {
    owner: s.string(),
    title: s.string({ maxLength: 200 }),
    projectId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    providerId: s.optional(s.string()),
    model: s.optional(s.string({ maxLength: 200 })),
    temperature: s.optional(s.number({ minimum: 0, maximum: 2 })),
    system: s.optional(s.string({ maxLength: 8000 })),
    /** A JSON Schema the answer must follow (structured output), as text. */
    structured: s.optional(s.string({ maxLength: 20000 })),
    collections: s.array(s.string(), { maxItems: 50 }),
    tools: s.array(s.string({ maxLength: 200 }), { maxItems: 100 }),
    /** Use prior context in this conversation (subject to the global, project and agent switches). */
    useContext: s.boolean(),
    /** Keep this conversation out of future reuse: nothing is extracted from it, and what was is not offered. */
    excludeFromReuse: s.boolean(),
    /** Context items dismissed as not relevant here: not offered again in this conversation. */
    dismissed: s.optional(s.array(s.string(), { maxItems: 200 })),
    archived: s.boolean(),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["owner", "updatedAt"] }], search: ["title"] },
);

const sourceRef = s.object({
  kind: s.enum(["knowledge", "context"]),
  /** The marker the model was told to cite ([K1], [C2]). */
  marker: s.string(),
  id: s.string(),
  title: s.string({ maxLength: 300 }),
  excerpt: s.string({ maxLength: 2000 }),
  score: s.number(),
  /** Why it was offered: "semantic", "lexical", "profile" (a standing interest or preference). */
  reason: s.string({ maxLength: 40 }),
  cited: s.boolean(),
  documentId: s.optional(s.string()),
  collectionId: s.optional(s.string()),
  conversationId: s.optional(s.string()),
});

export const messages = app.collection(
  "messages",
  {
    conversationId: s.string(),
    owner: s.string(),
    role: s.enum(["user", "assistant", "tool", "system"]),
    content: s.string({ maxLength: 200000 }),
    attachments: s.array(s.object({ fileId: s.string(), name: s.string(), contentType: s.string(), chars: s.number() }), { maxItems: 10 }),
    toolCalls: s.array(s.object({ id: s.string(), name: s.string(), input: s.unknown(), state: s.string(), output: s.optional(s.unknown()), actionId: s.optional(s.string()), taskId: s.optional(s.string()) }), { maxItems: 50 }),
    sources: s.array(sourceRef, { maxItems: 40 }),
    structured: s.optional(s.unknown()),
    runId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    createdAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["conversationId", "createdAt"] }] },
);

/** A knowledge collection: documents an agent or a conversation may retrieve from. */
export const collections = app.collection(
  "collections",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    description: s.string({ maxLength: 1000 }),
    projectId: s.optional(s.string()),
    /** Semantic embeddings for this collection (a provider with an embeddings model); lexical retrieval always works. */
    embeddingProviderId: s.optional(s.string()),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true },
);

export const documents = app.collection(
  "documents",
  {
    collectionId: s.string(),
    name: s.string({ minLength: 1, maxLength: 200 }),
    contentType: s.string({ maxLength: 100 }),
    fileId: s.optional(s.string()),
    size: s.number(),
    tags: s.array(s.string({ maxLength: 40 }), { maxItems: 20 }),
    status: s.enum(["queued", "processing", "ready", "failed"]),
    error: s.optional(s.string({ maxLength: 1000 })),
    chunks: s.number(),
    semantic: s.boolean(),
    version: s.number(),
    createdBy: actor,
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true, indexes: [{ fields: ["collectionId"] }] },
);

export const chunks = app.collection(
  "chunks",
  {
    collectionId: s.string(),
    documentId: s.string(),
    index: s.number(),
    text: s.string({ maxLength: 8000 }),
    tags: s.array(s.string({ maxLength: 40 }), { maxItems: 20 }),
    lexical: s.array(s.number()),
    semantic: s.optional(s.array(s.number())),
  },
  {
    tenant: true,
    indexes: [{ fields: ["collectionId"] }, { fields: ["documentId"] }],
    search: ["text"],
    vectors: { lexical: { dimensions: LEXICAL_DIMENSIONS }, semantic: { dimensions: SEMANTIC_DIMENSIONS } },
  },
);

/**
 * Persistent context (Memory): what Workshop learned from interactions, each item in exactly one scope, with where it
 * came from. Contextual reuse retrieves from here (never from raw history), and only what the caller may see.
 */
export const contextItems = app.collection(
  "contextItems",
  {
    scope: s.enum(["user", "project", "agent", "conversation", "workspace"]),
    /** The person it belongs to (user, project, agent and conversation scopes); absent for workspace context. */
    owner: s.optional(s.string()),
    projectId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    conversationId: s.optional(s.string()),
    kind: s.enum(["interest", "preference", "project", "decision", "constraint", "topic", "fact"]),
    text: s.string({ minLength: 1, maxLength: 1000 }),
    lexical: s.array(s.number()),
    semantic: s.optional(s.array(s.number())),
    origin: s.enum(["extracted", "manual", "corrected"]),
    /** Where it came from: the conversation and messages, and what was said. */
    source: s.optional(s.object({ conversationId: s.string(), messageIds: s.array(s.string(), { maxItems: 20 }), excerpt: s.string({ maxLength: 1000 }), at: s.number() })),
    status: s.enum(["active", "dismissed", "revoked"]),
    correctedFrom: s.optional(s.string()),
    uses: s.number(),
    lastUsedAt: s.optional(s.number()),
    createdBy: actor,
    createdAt: s.number(),
  },
  {
    tenant: true,
    indexes: [{ fields: ["owner", "status"] }, { fields: ["conversationId"] }],
    search: ["text"],
    vectors: { lexical: { dimensions: LEXICAL_DIMENSIONS }, semantic: { dimensions: SEMANTIC_DIMENSIONS } },
  },
);

/** One execution (a chat turn, an agent run, a workflow step, an evaluation case): what ran, on what, and what happened. */
export const runs = app.collection(
  "runs",
  {
    kind: s.enum(["chat", "agent", "workflow", "evaluation", "extraction", "ingestion", "connection"]),
    owner: s.string(),
    status: s.enum(["running", "completed", "failed", "cancelled", "waiting"]),
    title: s.string({ maxLength: 200 }),
    conversationId: s.optional(s.string()),
    agentId: s.optional(s.string()),
    parentRunId: s.optional(s.string()),
    workflowId: s.optional(s.string()),
    providerId: s.optional(s.string()),
    provider: s.optional(s.string()),
    model: s.optional(s.string()),
    /** FeltKit's durable generation records this run made (ctx.model). */
    generations: s.array(s.object({ generationId: s.string(), memoryId: s.string(), taskId: s.optional(s.string()) }), { maxItems: 50 }),
    steps: s.array(s.object({ type: s.string(), at: s.number(), durationMs: s.optional(s.number()), summary: s.string({ maxLength: 500 }), detail: s.optional(s.unknown()) }), { maxItems: 200 }),
    input: s.optional(s.string({ maxLength: 20000 })),
    output: s.optional(s.string({ maxLength: 50000 })),
    usage: usage,
    latencyMs: s.optional(s.number()),
    error: s.optional(s.object({ code: s.string(), message: s.string({ maxLength: 2000 }) })),
    startedAt: s.number(),
    finishedAt: s.optional(s.number()),
  },
  { tenant: true, indexes: [{ fields: ["owner", "startedAt"] }, { fields: ["conversationId"] }, { fields: ["kind", "startedAt"] }] },
);

/** A tool connection: an MCP server (Streamable HTTP) or an HTTP API Workshop calls for agents. */
export const connections = app.collection(
  "connections",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    kind: s.enum(["mcp"]),
    url: s.string({ maxLength: 500 }),
    secret: s.optional(secretRef),
    tools: s.array(s.object({ name: s.string(), description: s.string({ maxLength: 2000 }), inputSchema: s.unknown(), readOnly: s.boolean() }), { maxItems: 200 }),
    status: s.enum(["untested", "ok", "failed"]),
    lastCheckedAt: s.optional(s.number()),
    lastError: s.optional(s.string({ maxLength: 1000 })),
    enabled: s.boolean(),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true },
);

/** A workflow: a FeltKit graph with how it starts. */
export const workflows = app.collection(
  "workflows",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    description: s.string({ maxLength: 1000 }),
    graphId: s.string(),
    steps: s.unknown(),
    trigger: s.enum(["manual", "schedule"]),
    everyMinutes: s.optional(s.number({ minimum: 5, maximum: 10080 })),
    nextRunAt: s.optional(s.number()),
    enabled: s.boolean(),
    owner: s.string(),
    createdAt: s.number(),
    updatedAt: s.number(),
  },
  { tenant: true },
);

/** Evaluation suites and their runs. */
export const evalSuites = app.collection(
  "evalSuites",
  {
    name: s.string({ minLength: 1, maxLength: 80 }),
    target: s.enum(["agent", "retrieval", "context", "workflow"]),
    targetId: s.optional(s.string()),
    cases: s.array(s.object({
      input: s.string({ maxLength: 4000 }),
      expectContains: s.array(s.string({ maxLength: 200 }), { maxItems: 10 }),
      expectNotContains: s.array(s.string({ maxLength: 200 }), { maxItems: 10 }),
      expectSources: s.array(s.string({ maxLength: 200 }), { maxItems: 10 }),
      expectTool: s.optional(s.string({ maxLength: 200 })),
    }), { maxItems: 100 }),
    createdBy: actor,
    createdAt: s.number(),
  },
  { tenant: true },
);

export const evalRuns = app.collection(
  "evalRuns",
  {
    suiteId: s.string(),
    owner: s.string(),
    status: s.enum(["running", "completed", "failed"]),
    results: s.array(s.object({ case: s.number(), passed: s.boolean(), checks: s.array(s.object({ name: s.string(), passed: s.boolean(), detail: s.string({ maxLength: 1000 }) })), runId: s.optional(s.string()), output: s.string({ maxLength: 4000 }) }), { maxItems: 100 }),
    passed: s.number(),
    total: s.number(),
    startedAt: s.number(),
    finishedAt: s.optional(s.number()),
  },
  { tenant: true, indexes: [{ fields: ["suiteId"] }] },
);

/** The workspace's audit trail: who changed what (keys, agents, context, settings), written with each change. */
export const trail = app.auditTrail("workshop", { subjects: ["workspace", "provider", "agent", "context", "connection", "workflow", "collection", "settings"] as const, tenant: true });
