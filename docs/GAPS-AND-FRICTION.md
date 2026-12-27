# Workshop: gaps and friction log

A running log, kept while building Workshop on FeltKit / FeltDB / AppPort / AppBoundry. Each entry says
what was found, the evidence, which layer owns it, and what was done about it. Entries are added as they are
found; nothing here is a plan presented as done.

Status values: **fixed upstream** (a change in the owning layer, with a commit), **built around** (Workshop works
around it; the owning layer still has the gap), **open** (not addressed), **friction** (works, but costs time).

| # | Area | Owner | Status |
|---|---|---|---|
| G1 | Vector search not reachable from FeltKit apps | FeltKit (and FeltDB server) | fixing upstream (FeltKit) |
| G2 | No generation with a workspace's own provider key | FeltKit | planned upstream fix |
| G3 | Streaming actions / model calls refused or limited on AppBoundry | AppBoundry | open |
| G4 | `ctx.secrets` refused on AppBoundry | AppBoundry / AppPort Services | open |
| G5 | eve agents / `app.agent` / `ctx.agent` refused on AppBoundry | AppBoundry | open |
| G6 | Embeddings only via environment-wide Intelligence selection | FeltKit / AppPort Services | planned with G2 |
| F1 | Node version: FeltKit needs Node 26; container had 22 | environment | friction |
| V1 | Real provider: Anthropic only (`BENCH_API_KEY`); no embeddings provider key in use | verification | partly open |
| G7 | AppPort Services' Anthropic catalog is a closed, stale list | AppPort Services | built around (FeltKit `using` passes model ids through) |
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
