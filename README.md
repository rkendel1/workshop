# workshop

A FeltKit application: a shared workspace where people and an agent work together toward a mission.
It starts from **Launch a Business** (five workstreams from customer discovery to go-to-market, with starter
tasks and hypotheses to test) and shows what FeltKit gives an application: workspaces, members and invitations,
live shared state, work on Boards, a durable knowledge and decision log, a history of every change, and an agent
that does real work under the workspace's rules and asks before it changes the plan. Each environment keeps all of
its state in one FeltDB instance, the agent's sessions included.

## Quick start

```bash
npm install
npm run dev
```

`npm run dev` prints the app's address (port 3000 unless it is taken), Studio's link, and the agent's state:

```
  App        http://localhost:3000
  Dashboard  http://localhost:3000/_feltkit/#token=…
  State      …/.feltkit/development/state
  [eve:crew] server listening …
```

- Sign in as a development user (**Ada**, **Lin**), with an e-mail address and a password, or with a one-time
  link or code: in development, e-mail goes to a local inbox that `feltkit dev` prints.
- Create a workspace, start from **Launch a Business**, then follow **Next** on the home screen: activate the
  agent, invite someone (open the invitation link in another browser or a private window and sign in as Lin),
  and ask the agent for something.
- **The agent's model.** By default it uses `openai/gpt-5-mini` through Vercel AI Gateway: set
  `AI_GATEWAY_API_KEY` before `npm run dev` (or change the model in `agent/agent.ts`). Without a key, run it with
  `CREW_AGENT_MODEL=deterministic npm run dev`: a scripted test model that makes fixed choices through the same
  tools, authorization and approvals, and says so in what it records.

Development state lives in `.feltkit/development/` (ignored by git). Delete that folder to start over.

## What's in the project

| Path | What |
|---|---|
| `feltkit/app.ts` | Roles, workspaces (`auth.tenant`), sign-in, services, the agent (`eve`), the collections |
| `feltkit/workspace.ts` | Setup and the mission, workstreams, Mission Control (`overview`) and its next-step rules |
| `feltkit/boards.ts` | The work: FeltKit Boards, one board per workspace (workstreams are channels, tasks are threads) |
| `feltkit/knowledge.ts`, `decisions.ts` | Context with its source and standing; the decision log (revisits supersede, never erase) |
| `feltkit/work.ts` | The agent's view of the work (adding a task needs a person's approval) |
| `feltkit/activity.ts` | The timeline: the workspace's audit trail and Boards' history, merged |
| `agent/` | The workspace agent (eve): `agent.ts`, `instructions.md`, its tools (one per capability), `channels/eve.ts` |
| `src/` | The web app (React): Home, Work, Context, Decisions, Agent, Activity, Team |
| `native/` | The iOS and Android app (React Native, `npx feltkit build ios`) |
| `shared/rules.ts` | What both UIs decide (permissions, error wording) |
| `tests/` | Tests against real FeltDB, real authorization |

## How it works

- **Everything belongs to a workspace.** Every collection is per workspace (`{ tenant: true }`): a member sees
  exactly their workspace, and a removed member is refused on their next call. Roles are per workspace: owners and
  admins manage people and the agent, members work, viewers read.
- **Shared, live, and safe to change together.** The screens are live queries: a change by anyone (or the agent)
  re-renders every member's screen. A write that read something another member changed since is refused
  (`CONFLICT`), never silently overwritten; the mission and workstreams also take the `version` you saw.
- **Evidence, not percentages.** Progress on Home is a count of records: verified findings, decisions in force,
  tasks done with their result. Starter content is labelled as hypotheses and examples and cannot be verified;
  only a person verifies what was found, and the record says who and when.
- **The agent works, under rules.** It is an [eve](https://www.npmjs.com/package/@appport/eve) agent that FeltKit
  builds, runs and supervises (`feltkit({ eve })`); its sessions are stored in FeltDB and survive restarts. In a
  workspace it is a member with the `agent` role, activated by an owner or admin. It acts only through this app's
  capabilities (`agent/lib/feltkit-capabilities.json`, generated), as itself, under a grant from the person it
  works with: it can never do what that person could not. Adding a task or changing a workstream's status is
  `approval: "required"`: the agent pauses (durably), any member who may make that change approves the exact call,
  and AppPort records the approval.
- **Change behaviour in the dashboard, not the code.** Studio (the Dashboard link `npm run dev` prints) is where
  an operator configures the environment: Services → Configuration holds variables (Crew reads `AGENT_GUIDANCE`,
  standing instructions the agent follows from its next turn), Models picks the provider and model for FeltKit's
  own agent features, and Credentials keeps keys in FeltKit's custody. None of it needs a code change or a
  redeploy. Operators hold the app-level `operator` role (Ada in development; `npx feltkit operator grant` in
  production); workspace owners cannot change the whole environment.
- **History is recorded as it happens.** The timeline is the workspace's audit trail (`app.auditTrail`) and
  Boards' event log, written in the same transaction as each change.

## Testing

```bash
npm test
```

runs `tests/**/*.test.ts`. Each `createTestApp()` gets its own temporary FeltDB instance:

```ts
const t = await createTestApp();
const { id: tenant } = await t.provisionTenant("Launch", { id: "ada", roles: ["person"] });
await t.as("ada", { tenant }).mutation(api.workspace.setup, { title: "Launch", outcome: "…", template: "blank" });
await t.close();
```

## Deploying

FeltKit doesn't host your app; it builds what you run, for the way you want to run it:

| Target | What runs | Data |
|---|---|---|
| `container` (default) | Everything in one container | FeltDB state on a volume |
| `hosted` | A separate app container | Managed FeltDB, hosted for you, from the artifact's contract (it declares AppPort Services' collections too) |
| `self-hosted` | A separate app container | A FeltDB server you operate (`feltdb-server`), in this app's namespace |
| `vercel` | Vercel's container runtime (beta), scaling with traffic | Managed FeltDB, or your FeltDB server with `--data self-hosted` |

Each target's `DEPLOY.md` spells out its contract: what to set, where state lives and how to
recover it, what stops startup, and how to upgrade and roll back. A target never changes where
state is stored: the container target refuses `FELTDB_URL`, and the others refuse to start
without their FeltDB settings.

1. **Check what production needs.**

   ```bash
   npx feltkit readiness --env production
   ```

2. **Build and verify.** It asks which target (or pass `--target container`, `hosted`, `self-hosted` or `vercel`):

   ```bash
   npm run deploy
   ```

   This builds the backend and frontend, boots the production build against throwaway state
   to prove it serves, and writes `.feltkit/deploy/` with a `Dockerfile`, `docker-compose.yml`,
   `fly.toml`, `.env.example` (exactly the variables it needs) and `DEPLOY.md`. Each deploy
   replaces it, keeping production state a previous run kept inside it. It prints the commands
   to run next.

3. **Run it.** Everything in one container:

   ```bash
   docker compose -f .feltkit/deploy/docker-compose.yml up --build
   ```

   Or with Node, from the artifact (data in its `.feltkit/production`):

   ```bash
   cd .feltkit/deploy
   ```

   ```bash
   npm ci --omit=dev
   ```

   ```bash
   npm start
   ```

   With Managed FeltDB (`--target hosted`), create the app and its key from the artifact's
   contract (`npx feltdb init-managed --contract .feltkit/deploy/feltdb.contract.json
   --runtime-scopes minimal`), put `FELTDB_URL`, `FELTDB_APPLICATION_ID` and `FELTDB_TOKEN` in
   `.feltkit/deploy/.env`, then run the same `docker compose` command. With your own FeltDB
   server (`--target self-hosted`), create a key for the app's namespace (`feltdb-server keys
   create --keys <keys.json> --name workshop --namespace workshop --scope state:read,state:write`) and
   put `FELTDB_URL` and `FELTDB_TOKEN` in `.env`. On Vercel (`--target vercel`), create the app in
   Managed FeltDB (`npx feltdb init-managed --contract .feltkit/deploy/feltdb.contract.json
   --runtime-scopes minimal`, which writes `.env.local`), then run `npx feltkit vercel deploy`. It links
   the Vercel project the first time, uploads only the settings the deployment needs, deploys, and
   signs you in: it prints the app's URL, your session token, and a one-time link to production
   Studio. On Cloudflare (`--target cloudflare`), the same with `npx feltkit cloudflare deploy`
   (Docker must be running: wrangler builds the image locally). Either container refuses to start without its
   settings, and checks the database answers, so it never keeps data on its own disk. For
   Fly.io, plain Docker, or other hosts, follow `.feltkit/deploy/DEPLOY.md`.

   Open <http://localhost:3000>.

4. **Sign in.** Production has no development sign-in (Ada and Lin are for development). Anyone can create an
   account (`auth.accounts` in `feltkit/app.ts`); an account is a `person`, and what a person may do comes from
   their role in each workspace: whoever creates a workspace owns it, and owners and admins invite others as
   admin, member or viewer. Passwords are stored only as a scrypt hash, in the app's own FeltDB. To close
   sign-up, set `signUp: false`; to use your own login instead, see `auth.authenticate`.

   Sign-in in production: e-mail and password, and GitHub or Google through FeltKit's sign-in broker, work as
   they are. The e-mailed link and code appear once mail can be delivered: set `MAILPORT_URL` (and
   `MAILPORT_API_KEY`) for your Mailerport service, and `CREW_MAIL_FROM` for the sender.

   The agent runs in the same container, supervised by FeltKit, with its sessions under the same state
   volume. Give it its model key (`AI_GATEWAY_API_KEY` for the default model), or set
   `CREW_AGENT_MODEL=deterministic` to run the scripted test model.

   Operators and scripts can still get a session token without an account:
   `npx feltkit session create --env production --type user --id <id> --role <role>` in the
   project's folder (it uses the deployment's FeltDB settings from `.env.local`). For the
   one-container Docker run, use a one-off container on the same volume while the app's container
   is stopped:

   ```bash
   docker run --rm -v workshop-data:/data workshop node node_modules/@feltdb/feltkit/bin/feltkit.js session create --env production --type user --id you --role person
   ```

5. **Manage it.** On Vercel, production Studio is on (at `/_feltkit/` of your app). Run
   `npx feltkit manage` for a one-time sign-in link, or use **Manage in production Studio** on
   the Settings page of your local Studio (`npm run dev`), which also shows where production's data
   is and links to the live app.

**Production settings** (from your secret manager, never in the repository). With one
container, none is required:

| Variable | What it's for |
|---|---|
| `FELTDB_URL`, `FELTDB_APPLICATION_ID`, `FELTDB_TOKEN` | Managed FeltDB (`--target hosted`) |
| `FELTDB_URL`, `FELTDB_TOKEN` | Your FeltDB server (`--target self-hosted`) |
| `FELTKIT_WEBHOOK_PRIVATE_NETWORKS` | `1` lets webhooks reach receivers on private networks (refused by default outside development) |
| `FELTKIT_API_KEY_VERIFIER_KEY` | Hosted and self-hosted: 32+ random bytes (`openssl rand -base64 32`). In one container it is generated once and kept beside the state on the volume |
| `FELTKIT_CREDENTIAL_<ID>` | Credential values, e.g. `FELTKIT_CREDENTIAL_ANTHROPIC` for `credential-ref:anthropic`. Keys you entered in Studio are development-only and are not deployed |
| `FELTKIT_STATE_DIR` | Where local state lives (the container image uses `/data/state`, on the volume) |
| `FELTKIT_OPERATOR_KEY` | Optional: signs operator sign-ins for production Studio |
| `FELTKIT_PORT`, `PORT` | The port to listen on, exactly (`--port` wins over both, `FELTKIT_PORT` over `PORT`). Unset: the first free port from 3000 |

**Production Studio.** Studio isn't served in production unless `FELTKIT_DASHBOARD=1`. Then
operators sign in with a one-time grant you create on the host
(`npx feltkit operator grant --id <id> --role <role> --env production`). Production Studio
is for operating the app; data edits and service configuration stay development tools.
To move non-secret configuration between environments, use
`npx feltkit config export` and `npx feltkit config import <file> --env production --dry-run`.

To deploy on Managed FeltDB, where no host keeps state, start from
`npm create feltkit@latest <dir> -- --template managed`; its README walks through setup.

## Commands

npm scripts:

| Script | Runs |
|---|---|
| `npm run dev` | `feltkit dev`: backend, frontend, Studio and hot reload |
| `npm test` | `feltkit test`: the tests, against isolated test environments |
| `npm run build` | `feltkit build`: bundle the backend, build the frontend, verify the bundle |
| `npm run build:<surface>` | build for one surface: `web`, `ios`, `android` (from `native/App.tsx`), `extension` (browser extension), `appboundry` (signed artifact) |
| `npm start` | `feltkit start`: run the production build |
| `npm run deploy` | `feltkit deploy`: build a verified deployment artifact |
| `npm run deploy:<target>` | the same for one target, without the question: `appboundry`, `appboundry-self-hosted`, `container`, `hosted`, `self-hosted`, `vercel`, `cloudflare`, `fly` |
| `npm run inspect` | `feltkit inspect`: status, state location, functions, services, recent activity |
| `npm run typecheck` | `tsc --noEmit` |

Every `feltkit` command (run as `npx feltkit <command>`; `--help` on any of them for its options):

| Command | What it does |
|---|---|
| `dev [--port 3000]` | Development environment: backend, frontend, Studio, hot reload |
| `build` | Bundle the backend, build the frontend, load the bundle to verify it |
| `start [--port $PORT]` | Run the production build (the `production` environment) |
| `test [files…]` | Run `tests/**/*.test.ts` against isolated test environments |
| `deploy [--out <dir>]` | Build, verify the production build boots, write a Node/Docker artifact |
| `inspect [--json]` | What the app is, where its state lives, and what it's doing |
| `readiness [--env production]` | What an environment has and lacks before production, with fixes |
| `model show` / `model set` | Show or choose the model that makes agent decisions |
| `credential set` / `status` / `remove` | Store an API key (from a hidden prompt or stdin, never an argument), see where each credential comes from, or erase one |
| `config export` / `import` | Move non-secret configuration (variables, webhook endpoints, …) between environments |
| `session create` / `list` / `revoke` | Sessions for agents and service accounts |
| `operator grant` | A one-time production Studio sign-in for an operator |
| `codegen` | Regenerate `feltkit/_generated/api.ts` |
| `contract` | Write the FeltDB application contract (Managed FeltDB) |
| `doctor` | Check Node, dependencies and running servers for problems |
| `skills install` / `check` | Add or validate the FeltKit skills for coding agents (Claude Code) |

## Using a coding agent

```bash
npx feltkit skills install
```

adds the FeltKit skills to `.claude/skills/`, so Claude Code knows how to build, test and
operate this app.

## When something's wrong

- `npx feltkit doctor` checks Node, dependencies and running servers.
- `npx feltkit inspect` shows the environment's state, functions and recent errors.
- Studio → **Activity** shows every operation: who ran it, what was decided, and what FeltDB
  committed.
- Errors carry a code (`FORBIDDEN`, `INVALID_ARGUMENT`, `NOT_FOUND`, …) and usually a hint with
  the fix.

FeltKit documentation ships with the package: `npx feltkit docs` lists it (guarantees, transactions,
security, agents, path to production, backup) and `npx feltkit docs <name>` prints one. The same files
are in `node_modules/@feltdb/feltkit/docs/`, and online at
<https://cdn.jsdelivr.net/npm/@feltdb/feltkit/docs/README.md>.
