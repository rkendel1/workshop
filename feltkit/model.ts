/**
 * Shared rules for Crew's functions: who did something, what the workspace is, and its history.
 * Not functions themselves (nothing here is callable from a client).
 */
import { fail } from "@feltdb/feltkit";
import { missions, trail } from "./app.js";

export type Actor = { id: string; type: string; name?: string };

/** The verified caller as an actor: a person, or the workspace agent (a worker). */
export function actorOf(ctx: any): Actor {
  const p = ctx.auth.requirePrincipal();
  return { id: p.id, type: p.type === "user" ? "person" : "agent", ...(p.displayName ? { name: p.displayName } : {}) };
}

/** The workspace's mission record (one per workspace), or a precise refusal before setup. */
export async function requireMission(ctx: any) {
  const [mission] = await ctx.db.find(missions, {}, { limit: 1 });
  if (!mission) fail("FAILED_PRECONDITION", "This workspace has no mission yet: set it up first.");
  return mission;
}

/** One entry in the workspace's history: what happened, by whom (recorded by FeltKit), with references. */
export async function remember(ctx: any, type: string, data: Record<string, unknown>) {
  const mission = await requireMission(ctx);
  await trail.record(ctx, { subject: "workspace", id: mission.id, type, data });
}

export const LAUNCH_A_BUSINESS = {
  title: "Launch a Business",
  outcome:
    "Validate and launch a viable business by identifying a real customer problem, validating demand, defining an offer, establishing operational readiness, and executing a launch.",
  workstreams: [
    {
      name: "Customer Discovery",
      outcome: "Evidence that a specific customer has a problem worth paying to solve.",
      tasks: [
        "Identify target customer segments",
        "Research customer problems",
        "Gather competitive evidence",
        "Prepare and conduct customer interviews",
        "Record validation findings",
      ],
    },
    {
      name: "Product & Offer",
      outcome: "An offer customers understand and want, with a minimum version we can deliver.",
      tasks: ["Define the offer", "Identify differentiators", "Establish pricing hypotheses", "Define the minimum viable product or service"],
    },
    {
      name: "Business Model",
      outcome: "A revenue model whose unit economics hold under stated assumptions.",
      tasks: ["Choose the revenue model", "Map the cost structure", "Estimate unit economics", "List assumptions and financial risks"],
    },
    {
      name: "Operations",
      outcome: "We can deliver to the first customers reliably and lawfully.",
      tasks: ["Design the delivery model", "Choose tools and systems", "Write the core processes", "Review legal and operational considerations"],
    },
    {
      name: "Go-to-Market",
      outcome: "A launch plan with channels tested by small experiments.",
      tasks: ["Draft positioning", "Write messaging", "Pick acquisition channels to test", "Plan the launch", "Design the first experiments"],
    },
  ],
  context: [
    {
      kind: "note" as const,
      title: "Starting hypothesis: who we serve",
      body: "Hypothesis (starter content, not verified): independent service businesses with 2–20 people lose hours each week coordinating work across email, chat and spreadsheets. Replace this with your own and test it in Customer Discovery.",
      workstream: "Customer Discovery",
    },
    {
      kind: "note" as const,
      title: "Example interview guide",
      body: "Example (starter content): 1. Tell me about the last time this problem came up. 2. What did you do about it? 3. What did that cost you in time or money? 4. What have you tried? 5. What would make this a non-issue? Ask about past behaviour, not future intentions.",
      workstream: "Customer Discovery",
    },
    {
      kind: "note" as const,
      title: "Pricing starting point",
      body: "Hypothesis (starter content, not verified): a monthly subscription between $30 and $90 per team. To test: willingness to pay in interviews, and what customers pay today for the workaround.",
      workstream: "Product & Offer",
    },
    {
      kind: "note" as const,
      title: "Unit economics to fill in",
      body: "Template (starter content): price per customer per month; cost to serve per month; acquisition cost per customer; expected months retained. Lifetime value = margin × months retained. Target: lifetime value at least 3× acquisition cost.",
      workstream: "Business Model",
    },
  ],
  decision: {
    question: "Which customer segment do we validate first?",
    alternatives: ["Independent agencies", "Home-services operators", "Small professional practices"],
  },
};
