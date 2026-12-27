/**
 * A loopback MCP server (Streamable HTTP, JSON-RPC 2.0, JSON responses) with two tools, for tests:
 *   get_weather   read-only
 *   create_ticket changes something (counted, so a test can prove it ran only after approval)
 * It requires `Authorization: Bearer mcp-token` and issues a session id on initialize.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export async function startMcpServer() {
  const calls: Array<{ tool: string; args: unknown }> = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.headers.authorization !== "Bearer mcp-token") {
      res.writeHead(401);
      res.end();
      return;
    }
    const msg = JSON.parse(raw);
    if (msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    const reply = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    };
    if (msg.method === "initialize") return reply({ protocolVersion: "2025-06-18", serverInfo: { name: "test-tools", version: "1.0.0" }, capabilities: { tools: {} } });
    if (msg.method === "tools/list")
      return reply({
        tools: [
          { name: "get_weather", description: "Weather for a city", inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }, annotations: { readOnlyHint: true } },
          { name: "create_ticket", description: "Open a support ticket", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
        ],
      });
    if (msg.method === "tools/call") {
      calls.push({ tool: msg.params.name, args: msg.params.arguments });
      if (msg.params.name === "get_weather") return reply({ content: [{ type: "text", text: `Sunny, 21°C in ${msg.params.arguments.city}` }] });
      if (msg.params.name === "create_ticket") return reply({ content: [{ type: "text", text: `Ticket T-${calls.length} opened: ${msg.params.arguments.title}` }] });
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}
