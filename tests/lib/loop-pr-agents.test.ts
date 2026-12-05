/**
 * Which pull requests wake the loop's PR agents (the Auditor and Demo).
 *
 * Only loop PRs do: a `claude/` branch in the repo itself, opened by the loop's own
 * identity. The owner's hand-made PRs, including ones from their own Claude Code
 * sessions that also name a branch `claude/...`, get the plain CI checks and no agent,
 * because every agent run spends the owner's Claude subscription.
 *
 * The job `if:` is evaluated here with lib/loop-guard.ts's small interpreter for the
 * slice of GitHub's expression syntax it uses, so these cases exercise the real guard, not a copy of it.
 * The author half is pinned to LOOP_AUTHOR_PATTERNS in loop-inflight.mjs, the one
 * definition of "the loop's own identity" the in-flight detection also uses.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

import { LOOP_AUTHOR_PATTERNS, isLoopAuthor } from "../../config/loop-template/files/loop-inflight.mjs";
import { evaluateIf as evaluate } from "../../lib/loop-guard";

const WORKFLOWS_DIR = join(__dirname, "..", "..", "config/loop-template/workflows");
const PR_AGENTS = ["claude-audit.yml", "claude-demo.yml"];
const PR_TRIGGERS = ["pull_request", "pull_request_target", "push"];

type Job = { if?: string; steps?: unknown[] };
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };

function load(file: string): Workflow {
  const doc = yaml.load(readFileSync(join(WORKFLOWS_DIR, file), "utf8")) as Record<string, unknown>;
  // js-yaml reads a bare `on:` key as the boolean true.
  return { on: (doc.on ?? doc.true) as Record<string, unknown>, jobs: doc.jobs as Record<string, Job> };
}

/* ------------------------------------------------------------------ */
/* The cases                                                           */
/* ------------------------------------------------------------------ */

const REPO = "acme/shop";

function prEvent(headRef: string, author: string, headRepo = REPO) {
  return {
    github: {
      event_name: "pull_request",
      repository: REPO,
      event: { pull_request: { head: { ref: headRef, repo: { full_name: headRepo } }, user: { login: author } } },
    },
  };
}

const runs = (file: string, ctx: Record<string, unknown>) => {
  const jobs = Object.values(load(file).jobs);
  return jobs.some((j) => j.if === undefined || evaluate(j.if, ctx) === true);
};

describe("the loop's PR agents run on loop PRs only", () => {
  for (const file of PR_AGENTS) {
    describe(file, () => {
      it("runs on a loop PR: a claude/ branch the Builder opened", () => {
        expect(runs(file, prEvent("claude/issue-12-csv-export", "claude[bot]"))).toBe(true);
        expect(runs(file, prEvent("claude/issue-12-csv-export", "github-actions[bot]"))).toBe(true);
      });

      it("is skipped on a firstmate fm/ branch", () => {
        expect(runs(file, prEvent("fm/ld-loop-pr-only", "alessiopagliarulo"))).toBe(false);
        expect(runs(file, prEvent("fm/ld-loop-pr-only", "claude[bot]"))).toBe(false);
      });

      it("is skipped on the owner's own branch", () => {
        expect(runs(file, prEvent("fix-typo", "alessiopagliarulo"))).toBe(false);
        expect(runs(file, prEvent("main-hotfix", "alessiopagliarulo"))).toBe(false);
      });

      it("is skipped on a claude/ branch the owner opened (their own Claude Code session)", () => {
        expect(runs(file, prEvent("claude/tidy-readme-x7Qp2", "alessiopagliarulo"))).toBe(false);
      });

      it("is skipped on a claude/ branch from a fork, even one opened by a bot", () => {
        expect(runs(file, prEvent("claude/issue-1", "claude[bot]", "stranger/shop"))).toBe(false);
      });

      it("is skipped on a branch with claude/ in the middle, even when opened by the loop identity", () => {
        expect(runs(file, prEvent("fm/claude/x", "claude[bot]"))).toBe(false);
      });

      it("still runs on a manual workflow_dispatch, which is the owner asking", () => {
        expect(runs(file, { github: { event_name: "workflow_dispatch", repository: REPO, event: {} } })).toBe(true);
      });

      it("guards every job, so no other trigger path reaches an agent either", () => {
        for (const [name, job] of Object.entries(load(file).jobs)) expect(job.if, `${file} ${name}`).toBeTruthy();
      });
    });
  }

  it("agrees with the in-flight detector's definition of the loop's identity", () => {
    const logins = [
      ...LOOP_AUTHOR_PATTERNS.map((p) => `x-${p}-x`),
      "claude[bot]",
      "github-actions[bot]",
      "dependabot[bot]",
      "anthropic-bot",
      "alessiopagliarulo",
      "octocat",
    ];
    for (const file of PR_AGENTS) {
      for (const login of logins) {
        expect(runs(file, prEvent("claude/x", login)), `${file} ${login}`).toBe(isLoopAuthor(login));
      }
    }
  });

  it("every Claude workflow with a PR or push trigger is one of the guarded agents", () => {
    const triggered = readdirSync(WORKFLOWS_DIR)
      .filter((f) => f.startsWith("claude-") && f.endsWith(".yml"))
      .filter((f) => PR_TRIGGERS.some((t) => t in (load(f).on ?? {})))
      .sort();
    expect(triggered).toEqual([...PR_AGENTS].sort());
  });

  it("leaves the plain CI checks on every PR", () => {
    expect("pull_request" in load("repo-tests.yml").on).toBe(true);
    expect(runs("repo-tests.yml", prEvent("fm/ld-loop-pr-only", "alessiopagliarulo"))).toBe(true);
    expect(runs("repo-tests.yml", prEvent("fix-typo", "alessiopagliarulo"))).toBe(true);
    expect(runs("repo-tests.yml", prEvent("claude/issue-12-csv-export", "claude[bot]"))).toBe(true);
    expect(runs("repo-tests.yml", prEvent("claude/issue-1", "claude[bot]", "stranger/shop"))).toBe(true);
  });
});
