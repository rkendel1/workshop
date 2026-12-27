/**
 * Contextual reuse, end to end: real FeltKit runtime, real FeltDB, real workspaces and sessions, real jobs, the
 * workspace's key in FeltKit custody, and a provider over HTTP speaking OpenAI's wire format (tests/support/provider.ts).
 * Nothing in Workshop is mocked. What was or was not injected is asserted on the requests the provider received.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api";
import { routeOpenAI, startProvider } from "./support/provider";

const KEY = "sk-test-workshop-key";
const systemOf = (req: { body: any }) => String(req.body.messages?.find((m: any) => m.role === "system")?.content ?? "");
const hasPuppies = (text: string) => /pupp/i.test(text);

async function setup() {
  const provider = await startProvider();
  const restore = routeOpenAI(provider.url);
  const t = await createTestApp().catch(async (e) => {
    restore();
    await provider.close();
    throw e;
  });
  // 1. Create a user, in a workspace.
  const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
  const ada = t.as({ id: "ada", type: "user", roles: ["person"] }, { tenant });
  const { id: providerId } = await ada.mutation(api.providers.connect, { name: "OpenAI", provider: "openai", apiKey: KEY, chatModel: "test-chat" });
  await ada.mutation(api.settings.setDefaultModel, { providerId, model: "test-chat" });
  const chat = async (who: typeof ada, conversationId: string, content: string) => {
    const before = provider.chats().length;
    const events: Array<{ type: string } & Record<string, unknown>> = [];
    const result = (await who.action(api.chat.send, { conversationId, content }, { onEvent: (e) => events.push(e) })) as any;
    const sent = provider.chats().slice(before);
    return { result, events, sent };
  };
  const learn = async () => {
    const ran = await t.runtime.runServices();
    assert.equal(ran.failed.jobs, 0, "learning jobs succeed");
    return ran;
  };
  return { t, tenant, ada, provider, providerId, chat, learn, async close() { await t.close(); restore(); await provider.close(); } };
}

test("contextual reuse across separate conversations, with provenance, and a global switch that really turns it off", async () => {
  const { t, ada, provider, chat, learn, close } = await setup();
  try {
    // 2–4. Monday: a conversation about puppies; its context is learned (a job, after the answer), then it ends.
    const { id: monday } = await ada.mutation(api.chat.create, {});
    const first = await chat(ada, monday, "We're getting puppies next month. How do I house-train a puppy?");
    assert.ok(first.result.text.length > 0);
    assert.ok(first.events.some((e) => e.type === "delta"), "the answer streamed");
    await learn();
    const memory = (await ada.query(api.context.list, {})) as any[];
    const puppy = memory.find((m) => hasPuppies(m.text));
    assert.ok(puppy, `the puppy interest was learned: ${JSON.stringify(memory)}`);
    assert.deepEqual([puppy.scope, puppy.kind, puppy.origin, puppy.status], ["user", "interest", "extracted", "active"]);
    assert.equal(puppy.source.conversationId, monday, "it points at the conversation it came from");
    const mondayThread = (await ada.query(api.chat.get, { id: monday })) as any;
    const userMessage = mondayThread.messages.find((m: any) => m.role === "user");
    assert.deepEqual(puppy.source.messageIds, [userMessage.id], "and at the exact message");
    await ada.mutation(api.chat.configure, { id: monday, archived: true });

    // 5–8. Wednesday: a completely separate conversation asks for business ideas.
    const { id: wednesday } = await ada.mutation(api.chat.create, {});
    const ideas = await chat(ada, wednesday, "Can you suggest some business ideas for me?");
    assert.equal(ideas.sent.length, 1);
    assert.ok(hasPuppies(systemOf(ideas.sent[0]!)), "the puppy context was offered to the model");
    assert.match(systemOf(ideas.sent[0]!), /PRIOR CONTEXT/);
    assert.match(ideas.result.text, /previously explored puppies/i, "the suggestion says where it comes from");
    const used = ideas.result.sources.find((s: any) => s.kind === "context" && s.id === puppy.id);
    assert.ok(used, "the context is a source of the answer");
    assert.equal(used.cited, true, "and the answer cited it");
    assert.equal(used.conversationId, monday, "with its original conversation, which the person can open");
    assert.deepEqual([ideas.result.reuse.enabled, ideas.result.reuse.used], [true, 1]);
    const stored = (await ada.query(api.chat.get, { id: wednesday })) as any;
    assert.ok(stored.messages.at(-1).sources.some((s: any) => s.id === puppy.id && s.cited), "the stored answer keeps its sources");
    const run = (await ada.query(api.runs.get, { id: ideas.result.runId })) as any;
    const contextStep = run.steps.find((s: any) => s.type === "context");
    assert.ok(contextStep.detail.candidates.some((c: any) => c.id === puppy.id), "the run shows what context was retrieved and why");
    assert.ok(run.generations.length >= 1, "and cites FeltKit's generation record");
    assert.equal(((await ada.query(api.context.list, {})) as any[]).find((m) => m.id === puppy.id).uses, 1, "use is counted");

    // 9–11. Turn contextual reuse off: a new conversation asking the same gets nothing from before.
    await ada.mutation(api.settings.setReuse, { reuse: false });
    const { id: off } = await ada.mutation(api.chat.create, {});
    const without = await chat(ada, off, "Can you suggest some business ideas for me?");
    assert.equal(without.sent.length, 1);
    const sentOff = JSON.stringify(without.sent[0]!.body);
    assert.equal(hasPuppies(sentOff), false, "nothing about puppies reached the provider");
    assert.doesNotMatch(systemOf(without.sent[0]!), /PRIOR CONTEXT/, "no prior-context block at all");
    assert.equal(hasPuppies(without.result.text), false);
    assert.deepEqual([without.result.reuse.enabled, without.result.sources.filter((s: any) => s.kind === "context").length], [false, 0]);
    assert.match(without.result.reuse.reason, /off in your settings/);
    const recallOff = (await ada.query(api.context.recall, { query: "business ideas puppies" })) as any;
    assert.deepEqual([recallOff.enabled, recallOff.candidates.length], [false, 0], "recall itself returns nothing (external agents and workflows included)");
    // Nothing new is learned while it is off.
    const countBefore = ((await ada.query(api.context.list, {})) as any[]).length;
    await chat(ada, off, "Also, I am vegetarian.");
    await learn();
    assert.equal(((await ada.query(api.context.list, {})) as any[]).length, countBefore, "nothing is retained while reuse is off");
    // Current-conversation functionality still works: the history of this conversation is still sent.
    const followUp = await chat(ada, off, "And one more idea?");
    assert.ok(JSON.stringify(followUp.sent[0]!.body.messages).includes("vegetarian"), "the current conversation's own history still reaches the model");

    // 12–13. Turn it back on: authorized reuse works again.
    await ada.mutation(api.settings.setReuse, { reuse: true });
    const { id: again } = await ada.mutation(api.chat.create, {});
    const back = await chat(ada, again, "Can you suggest some business ideas for me?");
    assert.ok(hasPuppies(systemOf(back.sent[0]!)));
    assert.match(back.result.text, /previously explored puppies/i);
    void t;
    void provider;
  } finally {
    await close();
  }
});

test("reuse respects people, workspaces, projects and agents; dismissal, exclusion, correction and revocation work", async () => {
  const { t, tenant, ada, chat, learn, close } = await setup();
  try {
    const { id: monday } = await ada.mutation(api.chat.create, {});
    await chat(ada, monday, "I'm raising puppies and want to learn dog training.");
    await learn();
    const ask = "Can you suggest some business ideas for me?";

    // Another person in the same workspace: Ada's context does not exist for Lin.
    await t.tenancy!.provision({ tenantId: tenant, principal: { id: "lin", type: "user" }, role: "member" }, "test");
    const lin = t.as({ id: "lin", type: "user", roles: ["person"] }, { tenant });
    const linSees = (await lin.query(api.context.recall, { query: "business ideas puppies dogs" })) as any;
    assert.equal(linSees.candidates.length, 0, "another person's context is never offered");
    assert.equal(((await lin.query(api.context.list, {})) as any[]).length, 0);

    // Another workspace: nothing.
    const { id: other } = await t.provisionTenant("Globex", { id: "ada", roles: ["person"] });
    const adaElsewhere = t.as({ id: "ada", type: "user", roles: ["person"] }, { tenant: other });
    assert.equal(((await adaElsewhere.query(api.context.recall, { query: "business ideas puppies" })) as any).candidates.length, 0, "another workspace's context is never offered");

    // Projects: context learned in a project stays in it; a project with reuse off gets none.
    const { id: studio } = await ada.mutation(api.settings.createProject, { name: "Studio" });
    const { id: secret } = await ada.mutation(api.settings.createProject, { name: "Secret", reuse: false });
    const { id: inStudio } = await ada.mutation(api.chat.create, { projectId: studio });
    await chat(ada, inStudio, "I'm planning a pottery studio with two kilns.");
    await learn();
    const pottery = ((await ada.query(api.context.list, {})) as any[]).find((m) => /pottery/i.test(m.text));
    assert.deepEqual([pottery.scope, pottery.projectId], ["project", studio]);
    const outside = (await ada.query(api.context.recall, { query: "pottery business plan" })) as any;
    assert.equal(outside.candidates.some((c: any) => c.id === pottery.id), false, "project context does not leave its project");
    const { id: inStudio2 } = await ada.mutation(api.chat.create, { projectId: studio });
    const insideAsk = await chat(ada, inStudio2, "Help me plan the business side.");
    assert.ok(insideAsk.result.sources.some((s: any) => s.id === pottery.id), "but is offered inside it");
    const { id: inSecret } = await ada.mutation(api.chat.create, { projectId: secret });
    const secretAsk = await chat(ada, inSecret, ask);
    assert.deepEqual([secretAsk.result.reuse.enabled, secretAsk.result.sources.length], [false, 0], "a project with reuse off gets nothing");
    assert.match(secretAsk.result.reuse.reason, /project/);
    assert.equal(hasPuppies(JSON.stringify(secretAsk.sent[0]!.body)), false);

    // Agents: an agent with reuse off gets nothing; one with reuse on gets the person's context.
    const { id: closed } = await ada.mutation(api.agents.create, { name: "Closed", instructions: "Answer briefly.", reuse: false });
    const { id: open } = await ada.mutation(api.agents.create, { name: "Open", instructions: "Answer briefly.", reuse: true });
    const { id: withClosed } = await ada.mutation(api.chat.create, { agentId: closed });
    const closedAsk = await chat(ada, withClosed, ask);
    assert.equal(closedAsk.result.reuse.enabled, false);
    assert.equal(hasPuppies(JSON.stringify(closedAsk.sent[0]!.body)), false, "an agent not allowed context never receives it");
    const { id: withOpen } = await ada.mutation(api.chat.create, { agentId: open });
    const openAsk = await chat(ada, withOpen, ask);
    assert.ok(hasPuppies(systemOf(openAsk.sent[0]!)), "an authorized agent receives it");
    assert.match(systemOf(openAsk.sent[0]!), /Answer briefly\./, "under its own instructions");

    // Per-conversation switch.
    const { id: noCtx } = await ada.mutation(api.chat.create, {});
    await ada.mutation(api.chat.configure, { id: noCtx, useContext: false });
    assert.equal((await chat(ada, noCtx, ask)).result.reuse.enabled, false);

    // Dismissal: not relevant here → not offered again in this conversation (still elsewhere).
    const puppy = ((await ada.query(api.context.list, {})) as any[]).find((m) => /pupp/i.test(m.text));
    const { id: d } = await ada.mutation(api.chat.create, {});
    await ada.mutation(api.context.dismiss, { conversationId: d, itemId: puppy.id });
    assert.equal((await chat(ada, d, ask)).result.sources.some((s: any) => s.id === puppy.id), false);
    assert.ok(((await ada.query(api.context.recall, { query: ask })) as any).candidates.some((c: any) => c.id === puppy.id));

    // Correction: the old item is revoked; the corrected one keeps its source.
    const { id: corrected } = await ada.mutation(api.context.correct, { id: puppy.id, text: "Is interested in adopting a rescue dog" });
    const items = (await ada.query(api.context.list, {})) as any[];
    assert.equal(items.find((i) => i.id === puppy.id).status, "revoked");
    const fresh = items.find((i) => i.id === corrected);
    assert.deepEqual([fresh.origin, fresh.correctedFrom, fresh.source.conversationId], ["corrected", puppy.id, monday]);

    // Exclusion: excluding the source conversation stops offering what came from it.
    await ada.mutation(api.context.setExcluded, { conversationId: monday, excluded: true });
    assert.equal(((await ada.query(api.context.recall, { query: ask })) as any).candidates.some((c: any) => c.id === corrected), false);
    await ada.mutation(api.context.setExcluded, { conversationId: monday, excluded: false });
    assert.ok(((await ada.query(api.context.recall, { query: ask })) as any).candidates.some((c: any) => c.id === corrected));

    // Revocation: never offered again.
    await ada.mutation(api.context.setStatus, { id: corrected, status: "revoked" });
    assert.equal(((await ada.query(api.context.recall, { query: ask })) as any).candidates.some((c: any) => c.id === corrected), false);
  } finally {
    await close();
  }
});
