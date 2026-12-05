/**
 * The interval and baseline helpers evaluate.mjs adds on top of lib/judge/metrics.ts:
 * a bootstrap CI for ROC AUC, constant-call baselines, and the paired judge-minus-baseline CI.
 */

import { describe, expect, it } from "vitest";

import type { Call, Scored } from "../../../lib/judge/metrics";
// scripts/judge/_shared.mjs is imported by explicit relative path, as evaluate.mjs does.
import { constantBaseline, pairedAgreementDiffCi, rocAucCi } from "../../../scripts/judge/_shared.mjs";

function rows(spec: Array<[Call, Call, number?]>): Scored[] {
  return spec.map(([label, verdict, p], i) => ({ id: String(i), label, verdict, p_approve: p ?? null }));
}

/** 20 rows, approvals scored higher on average but overlapping. */
const MIXED = rows(
  Array.from({ length: 20 }, (_, i): [Call, Call, number] => {
    const label: Call = i % 2 ? "approve" : "not-now";
    const p = label === "approve" ? 0.3 + (i % 7) / 10 : 0.1 + (i % 5) / 10;
    return [label, p >= 0.5 ? "approve" : "not-now", p];
  }),
);

describe("rocAucCi", () => {
  it("is deterministic for a seed and brackets the point estimate", () => {
    const a = rocAucCi(MIXED, 500, 7);
    expect(a).toEqual(rocAucCi(MIXED, 500, 7));
    expect(a.ci95).not.toBeNull();
    const [lo, hi] = a.ci95 as [number, number];
    expect(lo).toBeLessThan(hi);
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(1);
    expect(a.valid_resamples).toBeGreaterThan(450);
    expect(a.valid_resamples).toBeLessThanOrEqual(500);
  });

  it("is [1, 1] for a perfect ranking and null without both classes", () => {
    const perfect = rows([
      ["approve", "approve", 0.9],
      ["approve", "approve", 0.8],
      ["not-now", "not-now", 0.2],
      ["not-now", "not-now", 0.1],
    ]);
    expect(rocAucCi(perfect, 200, 1).ci95).toEqual([1, 1]);
    expect(rocAucCi(rows([["approve", "approve", 0.9]]), 200, 1).ci95).toBeNull();
  });
});

describe("constantBaseline", () => {
  it("scores always-approve and always-not-now, kappa 0 when the owner gave both calls", () => {
    const r = rows([["approve", "approve"], ["approve", "not-now"], ["approve", "approve"], ["not-now", "not-now"]]);
    expect(constantBaseline(r, "approve")).toEqual({ call: "approve", agreement: 0.75, agreement_count: "3/4", cohen_kappa: 0 });
    expect(constantBaseline(r, "not-now")).toEqual({ call: "not-now", agreement: 0.25, agreement_count: "1/4", cohen_kappa: 0 });
  });

  it("kappa is null when the owner gave one class, as summarize reports it", () => {
    expect(constantBaseline(rows([["approve", "not-now"]]), "approve").cohen_kappa).toBeNull();
    expect(constantBaseline(rows([["approve", "not-now"]]), "not-now").cohen_kappa).toBeNull();
  });
});

describe("pairedAgreementDiffCi", () => {
  it("is exactly 0 when the judge is the baseline, and positive when it always agrees", () => {
    const r = rows([["approve", "approve"], ["approve", "approve"], ["not-now", "approve"]]);
    expect(pairedAgreementDiffCi(r, "approve", 300, 3)).toMatchObject({ diff: 0, ci95: [0, 0] });
    const perfect = rows([["approve", "approve"], ["approve", "approve"], ["not-now", "not-now"], ["not-now", "not-now"]]);
    const d = pairedAgreementDiffCi(perfect, "approve", 300, 3);
    expect(d.diff).toBe(0.5);
    expect((d.ci95 as [number, number])[0]).toBeGreaterThanOrEqual(0);
    expect(pairedAgreementDiffCi(perfect, "approve", 300, 3)).toEqual(d);
  });
});
