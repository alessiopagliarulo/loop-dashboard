/**
 * AUC and bootstrap helpers of the leakage experiment, against hand-computed values.
 */

import { describe, expect, it } from "vitest";

// scripts/ml/leakage-eval.mjs is imported by explicit relative path, like tests/lib/dedup/shared.test.ts.
import { auc, aucDiffCi, aucWithCi } from "../../../scripts/ml/leakage-eval.mjs";

describe("auc", () => {
  it("counts the share of positive-negative pairs ranked correctly", () => {
    // Pairs (pos, neg): (0.35,0.1) win, (0.35,0.4) loss, (0.8,0.1) win, (0.8,0.4) win -> 3/4.
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBe(0.75);
  });

  it("counts ties as half", () => {
    expect(auc([0.5, 0.5], [0, 1])).toBe(0.5);
    expect(auc([0.2, 0.5, 0.5], [0, 0, 1])).toBe(0.75);
  });

  it("is null when only one class is present", () => {
    expect(auc([0.1, 0.9], [1, 1])).toBeNull();
    expect(auc([], [])).toBeNull();
  });
});

describe("aucWithCi", () => {
  const scores = [0.1, 0.4, 0.35, 0.8, 0.2, 0.7, 0.6, 0.3, 0.9, 0.05];
  const labels = [0, 0, 1, 1, 0, 1, 0, 1, 1, 0];

  it("reports the point AUC and a percentile interval that contains it", () => {
    const r = aucWithCi(scores, labels, { reps: 2000, seed: 7 });
    expect(r.auc).toBe(auc(scores, labels));
    expect(r.ci95).not.toBeNull();
    const [lo, hi] = r.ci95 as [number, number];
    expect(lo).toBeLessThanOrEqual(r.auc as number);
    expect(hi).toBeGreaterThanOrEqual(r.auc as number);
    expect(hi).toBeLessThanOrEqual(1);
    expect(r.reps).toBe(2000);
    expect(r.valid_resamples).toBeGreaterThan(1900);
    expect(r.valid_resamples).toBeLessThanOrEqual(2000);
  });

  it("is deterministic for a seed", () => {
    expect(aucWithCi(scores, labels, { reps: 500, seed: 3 })).toEqual(aucWithCi(scores, labels, { reps: 500, seed: 3 }));
  });

  it("gives [1, 1] for perfectly separated scores", () => {
    const r = aucWithCi([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1], { reps: 500, seed: 1 });
    expect(r.auc).toBe(1);
    expect(r.ci95).toEqual([1, 1]);
  });
});

describe("aucDiffCi", () => {
  const labels = [0, 0, 1, 1, 0, 1];
  const good = [0.1, 0.2, 0.8, 0.9, 0.3, 0.7];
  const reversed = good.map((s) => 1 - s);

  it("is exactly zero for identical score sets", () => {
    const r = aucDiffCi(good, good, labels, { reps: 500, seed: 1 });
    expect(r.diff).toBe(0);
    expect(r.ci95).toEqual([0, 0]);
    expect(r.excludes_zero).toBe(false);
  });

  it("pairs the resamples, so a perfect vs reversed ranking differs by exactly 1 every time", () => {
    const r = aucDiffCi(good, reversed, labels, { reps: 500, seed: 1 });
    expect(r.diff).toBe(1);
    expect(r.ci95).toEqual([1, 1]);
    expect(r.excludes_zero).toBe(true);
  });
});
