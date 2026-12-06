/**
 * A paused triage JOB survives a dashboard restart, not just its checkpoint.
 *
 * "Restart" here is vi.resetModules(): every module (the job store, the shared
 * checkpointer connection) is evaluated again against the same SQLite file, so
 * nothing held in module memory carries over. Fake deps only: no network.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { BacklogItem, TriageDeps } from "../../lib/agent/types";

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
  const calls = { backlog: 0, assess: 0, apply: 0 };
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
    async applyAction() {
      calls.apply += 1;
    },
  };
  return { deps, calls };
}

/** Fresh copies of every module, with realDeps() swapped for fakes. */
async function boot(deps: TriageDeps) {
  vi.resetModules();
  vi.doMock("../../lib/agent/deps", async (orig) => ({
    ...(await orig<typeof import("../../lib/agent/deps")>()),
    realDeps: () => deps,
  }));
  return {
    agent: await import("../../lib/agent"),
    jobs: await import("../../lib/triage-jobs"),
  };
}

let dir: string | undefined;
const prevDb = process.env.LOOP_CHECKPOINT_DB;
afterEach(() => {
  vi.doUnmock("../../lib/agent/deps");
  if (prevDb === undefined) delete process.env.LOOP_CHECKPOINT_DB;
  else process.env.LOOP_CHECKPOINT_DB = prevDb;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("triage job store across a restart", () => {
  it("lists and resumes a paused job by id after the modules are reloaded", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "triage-jobs-"));
    process.env.LOOP_CHECKPOINT_DB = path.join(dir, "checkpoints.db");

    // Process 1: run to the interrupt and park the job.
    const first = fakeDeps();
    const p1 = await boot(first.deps);
    const id = "triage-restart-job";
    const session = await p1.agent.startTriage({ repo: REPO, limit: 10, threadId: id });
    const now = Date.now();
    p1.jobs.adoptTriageSession(
      {
        id,
        projectKey: "widgets",
        repo: REPO,
        limit: 10,
        status: "awaiting-decisions",
        backend: "fake",
        model: "fake",
        createdAt: now,
        updatedAt: now,
        haltedAt: now,
        proposals: session.proposals,
        decisions: [],
        actions: [],
        applied: false,
      },
      session,
    );
    expect(first.calls).toMatchObject({ backlog: 1, assess: 1 });

    // Process 2: nothing in memory, same file on disk.
    const second = fakeDeps();
    const p2 = await boot(second.deps);

    const listed = p2.jobs.latestTriageJobForProject("widgets");
    expect(listed?.id).toBe(id);
    expect(listed?.status).toBe("awaiting-decisions");
    expect(listed?.proposals.map((p) => p.number)).toEqual([1, 2]);

    const done = await p2.jobs.resumeTriageJob(id, [
      { number: 1, action: "approve" },
      { number: 2, action: "decline" },
    ]);
    expect(done.status).toBe("done");
    expect(done.actions.map((a) => a.summary)).toEqual([
      '#1 → add label "approved"',
      '#2 → add label "declined"',
    ]);
    // Resumed from the checkpoint, not re-run, and dry run wrote nothing.
    expect(second.calls).toEqual({ backlog: 0, assess: 0, apply: 0 });
    expect(p2.jobs.getTriageJob(id)?.status).toBe("done");
  });

  it("refuses (410) a parked job whose checkpoint is missing instead of starting over", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "triage-jobs-"));
    process.env.LOOP_CHECKPOINT_DB = path.join(dir, "checkpoints.db");
    const fake = fakeDeps();
    const p = await boot(fake.deps);
    const now = Date.now();
    p.jobs.adoptTriageSession(
      {
        id: "triage-no-checkpoint",
        projectKey: "widgets",
        repo: REPO,
        limit: 10,
        status: "awaiting-decisions",
        backend: "fake",
        model: "fake",
        createdAt: now,
        updatedAt: now,
        proposals: [],
        decisions: [],
        actions: [],
        applied: false,
      },
      undefined,
    );
    await expect(
      p.jobs.resumeTriageJob("triage-no-checkpoint", [{ number: 1, action: "approve" }]),
    ).rejects.toMatchObject({ httpStatus: 410 });
    expect(fake.calls).toEqual({ backlog: 0, assess: 0, apply: 0 });
  });

  it("keeps a failed run's error message across a reload", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "triage-jobs-"));
    process.env.LOOP_CHECKPOINT_DB = path.join(dir, "checkpoints.db");
    const broken = fakeDeps();
    broken.deps.listBacklog = async () => {
      throw new Error("GitHub said no");
    };
    const p1 = await boot(broken.deps);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = p1.jobs.startTriageJob({ projectKey: "widgets", repo: REPO, limit: 10 });
    await vi.waitFor(() => expect(p1.jobs.getTriageJob(id)?.status).toBe("error"));
    quiet.mockRestore();

    const p2 = await boot(fakeDeps().deps);
    expect(p2.jobs.getTriageJob(id)).toMatchObject({
      status: "error",
      error: "GitHub said no",
      errorStatus: 502,
    });
  });

  it("lets exactly one of two concurrent applies through after a reload", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "triage-jobs-"));
    process.env.LOOP_CHECKPOINT_DB = path.join(dir, "checkpoints.db");
    const p1 = await boot(fakeDeps().deps);
    const id = "triage-double-apply";
    const session = await p1.agent.startTriage({ repo: REPO, limit: 10, threadId: id });
    const now = Date.now();
    p1.jobs.adoptTriageSession(
      {
        id,
        projectKey: "widgets",
        repo: REPO,
        limit: 10,
        status: "awaiting-decisions",
        backend: "fake",
        model: "fake",
        createdAt: now,
        updatedAt: now,
        haltedAt: now,
        proposals: session.proposals,
        decisions: [],
        actions: [],
        applied: false,
      },
      session,
    );

    const second = fakeDeps();
    const p2 = await boot(second.deps);
    const decisions = [{ number: 1, action: "approve" as const }];
    const results = await Promise.allSettled([
      p2.jobs.resumeTriageJob(id, decisions, true),
      p2.jobs.resumeTriageJob(id, decisions, true),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ httpStatus: 409 });
    expect(second.calls.apply).toBe(1);
  });
});
