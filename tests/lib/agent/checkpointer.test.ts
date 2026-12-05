/**
 * A paused triage survives a "restart": the graph and its checkpointer are
 * thrown away, rebuilt from the same SQLite file, and the same thread resumes
 * to completion. Fake deps only: no network, no model calls.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { Command, isInterrupted } from "@langchain/langgraph";

import { openCheckpointer } from "../../../lib/agent/checkpointer";
import { buildTriageGraph } from "../../../lib/agent/graph";
import type { BacklogItem, TriageDeps } from "../../../lib/agent/types";

const REPO = { owner: "acme", repo: "widgets" };

function item(number: number): BacklogItem {
  return {
    number,
    title: `issue ${number}`,
    body: "",
    labels: [],
    createdAt: "2026-01-01T00:00:00Z",
    url: `https://github.com/acme/widgets/issues/${number}`,
  };
}

function fakeDeps() {
  const calls = { backlog: 0, assess: 0 };
  const deps: TriageDeps = {
    async listBacklog() {
      calls.backlog += 1;
      return [item(1), item(2)];
    },
    async assessBatch(batch) {
      calls.assess += 1;
      return batch.map((b) => ({
        number: b.number,
        recommendation: "approve" as const,
        reason: "fake",
        confidence: 0.9,
      }));
    },
    async applyAction() {},
  };
  return { deps, calls };
}

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("persistent checkpointer", () => {
  it("resumes a paused thread after the graph and checkpointer are recreated", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "triage-ckpt-"));
    const dbPath = path.join(dir, "checkpoints.db");
    const config = { configurable: { thread_id: "triage-restart" } };

    // Process 1: run to the interrupt, then drop everything.
    const first = fakeDeps();
    let saver: ReturnType<typeof openCheckpointer> | undefined = openCheckpointer(dbPath);
    let graph: ReturnType<typeof buildTriageGraph> | undefined = buildTriageGraph(first.deps, {
      checkpointer: saver,
    });
    const paused = await graph.invoke({ repo: REPO, limit: 10 }, config);
    expect(isInterrupted(paused)).toBe(true);
    saver.db.close();
    saver = undefined;
    graph = undefined;

    // Process 2: fresh graph + fresh checkpointer on the same file.
    const second = fakeDeps();
    const graph2 = buildTriageGraph(second.deps, { checkpointer: openCheckpointer(dbPath) });
    const done = await graph2.invoke(
      new Command({
        resume: [
          { number: 1, action: "approve" as const },
          { number: 2, action: "decline" as const },
        ],
      }),
      config,
    );

    expect(isInterrupted(done)).toBe(false);
    expect(done.actions.map((a: { summary: string }) => a.summary)).toEqual([
      '#1 → add label "approved"',
      '#2 → add label "declined"',
    ]);
    // Resumed from the checkpoint, not restarted: no second fetch or model call.
    expect(second.calls).toEqual({ backlog: 0, assess: 0 });
  });
});
