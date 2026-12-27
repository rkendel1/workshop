import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { feltkitControl } from "@feltdb/feltkit/agent";
import { deterministicModel } from "./lib/deterministic";

// The workspace agent. Its sessions are stored in FeltDB through the FeltDB World, under this application's
// state (FeltKit sets EVE_FELTDB_PATH when it runs the agent). It has no shell or sandbox: it reads the web and
// works on the workspace only through the application's capabilities (agent/tools/crew_*.ts).
//
// The model goes through Vercel AI Gateway (AI_GATEWAY_API_KEY); change it here, eve accepts any AI SDK model.
// CREW_AGENT_MODEL=deterministic runs a scripted test model instead (agent/lib/deterministic.ts): the same
// tools, authorization, approvals and storage, with the model's choices fixed, for tests, CI and demos without
// a model key. What it records says so.
const MODEL = "openai/gpt-5-mini";

export default defineAgent({
  model: defineDynamic(async () =>
    process.env.CREW_AGENT_MODEL === "deterministic"
      ? { model: deterministicModel, modelContextWindowTokens: 1_000_000 }
      : { model: process.env.CREW_AGENT_MODEL || MODEL },
  ),
  defaultTools: false,
  // People steer the agent (pause, resume, interrupt, stop, updates) through FeltKit, over HTTP, AppPort and MCP.
  control: feltkitControl(),
  // Sessions are evidence: ending one stops it, and its history (what was asked, done and decided) stays in this
  // application's FeltDB. Without "default", private sessions are deleted when they end.
  experimental: { workflow: { world: "@appport/eve-world-feltdb", retention: "default" } },
});
