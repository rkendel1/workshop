/**
 * A loopback model provider for tests, speaking OpenAI's real wire formats: chat completions streamed as server-sent
 * events (text, tool calls, usage) and embeddings. Every request is recorded, so a test can assert what Workshop
 * actually sent to the provider (the strongest evidence that context was, or was not, injected).
 *
 * It stands in for a model that follows its instructions, and decides only from what it was sent:
 *   - an extraction request (Workshop's EXTRACTION_PROMPT): durable items for what the person said, citing message ids;
 *   - a chat request with PRIOR CONTEXT it finds relevant: an answer that cites it ([C1]) and says where it came from;
 *   - a chat request with KNOWLEDGE: an answer quoting and citing the first passage ([K1]);
 *   - a tool-offering request whose last message asks to "remember": a tool call;
 *   - otherwise, a generic answer that mentions nothing from earlier conversations.
 * Embeddings: deterministic 1536-dimensional vectors where words of one concept (dogs, money, ...) share a direction.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

const CONCEPTS: Record<string, string[]> = {
  dogs: ["puppy", "puppies", "dog", "dogs", "pet", "pets", "kennel", "leash", "vet", "veterinarian", "canine"],
  money: ["business", "businesses", "startup", "revenue", "idea", "ideas", "company", "profit", "customers", "market"],
  pottery: ["pottery", "ceramic", "ceramics", "clay", "kiln", "glaze"],
  refunds: ["refund", "refunds", "return", "returns", "money-back", "reimbursement"],
};

export function semanticVector(text: string, dimensions = 1536): number[] {
  const v = new Array<number>(dimensions).fill(0);
  const words = text.toLowerCase().split(/[^a-z-]+/).filter(Boolean);
  for (const w of words) {
    const concept = Object.entries(CONCEPTS).find(([, list]) => list.includes(w))?.[0];
    let h = 2166136261;
    for (const ch of concept ?? w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    v[h % dimensions]! += concept ? 3 : 1;
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

function chatAnswer(body: any): { text?: string; toolCall?: { name: string; args: string } } {
  const messages: Array<{ role: string; content: string }> = body.messages ?? [];
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const last = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  if (system.includes("You maintain a person's long-term context")) {
    const items: unknown[] = [];
    for (const line of last.slice(last.indexOf("CONVERSATION:") + "CONVERSATION:".length).split(/\n\n/)) {
      const m = /^\[([^\]]+)\] USER: ([\s\S]*)$/.exec(line.trim());
      if (!m) continue;
      const [, id, said] = m;
      const lower = said!.toLowerCase();
      if (/pupp|dog/.test(lower)) items.push({ kind: "interest", text: "Is interested in puppies and how to train them", messageIds: [id], excerpt: said!.slice(0, 120) });
      if (/pottery|ceramic/.test(lower)) items.push({ kind: "project", text: "Is planning a pottery studio", messageIds: [id], excerpt: said!.slice(0, 120) });
      if (/vegetarian/.test(lower)) items.push({ kind: "preference", text: "Is vegetarian", messageIds: [id], excerpt: said!.slice(0, 120) });
    }
    return { text: JSON.stringify({ items }) };
  }
  const tools: Array<{ function: { name: string } }> = body.tools ?? [];
  const lastMessage = messages.at(-1);
  if (tools.length && lastMessage?.role === "user" && /remember/i.test(lastMessage.content)) {
    const remember = tools.find((t) => t.function.name === "workshop_context_remember");
    if (remember) return { toolCall: { name: remember.function.name, args: JSON.stringify({ text: "Prefers concise answers", kind: "preference", scope: "user" }) } };
  }
  if (tools.length && lastMessage?.role === "user") {
    const weather = (body.tools as Array<{ function: { name: string; description?: string } }>).find((t) => /get_weather/.test(t.function.description ?? ""));
    if (weather && /weather/i.test(lastMessage.content)) return { toolCall: { name: weather.function.name, args: JSON.stringify({ city: "Lisbon" }) } };
    const ticket = (body.tools as Array<{ function: { name: string; description?: string } }>).find((t) => /create_ticket/.test(t.function.description ?? ""));
    if (ticket && /ticket/i.test(lastMessage.content)) return { toolCall: { name: ticket.function.name, args: JSON.stringify({ title: "Printer jammed" }) } };
    const handoff = (body.tools as Array<{ function: { name: string; parameters?: any } }>).find((t) => t.function.name === "workshop_handoff");
    if (handoff && /researcher/i.test(lastMessage.content)) return { toolCall: { name: "workshop_handoff", args: JSON.stringify({ agent: handoff.function.parameters.properties.agent.enum[0], task: "Find one fact about Lisbon" }) } };
    const search = tools.find((t) => t.function.name === "workshop_knowledge_search");
    if (search && /look up/i.test(lastMessage.content)) return { toolCall: { name: search.function.name, args: JSON.stringify({ query: "refund policy", collectionIds: [/collection (\S+)/.exec(lastMessage.content)?.[1] ?? ""] }) } };
  }
  if (lastMessage?.role === "tool") return { text: `Done: ${lastMessage.content.slice(0, 200)}` };
  const prior = /PRIOR CONTEXT\.[\s\S]*?\n(\[C\d+\][^\n]*(?:\n\[C\d+\][^\n]*)*)/.exec(system)?.[1] ?? "";
  const relevant = prior.split("\n").find((l) => /pupp|dog|pottery/i.test(l) && /idea|business|suggest|plan/i.test(last));
  if (relevant) {
    const marker = /\[(C\d+)\]/.exec(relevant)![1];
    const topic = /pottery/i.test(relevant) ? "pottery" : "puppies";
    return { text: `You previously explored ${topic}; that may be relevant here [${marker}]. One idea: a ${topic === "puppies" ? "puppy training and socialization service" : "pottery class subscription"}. Others: bookkeeping for local shops, a tutoring marketplace.` };
  }
  const knowledge = /KNOWLEDGE\.[\s\S]*?\n\[(K\d+)\] \(([^)]*)\) ([^\n]*)/.exec(system);
  if (knowledge) return { text: `According to ${knowledge[2]} [${knowledge[1]}]: ${knowledge[3]!.slice(0, 120)}` };
  if (system.includes("OUTPUT FORMAT")) return { text: JSON.stringify({ ideas: ["bookkeeping", "tutoring"] }) };
  return { text: "Three business ideas: bookkeeping for local shops, a tutoring marketplace, and a meal-prep delivery service." };
}

export async function startProvider() {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ path: req.url ?? "", headers: req.headers, body });
    if (req.headers.authorization !== "Bearer sk-test-workshop-key") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid api key" } }));
      return;
    }
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "test-chat" }, { id: "test-embed" }] }));
      return;
    }
    if (req.url?.endsWith("/embeddings")) {
      const inputs: string[] = Array.isArray(body.input) ? body.input : [body.input];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: inputs.map((t, index) => ({ index, embedding: semanticVector(t, body.dimensions ?? 1536) })), usage: { prompt_tokens: inputs.join(" ").split(/\s+/).length } }));
      return;
    }
    const answer = chatAnswer(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (data: unknown) => res.write(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
    if (answer.toolCall) {
      send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: answer.toolCall.name, arguments: answer.toolCall.args } }] } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    } else {
      const words = answer.text!.match(/\S+\s*/g) ?? [];
      for (let i = 0; i < words.length; i += 4) send({ choices: [{ index: 0, delta: { content: words.slice(i, i + 4).join("") } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    }
    send({ choices: [], usage: { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: 20 } });
    send("[DONE]");
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    chats: () => requests.filter((r) => r.path.endsWith("/chat/completions")),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Route OpenAI's public endpoint to the loopback provider (the catalog endpoint path, streamed directly). */
export function routeOpenAI(url: string): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return original(target.startsWith("https://api.openai.com/v1") ? `${url}/v1${target.slice("https://api.openai.com/v1".length)}` : target, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}
