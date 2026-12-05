/**
 * Persistent LangGraph checkpointer for the triage agent.
 *
 * A paused triage (the `interrupt()` in `apply_decisions`) lives in the
 * checkpointer. With a MemorySaver it died with the process; with SQLite it is
 * on disk, so a new process that builds the graph against the same file can
 * resume the same `thread_id`.
 *
 * shortcut: on ECS Fargate the task disk is ephemeral, so this survives a
 * process restart but not a task replacement or redeploy. Upgrade to
 * PostgresSaver (or SQLite on EFS) when more than one task runs or pauses must
 * outlive a deploy.
 *
 * No Next.js imports, same as the rest of lib/agent/.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";

import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";

/** `LOOP_CHECKPOINT_DB` wins; ":memory:" is allowed (tests). */
export function checkpointDbPath(): string {
  return process.env.LOOP_CHECKPOINT_DB || path.join(process.cwd(), "data", "triage-checkpoints.db");
}

/** Open (creating if needed) a SQLite checkpointer at `dbPath`. */
export function openCheckpointer(dbPath = checkpointDbPath()): SqliteSaver {
  if (dbPath !== ":memory:") mkdirSync(path.dirname(dbPath), { recursive: true });
  return SqliteSaver.fromConnString(dbPath);
}

let shared: SqliteSaver | undefined;

/** One connection per process, shared by every graph build. */
export function defaultCheckpointer(): SqliteSaver {
  shared ??= openCheckpointer();
  return shared;
}
