import { mockModel } from "eve/evals";

/**
 * A scripted model for deterministic runs (CREW_AGENT_MODEL=deterministic). It makes the same choices every
 * time, through the agent's real tools, so a run exercises everything except reasoning: FeltKit's authorization,
 * the person's work grant, the approval of an exact call, durable pauses and FeltDB storage. On a session's
 * first turn it reads the workspace, records one finding (labelled as test output, never research), and asks to
 * add a task to the first workstream, which waits for a person's approval. Afterwards it reports what it did.
 */
type Overview = { workstreams?: Array<{ id: string; name: string }>; guidance?: string | null };

export const deterministicModel = mockModel({
  modelId: "crew-deterministic",
  provider: "crew",
  respond: ({ toolResults }) => {
    const done = (name: string) => toolResults.find((r) => r.name === name);
    const overview = done("crew_workspace_overview");
    if (!overview) return { toolCalls: [{ name: "crew_workspace_overview", input: {} }] };
    const first = (overview.output as Overview).workstreams?.[0];
    if (!first) return "This workspace has no workstreams yet. Set up the workspace, then ask me again.";
    if (!done("crew_context_record")) {
      return {
        toolCalls: [
          {
            name: "crew_context_record",
            input: {
              kind: "finding",
              title: `Deterministic run: starting point for ${first.name}`,
              body: `Recorded by Crew's deterministic test model, not by research. Next step for ${first.name}: list who you believe the customer is, then interview five of them about the last time the problem came up.`,
              workstreamId: first.id,
            },
          },
        ],
      };
    }
    const added = done("crew_tasks_add");
    if (!added) {
      return { toolCalls: [{ name: "crew_tasks_add", input: { workstreamId: first.id, title: "Interview five target customers", details: "Ask about the last time the problem came up, what they did, and what it cost." } }] };
    }
    const guidance = (overview.output as Overview).guidance;
    const note = guidance ? ` Guidance applied: ${guidance}` : "";
    return added.isError
      ? `I recorded a starting point for ${first.name}. Adding the interview task was not approved, so the plan is unchanged.${note}`
      : `I recorded a starting point for ${first.name} and added "Interview five target customers" to its plan, as approved.${note}`;
  },
});
