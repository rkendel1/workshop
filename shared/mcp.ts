/**
 * A minimal MCP client (Streamable HTTP, JSON-RPC 2.0): initialize, tools/list, tools/call.
 *
 * It takes its transport as an argument so the server passes `ctx.fetch` (FeltKit's egress policy: every resolved
 * address checked, private networks refused outside development, redirects re-checked). @appport/mcp has a server
 * only; this is the smallest client Workshop needs, and a candidate to move to AppPort (docs/GAPS-AND-FRICTION.md G10).
 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
}

export class McpError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<Response>;

/** One JSON-RPC answer from a JSON or an event-stream body. */
async function answer(response: Response, id: number): Promise<any> {
  const type = response.headers.get("content-type") ?? "";
  const text = await response.text();
  const messages: any[] = [];
  if (type.includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (data) messages.push(JSON.parse(data));
    }
  } else if (text.trim()) {
    const parsed = JSON.parse(text);
    messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  const reply = messages.find((m) => m && m.id === id);
  if (!reply) throw new McpError("The server sent no answer to the request.", "MALFORMED");
  if (reply.error) throw new McpError(String(reply.error.message ?? "MCP error"), `RPC_${reply.error.code ?? "ERROR"}`);
  return reply.result;
}

export class McpClient {
  #session: string | undefined;
  #id = 0;
  constructor(
    readonly url: string,
    readonly fetch: Fetch,
    readonly headers: Record<string, string> = {},
  ) {}

  async #rpc(method: string, params: Record<string, unknown> | undefined, notification = false): Promise<any> {
    const id = ++this.#id;
    const body = JSON.stringify(notification ? { jsonrpc: "2.0", method, ...(params ? { params } : {}) } : { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    const response = await this.fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_PROTOCOL_VERSION, ...(this.#session ? { "mcp-session-id": this.#session } : {}), ...this.headers },
      body,
    });
    if (response.status === 401 || response.status === 403) throw new McpError(`The MCP server refused the credentials (HTTP ${response.status}).`, "UNAUTHORIZED");
    if (!response.ok && !(notification && response.status === 202)) throw new McpError(`The MCP server answered HTTP ${response.status}.`, "UNAVAILABLE");
    const session = response.headers.get("mcp-session-id");
    if (session) this.#session = session;
    if (notification) return undefined;
    return answer(response, id);
  }

  async initialize(): Promise<{ name: string; version: string }> {
    const result = await this.#rpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "workshop", version: "0.1.0" } });
    await this.#rpc("notifications/initialized", undefined, true).catch(() => undefined);
    return { name: String(result?.serverInfo?.name ?? "MCP server"), version: String(result?.serverInfo?.version ?? "") };
  }

  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await this.#rpc("tools/list", cursor ? { cursor } : {});
      for (const t of result?.tools ?? []) {
        if (typeof t?.name !== "string") continue;
        tools.push({ name: t.name, description: String(t.description ?? "").slice(0, 2000), inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object" }, readOnly: Boolean(t.annotations?.readOnlyHint) });
      }
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  /** Call a tool; the text of its content, and whether the server marked it an error. */
  async callTool(name: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean; structured?: unknown }> {
    const result = await this.#rpc("tools/call", { name, arguments: input });
    const text = (result?.content ?? []).map((c: any) => (c?.type === "text" ? String(c.text) : c?.type ? `[${c.type}]` : "")).join("\n");
    return { text: text.slice(0, 20000), isError: Boolean(result?.isError), ...(result?.structuredContent !== undefined ? { structured: result.structuredContent } : {}) };
  }
}

/**
 * A model-safe alias for a connection's tool. Model tool names are capability-shaped ([a-z0-9], dot-separated, mapped
 * to [a-z0-9_]), which most MCP tool names are not, so a turn offers `mcp.c<connection>.t<tool>` and keeps a table
 * back to the real names.
 */
export function connectionToolAlias(connectionIndex: number, toolIndex: number): string {
  return `mcp.c${connectionIndex}.t${toolIndex}`;
}
