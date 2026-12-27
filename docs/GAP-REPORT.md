# Workshop: architectural gap report

What was built, what is proven and how, and what is still missing, across FeltKit, FeltDB, AppPort, AppPort
Services, AuthBoundry and AppBoundry. Written 2026-12-27, after merging all work to each repository's `main`.

The running log with every finding's evidence is [`GAPS-AND-FRICTION.md`](GAPS-AND-FRICTION.md). This report is the
summary and the verdict.

## Bottom line

- **Workshop works on FeltKit's own server**, end to end, with a real Claude model, and is covered by tests.
- **Workshop builds for AppBoundry and runs on a real AppBoundry host** with real Claude:
  - chat with streaming;
  - workspace keys in host custody;
  - learning, and contextual reuse on and off;
  - authenticated MCP tools;
  - knowledge/RAG with citations;
  - a capability tool proposed and approved through `agenttasks@1`;
  - a workflow with an approval step;
  - evaluations.

  To get there, three missing host interfaces had to be built in AppBoundry and FeltKit, and one more gap (G13,
  services in actions) was found and closed by the extended run.
- **It is not running on appboundry.com.** The hosted service runs released AppBoundry runtimes. The new host code is
  merged to `main` but not released, and no deploy was made. Under the brief's own rule ("do not treat local success
  as hosted proof"), hosted verification is **not done**.

## Merged

| Repository | `main` now | Work merged |
|---|---|---|
| rkendel1/feltkit | `0c579af` | `1be9adf` vector search + workspace models; `2629c08` AppBoundry secrets/model@2 guest; `0d7be1d` credentialed `ctx.fetch`, granted-origin egress, `ctx.model.catalog`; merge with upstream `main` (one import conflict, resolved); `0c579af` services in actions (G13) |
| rkendel1/appboundry | `50b95a8` | `9fea656` secrets@1, model@2, streamed deltas; `bac5e83` workspace credentials on egress, secret audiences, `model.catalog`; merge with upstream `main` (no conflicts); `50b95a8` services in actions (G13) |
| rkendel1/workshop | `main` (new) | the whole application, vendoring FeltKit built from `0c579af` |

How it was merged:

- `gh` is not authenticated in this session, so no pull requests were opened. Each `main` was **fast-forwarded by a
  direct push**, after merging upstream `main` into the branch and re-running the tests.
- Workshop had no `main`, only `claude/workshop-build`, which is still the repository's default branch on GitHub.
  Changing the default branch is a GitHub setting I cannot change from here.

## Test results on the merged code

| Suite | Command | Result |
|---|---|---|
| FeltKit, full | `npm test` in `packages/sdk` | 1555 tests: **1547 pass**, 6 skipped, **1 fail**. The failure is `generation.test.ts` "real provider", where the AI Gateway answered HTTP 402 (insufficient credit). That is the environment's account, not code; it failed the same way before any change here. |
| AppBoundry host, full | `npx vitest run packages/appboundry-host` | 561 tests: **491 pass**, 66 skipped, **4 fail**. The same 4 fail on unmodified code (checked by stashing all changes): `cross-runtime-conformance`, `identity-declarations` (CLI), `sleep` ×2, `transactions` (operator retry). They exercise the command-line tool and process lifecycle. |
| FeltKit, AppBoundry/egress/secrets/services/vector/workspace suites after G13 | `node --import tsx --import ./test/isolate-env.ts --test …` | 191 tests: **190 pass**, 1 skipped (needs `ANTHROPIC_API_KEY`) |
| Workshop | `node --import tsx --test tests/contextual-reuse.test.ts tests/capabilities.test.ts` | **7/7 pass** |
| Workshop, real Claude | `tests/contextual-reuse.anthropic.test.ts` (`claude-sonnet-5-6`) | **pass**, 22.7 s |
| Workshop on an AppBoundry host, real Claude | `npx tsx tests/appboundry/workshop-on-appboundry.mts` | **pass**, all sections (providers, chat, learning, reuse, MCP, knowledge, capability tool, workflow, evaluations); output in [`evidence/appboundry-host-run.md`](evidence/appboundry-host-run.md) |

Tests were checked against deliberately broken code (mutation checks). Each of these regressions made its test fail:

- the global reuse switch ignored;
- the project boundary leaking;
- the stream wiring removed;
- the secret-audience check removed.

## 1. Implemented and verified

"Verified" means a test or recorded run shows it. Where only one runtime was exercised, the row says which.

| Capability | Where it lives | Evidence |
|---|---|---|
| **Contextual reuse**: the 13-step puppies → business ideas → OFF → ON flow | Workshop `feltkit/context.ts`, `chat.ts`, `turn.ts` | `contextual-reuse.test.ts`; real Claude: `contextual-reuse.anthropic.test.ts` and `evidence/real-anthropic-contextual-reuse.md`; also on the AppBoundry host |
| Reuse controls and lifecycle | Workshop | `contextual-reuse.test.ts`: <br>• gate order global → conversation → project → agent; <br>• project and agent scopes; <br>• per-person and per-workspace isolation; <br>• exclude a conversation; <br>• inspect, dismiss, correct, revoke, forget-by-conversation; <br>• source attribution on every item |
| Global switch takes precedence | Workshop `reuseGate` | tested; mutation-checked; shown with real Claude locally and on the host (0 items offered when off) |
| Bring your own provider, keys never exposed | FeltKit `ctx.model.generate({ using })`, `ctx.secrets` | `workspace-model.test.ts`: <br>• streamed; <br>• recorded with source `workspace`; <br>• another workspace refused; <br>• a member without `secrets.use` refused; <br>• key absent from every state file. <br>Workshop `capabilities.test.ts`. Browser check: key not in the page. |
| Streaming chat | FeltKit server SSE; AppBoundry streamed deltas | browser screenshots; host run: 268–313 deltas before the result |
| Vector search (`ctx.db.vectorSearch`) | FeltKit | `vector-search.test.ts` (7); Workshop retrieval and evaluation tests |
| Knowledge / RAG with citations | Workshop (hybrid lexical + semantic) | `capabilities.test.ts` "knowledge"; browser: agent answer with [K1] citations; on the host: ingested by host jobs, answer cited `refunds.md §1`, project isolation |
| MCP tools with approval | Workshop `connections.ts` + `shared/mcp.ts` | `capabilities.test.ts` "tools"; on the host, the agent's tool call succeeded against a server that answers 401 without the token |
| Credentialed egress: token goes only to its audience | FeltKit `ctx.fetch({ credential })`; AppBoundry `net.fetch` with a workspace credential | FeltKit `workspace-model.test.ts`; AppBoundry `workspace-egress.test.ts` (audience, workspace, forged header, redirect, no audience) |
| Workspace secret custody on AppBoundry (`secrets@1`) | AppBoundry `secrets.ts` | `workspace-secrets.test.ts` (6); cross-layer `feltkit-workspace-model.test.ts`; key-at-rest scan in the host run: 0 files |
| Workspace models on AppBoundry (`model@2`, `model.catalog`) | AppBoundry `model.ts`, `host.ts` | cross-layer test; host run (16 models listed with the workspace key) |
| Background learning on AppBoundry | AppBoundry job runner (existing) | host run: extraction job completed, 2 items with provenance |
| Workflows (agent → approval → condition → agent), runs, schedules | Workshop on FeltKit Graphs | `capabilities.test.ts` "workflows"; browser screenshots 18–19; on the host: waited for approval, then completed |
| Evaluations (retrieval, context relevance and leaks, answers, workflows) | Workshop `evals.ts` | `capabilities.test.ts` "evaluations"; browser: 2/2; on the host: retrieval 2/2, agent 1/2 (second case built to fail), workflow 1/1 |
| Capability tools through proposals, approved by the person | Workshop `turn.ts`; FeltKit `ctx.agent`; AppBoundry `agenttasks@1` | `capabilities.test.ts` "tools"; on the host: proposed by Claude, nothing changed before approval, approved through `agentActions("approve")`, then ran as the person |
| Services in an action (read-only) on AppBoundry | FeltKit guest and artifact host; AppBoundry host | AppBoundry `action-services.test.ts`; FeltKit `actions-appboundry.test.ts`; on the host: ingestion reads the uploaded file |
| Runs and traces | Workshop `runs.ts` | browser screenshot 22; host run: 6 runs recorded |
| Permissions | Workshop roles; FeltKit access; host checks | tests of members, viewers, other workspaces and `secrets.use` throughout |
| UI: dashboard, onboarding, and all nine sections | Workshop `src/` | `docs/evidence/screens/` (12 screenshots, real Claude, FeltKit server) |

## 2. Implemented, not fully verified

| What | What is missing from the proof |
|---|---|
| **Everything on appboundry.com** | Nothing has been deployed. Needs: <br>• an AppBoundry release containing `50b95a8`, installed on the hosted service; <br>• the operator's `APPBOUNDRY_SECRETS_KEY`; <br>• network grants for each MCP server's origin; <br>• an organization deploy token approved by a person on the portal. |
| The web UI on the AppBoundry host | The frontend is in the artifact (6 files), but no browser session was run against the host. Screenshots are from FeltKit's server. |
| Semantic retrieval with a real embeddings model | Only an Anthropic key was available, and Anthropic has no embeddings API. Semantic vectors were tested against a loopback OpenAI-compatible server. The default path, lexical vectors, is deterministic and tested. |
| Providers other than Anthropic | OpenAI, Ollama, OpenCode and custom are tested against loopback servers speaking their real wire formats, not live services. |
| Sign-in on AppBoundry | FeltKit's built-in accounts (`/api/auth/*`) are not served by an artifact host. On appboundry.com people would sign in through AuthBoundry. Not exercised; the host run used an operator-provisioned workspace. |

## 3. Flaky or incomplete

- **Schedules' timing** (G9). Pinned AppPort Services 0.26 ignores an injected clock, so the test checks the queued job
  and runs its function directly. It does not wait for the real timer.
- **The FeltKit "real provider" test** depends on AI Gateway credit (HTTP 402 here).
- **AppBoundry's 4 pre-existing failures** (CLI and process tests). They are not caused by this work, but they are not
  green either.
- **FeltKit vector search is an exact scan.** It is bounded at 50,000 records per search, so it is correct but not
  indexed. Fine for a workspace's knowledge; not for very large corpora.

## 4. Missing (not built), by owning layer

| # | Gap | Owner | Effect on Workshop |
|---|---|---|---|
| G1b | Indexed / approximate vector search, and `vector_search` over FeltDB's HTTP API (it exists only in the embedded runtimes) | FeltDB | none functionally; scale limit above |
| G5 | `app.agent` (eve agents) refused on AppBoundry | AppBoundry / FeltKit | Workshop does not use eve agents; its agents are its own records plus a turn engine |
| G7 | AppPort Services' Anthropic catalog is a closed, stale list | AppPort Services | built around: FeltKit passes model ids through and lists the provider's own models |
| F3 | `temperature` forwarded to models that refuse it; the 400 is classified as retryable | AppPort Services | built around: sent only when a person sets it |
| G8 | Messages are text only (no image or document parts) | AppPort Services | attachments limited to text files; images and PDFs are refused with a reason |
| G9 | No `ctx.services.schedules`; 0.27 (which fixes the job clock) unpublished | FeltKit / AppPort Services | built around with self-re-arming delayed jobs |
| G10 | No MCP client in AppPort (server only) | AppPort | built around: a minimal client in Workshop over `ctx.fetch`. Candidate to move to AppPort. |
| G14 | Service writes from an action: allowed on FeltKit's server (file upload), not on AppBoundry; the build does not flag it | FeltKit | none (Workshop writes services only from mutations); a portability trap for other apps |
| F5 | Zero collections → AppBoundry build fails with an empty list of issues | FeltKit | none (friction) |
| — | Release: FeltKit's version is still 0.6.14 (Workshop vendors a tarball built from `main`); AppBoundry is not released | owners | blocks a normal `npm install` and the hosted deploy |

## 5. Intentionally unsupported

These are refusals by design, kept as they are:

- **No secret value inside an AppBoundry artifact.** `ctx.secrets.withSecret` is refused there; the host uses the key
  on the app's behalf.
- **No credential to an origin it wasn't registered for**, and none at all for a secret without an audience.
- **No redirects followed while a credential is attached.**
- **No `ctx.fetch` in an artifact unless the app opts in** (`egress.artifact: "granted-origins"`), and then only to
  origins the deployment's operator grants.
- **No silent fallback to the deployment's model.** Workspace-model calls use new operation names, so an older host
  refuses them instead of answering with its own model.
- **Durable work runs as a real, current person.** A job queued by a principal that no longer resolves is refused.

## Gaps closed during this work, by layer

| Gap | Layer | Change |
|---|---|---|
| G1 | FeltKit | `ctx.db.vectorSearch` and the `vectors` collection option, on every FeltDB backend and in the AppBoundry guest |
| G2, G6 | FeltKit | `ctx.model.generate({ using })`, `ctx.model.embed`, `ctx.model.models`, keyed by workspace custody |
| G3 | AppBoundry + FeltKit | `model@2` and streamed model deltas for actions |
| G4 | AppBoundry + FeltKit | `secrets@1`: sealed per-workspace custody with versions, revocation and audit |
| G11 | FeltKit + AppBoundry | secret audiences; `ctx.fetch({ credential })`; granted-origin egress with workspace credentials |
| G12 | FeltKit + AppBoundry | `ctx.model.catalog()` / `model.catalog` |
| G13 | FeltKit + AppBoundry | an action reads the services (read-only, bound to its principal); found by the extended host run |

All changes are additive. Existing apps and artifacts are unaffected: the suites above pass, apart from the failures
listed, which are unchanged.

## Next steps, in order

1. Release FeltKit (with `0c579af`) and AppBoundry (with `50b95a8`). Then point Workshop at the published FeltKit
   instead of the vendored tarball.
2. Install that AppBoundry runtime on the hosted service. Set `APPBOUNDRY_SECRETS_KEY` there.
3. Approve a deploy token on appboundry.com, deploy `workshop.app`, grant MCP origins, and repeat the host run and a
   browser walkthrough against the hosted URL. That is the hosted proof this report cannot yet claim.
4. FeltKit: flag a service write from an action in the AppBoundry build (G14).
5. Upstream items in AppPort Services (G7, F3, G8, G9) and AppPort (G10).
