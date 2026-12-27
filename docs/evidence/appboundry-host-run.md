# Workshop on an AppBoundry host (real Claude)

Workshop built as an AppBoundry artifact (`npx feltkit build --target appboundry`), run on AppBoundry's host from
rkendel1/appboundry `claude/workspace-secrets-model2-streaming` (compiled), with a real Anthropic key as the workspace's
own provider. Script: `tests/appboundry/workshop-on-appboundry.mts`. Run 2026-12-27 (extended run), from this repository:

```
[19:04:00] workspace provisioned: tnt_49ede43d8daf3ae0b489738b role: owner
[19:04:00] catalog from the host (model.catalog): openai, anthropic, opencode, ollama, custom
[19:04:00] provider test (model.models with the workspace key, host-side): true 16 models
[19:04:11] puppies answer: 3350 chars, 284 streamed deltas
[19:04:14] jobs 1 [{"type":"workshop.extract","status":"completed"}]
[19:04:14] learned: [
  'Is researching puppy training in depth',
  'Is adopting two puppies next month'
]
[19:04:19] reuse on — offered: 2 cited: 2
[19:04:19] answer: Here are three ideas. I've based the first two on your earlier conversations, since you mentioned researching puppy training in depth [C1] and adopting two puppies next month [C2]. You previously explored puppy training; that may be relevant here.  1. **Puppy training coaching for new owners.** You'
[19:04:22] reuse off — enabled: false context sources: 0 reason: Contextual reuse is off in your settings.
[19:04:22] MCP over net.fetch (granted origin, workspace token attached by the host): true [ 'get_weather', 'create_ticket' ]
[19:04:23] agent tool call on AppBoundry: [ 'my67w4f86a3f9cd4e565:get_weather:succeeded' ] | It's currently sunny and 21°C in Lisbon.
[19:04:26] knowledge: ok {"top":"refunds.md","cited":["refunds.md §1"],"answer":"The refund window is 30 days from purchase. Customers can request a refund within that period, and refunds go back to the original card within five business day","isolation":"belongs to another project"}
[19:04:27] capabilityTool: ok {"approvedOnHost":"succeeded","toolState":"succeeded","remembered":["Prefers short answers"]}
[19:04:31] workflow: ok {"approval":"Publish this draft?","status":"completed","agentStepRuns":2}
[19:04:32] evaluations: ok {"retrieval":"2/2","agent":"1/2 (case 2 is designed to fail)","workflow":"1/1"}
[19:04:32] runs recorded: 17 kinds: evaluation,workflow,extraction,agent,chat,ingestion
[19:04:32] state files scanned: 3; files containing either key: 0
```

What each line shows:

- **Workspace:** provisioned by the operator through `tenancy@1` and signed in through it. The host re-resolves the
  person when it runs their job, so a made-up principal is refused there (an earlier run of this script did that).
- **Catalog, key, models:** the provider catalog comes from the host (`model.catalog`). The key is kept in the host's
  `secrets@1` custody. The model list is fetched host-side with the workspace's key (`model.models`).
- **Streaming:** 268 text deltas reached the caller before the action's result.
- **Learning:** the extraction job ran on the host's job runner and produced two items, with provenance.
- **Reuse on:** a new conversation was offered 2 items and cited both. **Reuse off:** 0 offered.
- **MCP:** the test server answers 401 without `Authorization: Bearer mcp-token`. Tool listing and the agent's tool call
  went through `net.fetch` on the granted origin, with the token attached by the host; the app never held it.
- **Knowledge:** two documents ingested on the host's job runner (reading the uploaded file from an action, which
  needed a fix: see G13); retrieval ranked `refunds.md` first; a chat answer cited `refunds.md §1`; a project's
  collection was skipped from outside the project.
- **Capability tool:** Claude proposed `workshop.context.remember`; nothing changed until the person approved it on
  the host (`agenttasks@1`, `agentActions("approve")`); then it ran as them and the item appeared.
- **Workflow:** agent → approval → condition → agent on FeltKit Graphs, run by the host's job runner; the run waited
  for the approval, then completed, with each agent step its own run.
- **Evaluations:** retrieval 2/2; agent 1/2, where the second case is built to fail; workflow reliability 1/1.
- **Key at rest:** neither the Anthropic key nor the MCP token appears in any file of the host's state.

This is a real AppBoundry host running locally, not appboundry.com. The hosted service runs released AppBoundry
runtimes, and these host changes are on an unmerged branch.
