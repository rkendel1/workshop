/**
 * Run with `npm test` (`feltkit test`). Each test app gets its own FeltDB instance in a temporary directory:
 * real storage, real authorization, nothing shared with development.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

async function workspace(t: Awaited<ReturnType<typeof createTestApp>>, name = "Launch") {
  const { id } = await t.provisionTenant(name, { id: "ada", roles: ["person"] });
  return id;
}

async function join(t: Awaited<ReturnType<typeof createTestApp>>, tenantId: string, who: string, role: string) {
  const tenancy = t.runtime.tenancy!;
  const owner = await tenancy.context(tenantId, "ada");
  const { token } = await tenancy.invite({ ...owner!, principalId: "ada" }, { email: `${who}@example.com`, role });
  await tenancy.accept(token, { id: who, type: "user", roles: ["person"] } as never, { allowAnyAddress: true });
}

test("a new workspace starts from Launch a Business: mission, five workstreams, starter work marked as hypotheses", async () => {
  const t = await createTestApp();
  try {
    const tenant = await workspace(t);
    const ada = t.as("ada", { tenant });
    await ada.mutation(api.workspace.setup, { title: "Launch a Business", outcome: "Validate and launch a viable business.", template: "launch-a-business" });

    const o = (await ada.query(api.workspace.overview)) as any;
    assert.equal(o.mission.title, "Launch a Business");
    assert.deepEqual(o.workstreams.map((w: any) => w.name), ["Customer Discovery", "Product & Offer", "Business Model", "Operations", "Go-to-Market"]);
    assert.equal(o.evidence.tasks, 22);
    assert.equal(o.evidence.verified, 0);
    assert.equal(o.evidence.hypotheses, 4);
    assert.equal(o.attention.decisions.length, 1);
    assert.equal(o.next.action, "activate-agent");

    const notes = (await ada.query(api.knowledge.list, {})) as any[];
    assert.ok(notes.every((n) => n.source === "starter" && n.confidence === "hypothesis"));
    await assert.rejects(ada.mutation(api.knowledge.verify, { id: notes[0].id, verified: true }), { code: "FAILED_PRECONDITION" });

    const timeline = (await ada.query(api.activity.timeline, {})) as any[];
    assert.ok(timeline.some((e) => e.type === "workspace.created" && e.actor.id === "ada"));
    assert.ok(timeline.some((e) => e.origin === "work"));
    await assert.rejects(ada.mutation(api.workspace.setup, { title: "Again", outcome: "x", template: "blank" }), { code: "CONFLICT" });
  } finally {
    await t.close();
  }
});

test("members share one workspace; viewers read; another workspace sees nothing of it", async () => {
  const t = await createTestApp();
  try {
    const tenant = await workspace(t);
    await t.as("ada", { tenant }).mutation(api.workspace.setup, { title: "Launch a Business", outcome: "Validate demand.", template: "launch-a-business" });
    await join(t, tenant, "lin", "member");
    await join(t, tenant, "sam", "viewer");
    const lin = t.as("lin", { tenant });
    const sam = t.as({ id: "sam", roles: ["person"] }, { tenant });

    const { id } = (await lin.mutation(api.knowledge.record, { kind: "finding", title: "Agencies track work in 4 tools", body: "Three of five interviewees use email, chat, a spreadsheet and an invoicing tool." })) as { id: string };
    const seenByAda = (await t.as("ada", { tenant }).query(api.knowledge.list, {})) as any[];
    assert.ok(seenByAda.some((c) => c.id === id && c.source === "person" && c.confidence === "unverified" && c.createdBy.id === "lin"));
    await t.as("ada", { tenant }).mutation(api.knowledge.verify, { id, verified: true });
    assert.equal(((await sam.query(api.workspace.overview)) as any).evidence.verified, 1);
    await assert.rejects(sam.mutation(api.knowledge.record, { kind: "note", title: "x", body: "y" }), { code: "FORBIDDEN" });

    const { id: other } = await t.provisionTenant("Other", { id: "lin", roles: ["person"] });
    const linElsewhere = t.as("lin", { tenant: other });
    assert.equal(((await linElsewhere.query(api.workspace.overview)) as any).setup, false);
    assert.deepEqual(await linElsewhere.query(api.knowledge.list, {}), []);
  } finally {
    await t.close();
  }
});

test("decisions are proposed, decided by a person, and revisited without losing history", async () => {
  const t = await createTestApp();
  try {
    const tenant = await workspace(t);
    const ada = t.as("ada", { tenant });
    await ada.mutation(api.workspace.setup, { title: "Launch", outcome: "Launch.", template: "blank" });
    const { id: finding } = (await ada.mutation(api.knowledge.record, { kind: "finding", title: "Agencies pay for coordination", body: "4 of 6 pay for a PM tool today." })) as { id: string };
    const { id } = (await ada.mutation(api.decisions.propose, { question: "Which segment first?", recommendation: "Agencies", alternatives: ["Home services"], evidence: [finding] })) as { id: string };
    await ada.mutation(api.decisions.decide, { id, outcome: "decided", rationale: "They already pay for a workaround." });
    const { id: next } = (await ada.mutation(api.decisions.revisit, { id, decision: "Small professional practices", rationale: "Agencies churn tools too often." })) as { id: string };
    const { chain, evidence } = (await ada.query(api.decisions.history, { id })) as any;
    assert.deepEqual(chain.map((d: any) => [d.id, d.status]), [[next, "decided"], [id, "superseded"]]);
    assert.equal(chain[1].decision, "Agencies");
    assert.equal(evidence[0].id, finding);
    await assert.rejects(ada.mutation(api.decisions.decide, { id, outcome: "decided", decision: "x" }), { code: "CONFLICT" });
  } finally {
    await t.close();
  }
});

test("a mission edited by someone else since you read it is refused, not overwritten", async () => {
  const t = await createTestApp();
  try {
    const tenant = await workspace(t);
    const ada = t.as("ada", { tenant });
    await ada.mutation(api.workspace.setup, { title: "Launch", outcome: "Launch.", template: "blank" });
    await join(t, tenant, "lin", "admin");
    const version = ((await ada.query(api.workspace.overview)) as any).mission.version;
    await t.as("lin", { tenant }).mutation(api.workspace.updateMission, { version, stage: "validating" });
    await assert.rejects(ada.mutation(api.workspace.updateMission, { version, title: "Something else" }), { code: "CONFLICT" });
    assert.equal(((await ada.query(api.workspace.overview)) as any).mission.stage, "validating");
  } finally {
    await t.close();
  }
});
