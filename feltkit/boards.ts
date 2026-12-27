/**
 * The workspace's work: FeltKit Boards, per workspace. Workstreams are channels; tasks and discussions are
 * threads; claims, dependencies, progress, results, follow-ups and the work's history are Boards'. Every
 * operation is a function `boards:<op>` (the browser calls them through `api.boards`), and the agent-facing ones
 * are AppPort capabilities `boards.*`. docs: node_modules/@feltdb/feltkit/docs/BOARDS.md.
 */
import { defineBoards } from "@feltdb/feltkit/boards";
import { app } from "./app.js";

export const boards = defineBoards(app, { tenant: true, claimTtlMs: 30 * 60_000 });
