/**
 * The contextual-reuse acceptance flow against a real model: Anthropic, with a real key the workspace connects
 * (WORKSHOP_ANTHROPIC_KEY or ANTHROPIC_API_KEY). Learning (extraction) and answers are the real model's; retrieval,
 * gating and provenance are Workshop's and asserted exactly. Skipped without a key.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api";

const KEY = process.env.WORKSHOP_ANTHROPIC_KEY ?? process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.WORKSHOP_ANTHROPIC_MODEL ?? "claude-sonnet-5-6";
const dogs = /pupp|dog|canine|pet/i;

test("real Anthropic: puppies on Monday inform business ideas on Wednesday; off means off", { skip: !KEY && "set WORKSHOP_ANTHROPIC_KEY to run against Anthropic", timeout: 300_000 }, async () => {
  const t = await createTestApp();
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as({ id: "ada", type: "user", roles: ["person"] }, { tenant });
    const { id: providerId } = await ada.mutation(api.providers.connect, { name: "Anthropic", provider: "anthropic", apiKey: KEY!, chatModel: MODEL });
    const tested = (await ada.action(api.providers.test, { id: providerId })) as any;
    assert.equal(tested.ok, true, JSON.stringify(tested));
    assert.ok(tested.models.includes(MODEL), `the provider lists ${MODEL}`);
    await ada.mutation(api.settings.setDefaultModel, { providerId, model: MODEL });

    const { id: monday } = await ada.mutation(api.chat.create, {});
    const deltas: string[] = [];
    await ada.action(api.chat.send, { conversationId: monday, content: "We're adopting two puppies next month and I'm reading everything about puppy training and socialization. What should I do in the first week?" }, { onEvent: (e) => e.type === "delta" && deltas.push(String(e.text)) });
    assert.ok(deltas.length > 1, "the real answer streamed");
    const ran = await t.runtime.runServices();
    const extraction = ((await ada.query(api.runs.list, { kind: "extraction" })) as any[])[0];
    assert.equal(ran.failed.jobs, 0, `learning failed: ${JSON.stringify(extraction?.error ?? ran)}`);
    const learned = ((await ada.query(api.context.list, {})) as any[]).filter((i) => dogs.test(i.text));
    assert.ok(learned.length > 0, "the real model extracted the puppy interest");
    assert.ok(learned.every((i) => i.source.conversationId === monday && i.source.messageIds.length > 0), "with provenance");

    const { id: wednesday } = await ada.mutation(api.chat.create, {});
    const ideas = (await ada.action(api.chat.send, { conversationId: wednesday, content: "I want to start a small side business this year. Suggest three ideas that would suit me." })) as any;
    const offered = ideas.sources.filter((s: any) => s.kind === "context");
    assert.ok(offered.some((s: any) => learned.some((l) => l.id === s.id)), "the puppy context was retrieved and offered");
    const usedIt = offered.some((s: any) => s.cited) || dogs.test(ideas.text);
    assert.ok(usedIt, `the answer used the earlier context: ${ideas.text}`);
    console.log(`\n--- real answer (reuse on) ---\n${ideas.text}\n--- sources: ${JSON.stringify(offered.map((s: any) => ({ text: s.title, cited: s.cited })))}`);

    await ada.mutation(api.settings.setReuse, { reuse: false });
    const { id: off } = await ada.mutation(api.chat.create, {});
    const without = (await ada.action(api.chat.send, { conversationId: off, content: "I want to start a small side business this year. Suggest three ideas that would suit me." })) as any;
    assert.equal(without.reuse.enabled, false);
    assert.equal(without.sources.filter((s: any) => s.kind === "context").length, 0, "nothing was offered");
    const run = (await ada.query(api.runs.get, { id: without.runId })) as any;
    assert.match(run.steps.find((s: any) => s.type === "context").summary, /Not used/);
    console.log(`\n--- real answer (reuse off) ---\n${without.text}`);

    await ada.mutation(api.settings.setReuse, { reuse: true });
    const { id: again } = await ada.mutation(api.chat.create, {});
    const back = (await ada.action(api.chat.send, { conversationId: again, content: "Any business ideas for me?" })) as any;
    assert.ok(back.sources.some((s: any) => s.kind === "context" && learned.some((l) => l.id === s.id)), "reuse works again");
  } finally {
    await t.close();
  }
});
