# Workshop on an AppBoundry host (real Claude)

Workshop built as an AppBoundry artifact (`npx feltkit build --target appboundry`), run on AppBoundry's host from
rkendel1/appboundry `claude/workspace-secrets-model2-streaming` (compiled), with a real Anthropic key as the workspace's
own provider. Script: `tests/appboundry/workshop-on-appboundry.mts`. Run 2026-12-27, from this repository:

```
[18:28:44] workspace provisioned: tnt_1abedd80ce5ca35bc2e4ec94 role: owner
[18:28:44] catalog from the host (model.catalog): openai, anthropic, opencode, ollama, custom
[18:28:44] provider test (model.models with the workspace key, host-side): true 16 models
[18:28:52] puppies answer: 2963 chars, 268 streamed deltas
[18:28:55] jobs 1 [{"type":"workshop.extract","status":"completed"}]
[18:28:55] learned: [
  'Is reading extensively about puppy training.',
  'Is adopting two puppies next month.'
]
[18:29:01] reuse on — offered: 2 cited: 2
[18:29:01] answer: Based on what you've mentioned before, here are three ideas. I've leaned toward dog-related ones, but tell me your skills, budget, and available hours and I can tailor them.  1. **Puppy training coaching.** You mentioned reading extensively about puppy training [C1], so you may already know a lot of
[18:29:04] reuse off — enabled: false context sources: 0 reason: Contextual reuse is off in your settings.
[18:29:04] MCP over net.fetch (granted origin, workspace token attached by the host): true [ 'get_weather', 'create_ticket' ]
[18:29:06] agent tool call on AppBoundry: [ 'my66mqd37e373cddb943:get_weather:succeeded' ] | It's sunny and 21°C in Lisbon right now.
[18:29:06] runs recorded: 6 kinds: extraction,agent,chat
[18:29:06] state files scanned: 3; files containing either key: 0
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
- **Key at rest:** neither the Anthropic key nor the MCP token appears in any file of the host's state.

This is a real AppBoundry host running locally, not appboundry.com. The hosted service runs released AppBoundry
runtimes, and these host changes are on an unmerged branch.
