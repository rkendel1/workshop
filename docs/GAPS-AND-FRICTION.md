# Workshop: gaps and friction log

The summary and verdict are in [GAP-REPORT.md](GAP-REPORT.md). This is the running log, kept while building Workshop on FeltKit / FeltDB / AppPort / AppBoundry. Each entry says
what was found, the evidence, which layer owns it, and what was done about it. Entries are added as they are
found; nothing here is a plan presented as done.

Status values: **fixed upstream** (a change in the owning layer, with a commit), **built around** (Workshop works
around it; the owning layer still has the gap), **open** (not addressed), **friction** (works, but costs time).

| # | Area | Owner | Status |
|---|---|---|---|
| G1 | Vector search not reachable from FeltKit apps | FeltKit (and FeltDB server) | fixed upstream, merged (FeltKit `main`); indexed search / HTTP API still open in FeltDB |
| G2 | No generation with a workspace's own provider key | FeltKit | fixed upstream, merged (FeltKit `main`) |
| G3 | AppBoundry: actions answered once (no streaming); the model was the deployment's only | AppBoundry + FeltKit | fixed upstream, merged to `main` (appboundry 8af26a8, feltkit d57f56c) — not released or deployed |
| G4 | AppBoundry: no workspace secret custody | AppBoundry + FeltKit | fixed upstream, merged to `main` — not released or deployed |
| G11 | Authenticated MCP on AppBoundry: FeltKit could not map `ctx.fetch` to network@1 granted origins, and the host could not attach a workspace's secret to an outbound request | FeltKit + AppBoundry | fixed upstream, merged to `main` — not released or deployed |
| G12 | The provider catalog came from `@appport/services`, a Node bundle an artifact cannot include | FeltKit + AppBoundry | fixed upstream, merged to `main`: `ctx.model.catalog()`, answered by the host on model@2 |
| G13 | AppBoundry: an action could not read the services (refused in the guest; the build accepted the app, so ingestion failed at run time) | FeltKit + AppBoundry | fixed upstream, merged: actions read the services (read-only) |
| G14 | Service writes from an action: allowed on FeltKit's server (files upload), not on AppBoundry; the build did not flag it | FeltKit | fixed upstream, merged (FeltKit 1260326): the build refuses it, and a write through a helper is refused by name at run time |
| F5 | An app with zero collections fails the AppBoundry build with an empty list of issues | FeltKit | friction |
| G5 | eve agents / `app.agent` / `ctx.agent` refused on AppBoundry | AppBoundry | open |
| G6 | Embeddings only via environment-wide Intelligence selection | FeltKit / AppPort Services | fixed upstream, merged: `ctx.model.embed({ using })` |
| G8 | Generation messages carry text only (no images/documents) | AppPort Services | open (Workshop attaches text files only) |
| G9 | Schedules unreachable from function code; pinned AppPort Services 0.26 jobs ignore an injected clock | FeltKit / AppPort Services | built around (delayed-job re-arming) |
| G10 | No MCP client in AppPort (server only) | AppPort | built around (minimal client in Workshop over FeltKit egress) |
| F4 | Every AppPort capability needs an output (`returns`) schema; an omission fails app load | FeltKit | friction (good rule, surfaced only at load) |
| F1 | Node version: FeltKit needs Node 26; container had 22 | environment | friction |
| V1 | Real provider: Anthropic only (`BENCH_API_KEY`); no embeddings provider key in use | verification | partly open |
| G7 | AppPort Services' Anthropic catalog is a closed, stale list | AppPort Services | built around (FeltKit `using` passes model ids through) |
| F3 | Current Claude models refuse `temperature`; the shared protocol layer forwards it blindly (HTTP 400, classified `provider_error`/UNAVAILABLE) | AppPort Services | built around |
| F2 | Docs ship in the package but are large (≈740 KB); key constraints are scattered | FeltKit docs | friction |

---

## G1. Vector search is not reachable from a FeltKit application

- **Found:** FeltDB core 0.27 has a vector index type (`IndexType 'vector'`, cosine) and `vector_search`
  (`embedded-features.d.ts`), implemented in the embedded runtimes (`file-db.js`, `memory-db.js`). FeltKit's
  `ctx.db` exposes no vector operation, and collection options have no vector declaration.
- **Also:** FeltDB's HTTP client (`http-db`) has no `vector_search`, so even if FeltKit delegated, apps on a FeltDB
  server or Managed FeltDB could not use it. That half is a **FeltDB** gap.
- **Why it matters:** RAG (Knowledge) and contextual reuse both need nearest-neighbour retrieval.
- **Action:** additive FeltKit change on a branch of `rkendel1/feltkit`: collection option
  `vectors: { field: { dimensions } }` and `ctx.db.vectorSearch(collection, { vector, where?, limit, minScore? })`,
  implemented like FeltKit's existing `search` (FK-GAP-006): equality `where` pushed to FeltDB, exact cosine scored
  in FeltKit, bounded scan, same semantics as FeltDB's `vector_search` (`method: "exact"`). Works on every FeltDB
  backend and in the AppBoundry guest. Tenant scoping and presence wrappers updated. Existing apps unaffected
  (new optional option, new method).
- **Still open upstream:** an indexed/approximate vector search in FeltDB, and `vector_search` over FeltDB's HTTP API.

## G2. No way to generate with a workspace's own model provider key

- **Found:** `ctx.model.generate` (FeltKit `runtime/decisions.ts` `ModelHost.generate`) resolves the model from the
  environment's Intelligence selection or a Resolver reference only. `ctx.secrets` (per-workspace, sealed, audited,
  revocable custody) exists, but nothing connects a workspace secret to generation. An app that wants
  "connect your own LLM" must either bypass FeltKit's durable generation records (call AppPort Services'
  `streamGeneration` itself) or use one environment-wide key for everyone.
- **Why it matters:** Workshop's core promise is bring-your-own provider per workspace, without exposing keys and
  with every generation inspectable.
- **Planned action:** additive FeltKit change: `ctx.model.generate({ ..., using: { provider, model, endpoint?, secret } })`
  resolving the key through the caller workspace's `ctx.secrets` custody (tenant-bound, audited), with the same
  durable generation records and a receipt whose source says it was the workspace's key.

## G3. Streaming and model calls on AppBoundry

- **Found (FeltKit docs/APPBOUNDRY.md):** `app.action` builds for AppBoundry since `actions@1`, but "streaming is
  refused" (`POST /api/action/<name>` answers once). `ctx.model` there is `model@1`: a model the *deployment* binds,
  not the application or workspace.
- **Consequence:** on AppBoundry, Workshop chat cannot stream and cannot use a workspace's own key (G2) through the
  host. To be resolved before claiming hosted chat parity.

## G4. `ctx.secrets` is refused in an AppBoundry artifact

- **Found (docs/SECRETS.md "Not yet"):** "Not in an AppBoundry artifact (`ctx.secrets` refuses there): an artifact's
  host has no custody contract for it."
- **Consequence:** per-workspace provider keys cannot be stored on AppBoundry today.

## G5. Agents on AppBoundry

- **Found (docs/APPBOUNDRY.md, table rows 3–6):** `app.agent`, `ctx.agent`, agent tasks/proposals/approvals and
  FeltKit's agent MCP tools are refused at build for AppBoundry; eve agents run on FeltKit's runtime.
- **Consequence:** the crew starter's eve agent and tool-calling-through-proposals run on the FeltKit server
  targets, not inside an AppBoundry artifact.

## G6. Embeddings are environment-wide

- **Found:** AppPort Services' `IntelligenceService.embed` uses the selection stored in configuration for the
  service scope; FeltKit binds that scope to the application environment, not the workspace. The
  `OpenAICompatibleProvider.embed` adapter exists and is exported.
- **Planned action:** with G2, embeddings with a workspace key through the same custody path, reusing the AppPort
  Services adapter instead of writing another HTTP client.

## Friction

- **F1. Node 26.** `create-feltkit` warns that FeltKit supports Node 26+ and the eve agent needs Node ≥ 24 to build;
  the session image had Node 22. Installed Node 26.15.1 from nodejs.org into `/opt/node26`.
- **F2. Documentation size.** 40 docs, ≈740 KB, shipped in the package (good), but constraints that decide
  architecture (e.g. "actions can't stream on AppBoundry", "secrets refused on AppBoundry") are spread across
  GENERATION.md, SECRETS.md and APPBOUNDRY.md rather than one target-capability matrix.

## Verification limits

- **V1. Real provider: Anthropic only.** An OpenAI key for the network proxy was declined; the user directed use of
  `BENCH_API_KEY`, verified to be an Anthropic key (`GET /v1/models` → 200). Real-provider tests use it (stored by
  Workshop through `ctx.secrets`, never printed). Anthropic offers no embeddings API, so **no real embedding model is
  exercised**: semantic vector retrieval is tested against a loopback OpenAI-compatible embeddings server, and the
  default retrieval path is deterministic lexical vectors. Loopback servers speaking the real OpenAI/Anthropic wire
  formats cover failure cases (refused keys, disconnects) that a real provider cannot be made to produce on demand.

## G7. AppPort Services' Anthropic catalog is a closed, stale list

- **Found:** `INTELLIGENCE_CATALOG` lists Anthropic with `modelSelection: "catalog"` and four models
  (`claude-fable-5-1`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-4-5-20251001`). The real API
  (`GET https://api.anthropic.com/v1/models`, 2026-12-27) serves `claude-sonnet-5-6`, `claude-opus-5-6`,
  `claude-fable-5-2`, `claude-haiku-5-5` and more. `IntelligenceService.set` would refuse the current models.
- **Built around:** FeltKit's workspace path (`using`) passes the model id to the provider and adds
  `ctx.model.models()` (the provider's own list), so Workshop offers what the provider actually serves.
- **Owner's fix (not done):** AppPort Services: make Anthropic `free` model selection, or discover models from the provider.

## F3. Sampling parameters per model

- **Found (real API, 2026-12-27):** `claude-sonnet-5-6` answers HTTP 400 `` `temperature` is deprecated for this model``.
  AppPort Services' `streamGeneration` forwards `temperature` whenever it is given; FeltKit classifies the 400 as
  `provider_error` (`UNAVAILABLE`), which reads as transient although retrying cannot succeed.
- **Built around:** Workshop sends `temperature` only when a person sets one on a conversation or an agent, and shows
  the provider's message if the model refuses it.
- **Owner's fix (not done):** AppPort Services: know which sampling parameters each model accepts (or drop refused ones
  with a recorded warning), and classify a 4xx `invalid_request_error` as non-retryable.

## G8. Messages are text only

- **Found:** AppPort Services' `GenerationMessage.content` is a string; there are no image or document parts, for any
  provider protocol. Workshop's chat attachments are therefore text files (text, Markdown, CSV, JSON, HTML) inlined
  into the turn. Images and PDFs are refused with that reason, not silently dropped.
- **Owner's fix (not done):** AppPort Services: content parts in `GenerationMessage`, mapped per protocol.

## G9. Schedules from application code, and the job clock

- **Found:** AppPort Services has recurring schedules (`schedules.create`), but FeltKit gives function code
  `ctx.services.jobs` (with `runAt`) and no `ctx.services.schedules`; and a schedule runs as its creator with no
  application payload of Workshop's own. Separately, `@appport/services` 0.26.0 (the version FeltKit pins,
  `>=0.26 <0.27`) does not pass `createServices({ now })` to its job service, so a test clock cannot make a delayed
  job due; the source repository (0.27.0, unpublished) does.
- **Built around:** workflow schedules are delayed jobs that start the run and arm the next one; a job whose `due` no
  longer matches the workflow does nothing, so rescheduling never doubles runs. Tests verify the queued job and run
  the job's function directly; job timing itself is AppPort Services' to prove.
- **Owner's fix (not done):** publish AppPort Services 0.27 and widen FeltKit's range; consider `ctx.services.schedules`.

## G10. No MCP client in AppPort

- **Found:** `@appport/mcp` exposes an application as an MCP server (`createMcpServer`), with no client. Off-the-shelf
  MCP SDK clients call the network with the platform `fetch`, bypassing FeltKit's egress policy (SSRF for
  user-supplied URLs).
- **Built around:** `shared/mcp.ts`, a minimal Streamable HTTP client (initialize, tools/list, tools/call) whose
  transport is `ctx.fetch`. Candidate to move to AppPort.

## AppBoundry, in its own words (rkendel1/appboundry docs/artifact-runtime.md, 2026-12-27)

- `model@1`: "**The deployment owns the model.** … A guest cannot name another model, endpoint, protocol or credential:
  anything else in its request is ignored." → a per-workspace key cannot be used, and an unknown field is silently
  ignored (so a newer guest asking for a workspace key would get the deployment's model unless the operation is new).
- "**Not streamed.** The guest ABI answers a host operation once"; Known limits: "An action asked for as a stream is
  answered with its one result; events it emits while running are not delivered."
- Custody: AppPort Services `SecretCustody` says "implemented by the HOST"; `appboundry-host/src/file-storage.ts` has
  only `fileStorageCustody`, a read-only resolver for the operator's storage grant.
- `feltkit build --target appboundry` on Workshop refused: `ctx.fetch` (connections.ts, the MCP client) and
  `localeCompare` (context.ts; fixed: ordering is now explicit).

## Closing AppBoundry's gaps (slices 1 and 2 done)

The user chose to close AppBoundry's gaps before hosting. Done, tested, pushed on branches:

- **rkendel1/appboundry `claude/workspace-secrets-model2-streaming` (9fea656)**
  - `secrets@1`: workspace secret custody in the host (`src/secrets.ts`): AES-256-GCM under the operator's
    `APPBOUNDRY_SECRETS_KEY`, version/workspace/application bound as authenticated data, host-only collections,
    versions, rotation, revocation, audit; workspace from the verified principal; values never returned to the guest.
  - `model@2`: `model.generateWith`, `model.embed`, `model.models` with the workspace's key, resolved host-side;
    endpoints limited to the provider's own or operator-listed hosts; recorded with `source: "workspace"`.
  - Streaming: model text deltas delivered to an action asked for as a stream, before its one result.
  - Tests: `workspace-secrets.test.ts` (6, including a mutation check of the stream wiring) and
    `feltkit-workspace-model.test.ts` (a FeltKit-built artifact: key kept, used, isolated, never in state, `withSecret`
    refused). Host suite: 486 pass; 10 failures identical on unmodified code (they need a built CLI).
- **rkendel1/feltkit `claude/workshop-vector-search-workspace-models` (2629c08)**: guest `ctx.secrets` and
  `ctx.model.generate({ using })` / `embed` / `models` on the new operations; the build declares `secrets@1` /
  `model@2`. The cross-layer test caught `ctx.secrets` missing from the action context; fixed.

Still open before Workshop can be hosted on AppBoundry:

- **G11** (above). Workshop's MCP client uses `ctx.fetch`; the artifact build refuses it, correctly. AppBoundry's
  `network@1` already supports operator-granted origins (`origins: "granted"`), but FeltKit has no mapping for it, and
  no host operation attaches a workspace secret (an MCP bearer token) to an outbound request.
- Merge and release of the two branches; an AppBoundry runtime with them installed on the hosted service; an
  organization deploy token, approved by a person on appboundry.com.

## F5. Zero collections

A FeltKit app with no collections fails `buildAppBoundry` with "The collections cannot form a FeltDB state contract:"
and an empty list. Found with a minimal test fixture (Workshop itself has 15 collections). Either an empty contract
should be valid or the error should say to declare one.

## Slice 3: authenticated egress (G11) and the catalog (G12) — done on branches

- **Secrets have an audience.** A secret can be registered with the one origin it may be sent to. Without one, it is
  never sent over the network. Workshop registers each MCP token with its server's origin.
- **FeltKit:** `ctx.fetch(url, { credential: { secret } })`. On FeltKit's server the runtime checks the audience,
  resolves the secret under `secrets.use` (audited) and attaches it, and never follows a redirect while a credential
  is attached. With `feltkit({ egress: { artifact: "granted-origins" } })`, an AppBoundry build declares one network@1
  destination, `fetch` (`origins: "granted"`, workspace credential), and the guest maps `ctx.fetch` to `net.fetch`.
  Without that option the build still refuses `ctx.fetch`.
- **AppBoundry:** a destination may declare `credential.source: "workspace"` (needs `secrets@1`). `net.fetch` then takes
  a secret reference: the host checks the caller's workspace, `secrets.use` and the audience, then attaches the value.
  The guest still cannot set the credential header, and a grant cannot attach a deployment credential to such a
  destination.
- **Catalog:** `ctx.model.catalog()` (FeltKit runtime, and the host's `model.catalog` on model@2). Workshop's
  `providers.catalog` and `providers.connect` are now actions that ask for it.
- **Evidence:** `docs/evidence/appboundry-host-run.md`.
- **Tests:**
  - AppBoundry `workspace-egress.test.ts`: audience, workspace, forged header, no audience.
  - FeltKit `workspace-model.test.ts`: the same checks on FeltKit's server, plus redirects. A mutation check confirmed
    the test fails when the audience check is removed.

Note for anyone testing an artifact host by hand: jobs run as the person who queued them, re-resolved at run time,
so a test must use a provisioned workspace, not an ad-hoc principal. This is correct behaviour, not a gap.

## G13 / G14. The services in an action (found by the extended host run)

- **Found:** ingestion on the AppBoundry host failed every document with "ctx.services in an action is not available
  in an AppBoundry artifact". FeltKit's guest refused `ctx.services` in actions, and AppBoundry's host had no service
  path for actions. The build accepted the app, so the refusal surfaced only at run time, as a failed document.
- **Fixed (G13):** an action gets the same read-only services as a query (files, notifications, configuration reads).
  AppBoundry performs them bound to the action's verified principal with writes refused; FeltKit's artifact host does
  the same. Tests: AppBoundry `action-services.test.ts`; FeltKit `actions-appboundry.test.ts` (its old refusal test
  became a read-only test). The new host test caught a missing binding in the first version of the fix.
- **G14, fixed (FeltKit 1260326):** on FeltKit's own server an action may upload files; on AppBoundry it may not (a
  write belongs in a mutation the action calls). The AppBoundry build now refuses a service write in an action's own
  handler, and accepts the same write in a mutation. A write reached through a helper, which the build cannot see, is
  refused when it runs, with the same reason. Tests in `actions-appboundry.test.ts`; a mutation check confirmed the
  build test fails without the check. Workshop still builds (no false positive).
