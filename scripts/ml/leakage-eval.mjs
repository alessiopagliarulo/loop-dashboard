#!/usr/bin/env node
/**
 * Label-leakage experiment on a PR-merge classifier: how much of a "good" ROC AUC
 * comes from fields that are only known once the PR's outcome is already decided.
 *
 * Data: data/judge/pull-requests.jsonl (recorded, committed). Target: merged
 * (merged_at non-null). Open PRs are dropped: their outcome is not known yet, and
 * calling them "not merged" would invent labels.
 *
 * Three arms, same model, same split, same seed:
 *   (a) leaky     - every usable field, including those recorded at or after close
 *   (b) clean     - only fields known when the PR is opened
 *   (c) no_author - clean minus the author identity and its branch proxy, to test the
 *                   earlier "author leak" estimate in docs/ml-results.md
 * Model: L2 logistic regression, full-batch gradient descent from zeros, features
 * standardized on the train rows. Hyperparameters are fixed below and never tuned.
 *
 * Primary split: time-ordered (train on the earliest 70% by created_at, test on the
 * rest), and a training PR must also have closed before the first test PR opened, else
 * its label is from the test period's future; those are dropped and counted. Secondary, clearly labeled: stratified 5-fold CV with pooled out-of-fold
 * scores (not time-ordered, so it ignores drift). Each AUC gets a seeded percentile
 * bootstrap CI over the scored rows, and (a)-(b) and (b)-(c) a paired bootstrap CI:
 * same resample for both arms. The CIs cover test-set sampling only; the fitted model is held fixed.
 *
 * Writes metrics/leakage-eval.json (generated, never hand-edited); docs/ml-results.md
 * reads it.
 *
 * Usage: node scripts/ml/leakage-eval.mjs [--reps=2000] [--seed=1]
 */

import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { bootstrapCi, seededRng } from "../../lib/judge/metrics.ts";
import { PRS_PATH, ROOT, readJsonl } from "../judge/_shared.mjs";

export const OUT_PATH = path.join(ROOT, "metrics", "leakage-eval.json");
const TRAIN_FRACTION = 0.7;
const CV_FOLDS = 5;
const L2 = 0.1;
const LEARNING_RATE = 0.1;
const ITERATIONS = 3000;

/* ------------------------------------------------------------------ */
/* Statistics                                                          */
/* ------------------------------------------------------------------ */

/** ROC AUC (Mann-Whitney, ties count half). labels are 0/1. Null when a class is empty. */
export function auc(scores, labels) {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const p of pos) for (const q of neg) wins += p > q ? 1 : p === q ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

/** Point AUC plus a seeded 95% percentile bootstrap CI over the scored rows. */
export function aucWithCi(scores, labels, { reps, seed }) {
  const rows = scores.map((s, i) => ({ s, y: labels[i] }));
  const stat = (sample) => auc(sample.map((r) => r.s), sample.map((r) => r.y));
  return { auc: auc(scores, labels), ...bootstrapCi(rows, stat, reps, seed) };
}

/** AUC(a) - AUC(b) on the same rows, with a paired bootstrap CI (one resample feeds both arms). */
export function aucDiffCi(scoresA, scoresB, labels, { reps, seed }) {
  const rows = labels.map((y, i) => ({ a: scoresA[i], b: scoresB[i], y }));
  const stat = (sample) => {
    const ys = sample.map((r) => r.y);
    const a = auc(sample.map((r) => r.a), ys);
    const b = auc(sample.map((r) => r.b), ys);
    return a === null || b === null ? null : a - b;
  };
  const a = auc(scoresA, labels);
  const b = auc(scoresB, labels);
  const boot = bootstrapCi(rows, stat, reps, seed);
  const excludesZero = boot.ci95 !== null && (boot.ci95[0] > 0 || boot.ci95[1] < 0);
  return { diff: a === null || b === null ? null : a - b, ...boot, excludes_zero: excludesZero };
}

/* ------------------------------------------------------------------ */
/* Model                                                               */
/* ------------------------------------------------------------------ */

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/** L2 logistic regression on train-standardized features; returns a scoring function. */
export function fitLogistic(X, y) {
  const d = X[0].length;
  const mean = Array.from({ length: d }, (_, j) => X.reduce((s, r) => s + r[j], 0) / X.length);
  const sd = mean.map((m, j) => Math.sqrt(X.reduce((s, r) => s + (r[j] - m) ** 2, 0) / X.length));
  // A column constant in train carries no signal; zero it instead of dividing by 0.
  const scale = (row) => row.map((v, j) => (sd[j] > 0 ? (v - mean[j]) / sd[j] : 0));
  const Z = X.map(scale);
  const w = new Array(d).fill(0);
  let b = 0;
  for (let it = 0; it < ITERATIONS; it++) {
    const gw = w.map((wj) => L2 * wj);
    let gb = 0;
    for (let i = 0; i < Z.length; i++) {
      const err = sigmoid(b + Z[i].reduce((s, v, j) => s + v * w[j], 0)) - y[i];
      for (let j = 0; j < d; j++) gw[j] += (err * Z[i][j]) / Z.length;
      gb += err / Z.length;
    }
    for (let j = 0; j < d; j++) w[j] -= LEARNING_RATE * gw[j];
    b -= LEARNING_RATE * gb;
  }
  return { weights: w, score: (row) => sigmoid(b + scale(row).reduce((s, v, j) => s + v * w[j], 0)) };
}

/* ------------------------------------------------------------------ */
/* Features                                                            */
/* ------------------------------------------------------------------ */

const hours = (from, to) => (Date.parse(to) - Date.parse(from)) / 3_600_000;
const prefix = (pr) => pr.head_ref.split("/")[0];

/** Known when the PR is opened. */
export const CLEAN_FEATURES = {
  author_is_bot: (pr) => (pr.author.endsWith("[bot]") ? 1 : 0),
  repo_supply_chain_optimizer: (pr) => (pr.repo.endsWith("/supply-chain-optimizer") ? 1 : 0),
  builds_proposal: (pr) => (pr.builds_proposal ? 1 : 0),
  linked_issue_count: (pr) => pr.linked_issues.length,
  branch_claude: (pr) => (prefix(pr) === "claude" ? 1 : 0),
  branch_fm: (pr) => (prefix(pr) === "fm" ? 1 : 0),
  branch_fix: (pr) => (prefix(pr) === "fix" ? 1 : 0),
  branch_feat: (pr) => (prefix(pr) === "feat" ? 1 : 0),
  log_title_length: (pr) => Math.log(pr.title.length),
};

/** Recorded at or after the PR closed, so they carry the outcome. */
export const LEAKY_FEATURES = {
  merged_by_present: (pr) => (pr.merged_by ? 1 : 0),
  log_hours_open_to_close: (pr) => Math.log1p(hours(pr.created_at, pr.closed_at)),
};

const LEAKY_REASONS = {
  merged_by_present:
    "merged_by is set by GitHub only when the PR is merged, so it is a copy of the label; it does not exist when the PR is opened.",
  log_hours_open_to_close:
    "closed_at is set by the outcome itself (for a merged PR closed_at == merged_at). How long a PR stayed open is only known once it closed, and merges and abandonments close on different clocks.",
};

const NOT_LEAKY_NOTES = {
  author_is_bot:
    "Kept in the clean arm. The author is fixed when the PR is opened, so it is available at prediction time; it is a strong shortcut (loop PRs by claude[bot] are merged far less often than the owner's own), not leakage.",
  linked_issue_count:
    "Kept. Parsed from the title, body and branch name, which exist at open time. Caveat: the snapshot was taken after close, so an edited body could in principle reflect the outcome.",
  log_title_length:
    "Kept. The title exists at open time, but it is read from the same after-close snapshot, so a title edited after the outcome would carry it.",
};

/** Author identity and the branch prefix only the loop's bot uses (49 of its 49 PRs, plus 4 of the owner's). */
export const AUTHOR_PROXIES = ["author_is_bot", "branch_claude"];

const DROPPED_CONSTANT = {
  state: "Constant ('closed') once open PRs are excluded; also post-outcome.",
  draft: "false on every PR.",
  gate: "null on every PR (no judge gate ran before these PRs opened).",
};

/* ------------------------------------------------------------------ */
/* Experiment                                                          */
/* ------------------------------------------------------------------ */

const round = (x, d = 3) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const roundCi = (ci) => (ci ? ci.map((v) => round(v)) : null);
const balance = (labels) => {
  const merged = labels.filter((y) => y === 1).length;
  return { n: labels.length, merged, not_merged: labels.length - merged, merged_share: round(merged / labels.length) };
};

const matrix = (prs, features) => prs.map((pr) => Object.values(features).map((f) => f(pr)));

/** Scores rows of `test` with a model fit on `train`, for one feature set. */
function fitAndScore(train, test, features) {
  const model = fitLogistic(matrix(train, features), train.map(label));
  return {
    scores: matrix(test, features).map(model.score),
    weights: Object.fromEntries(Object.keys(features).map((k, j) => [k, round(model.weights[j])])),
  };
}

const label = (pr) => (pr.merged_at ? 1 : 0);

/** Per-arm AUC + CI, and the two paired differences, for one set of scored rows. */
function compare(scores, labels, opts) {
  const arm = (s) => {
    const r = aucWithCi(s, labels, opts);
    return { auc: round(r.auc), ci95: roundCi(r.ci95), valid_resamples: r.valid_resamples, reps: r.reps };
  };
  const diff = (x, y) => {
    const d = aucDiffCi(x, y, labels, opts);
    return {
      diff: round(d.diff),
      paired_ci95: roundCi(d.ci95),
      valid_resamples: d.valid_resamples,
      excludes_zero: d.excludes_zero,
      verdict: d.excludes_zero ? "significant difference" : "no significant difference",
    };
  };
  return {
    leaky: arm(scores.leaky),
    clean: arm(scores.clean),
    no_author: arm(scores.no_author),
    diff_leaky_minus_clean: diff(scores.leaky, scores.clean),
    diff_clean_minus_no_author: diff(scores.clean, scores.no_author),
  };
}

/**
 * Time-ordered holdout on rows sorted by created_at: test = the latest (1 - fraction),
 * train = the earlier rows that also closed before the first test PR opened. A train row
 * still open at that moment has a label nobody knew yet, so it is dropped, not kept.
 */
export function timeSplit(sorted, fraction) {
  const cut = Math.floor(sorted.length * fraction);
  const test = sorted.slice(cut);
  const cutoff = Date.parse(test[0].created_at);
  const earlier = sorted.slice(0, cut);
  const train = earlier.filter((pr) => Date.parse(pr.closed_at) < cutoff);
  return { train, test, dropped: earlier.filter((pr) => !train.includes(pr)) };
}

/** Stratified k-fold assignment: each class shuffled with the seed and dealt round-robin. */
function stratifiedFolds(prs, k, seed) {
  const rng = seededRng(seed);
  const fold = new Map();
  for (const cls of [0, 1]) {
    const members = prs.filter((pr) => label(pr) === cls);
    for (let i = members.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [members[i], members[j]] = [members[j], members[i]];
    }
    members.forEach((pr, i) => fold.set(pr, i % k));
  }
  return fold;
}

export function run({ reps = 2000, seed = 1 } = {}) {
  const all = readJsonl(PRS_PATH);
  const resolved = all
    .filter((pr) => pr.state === "closed")
    .sort((x, y) => x.created_at.localeCompare(y.created_at) || x.repo.localeCompare(y.repo) || x.number - y.number);
  const arms = {
    leaky: { ...CLEAN_FEATURES, ...LEAKY_FEATURES },
    clean: CLEAN_FEATURES,
    no_author: Object.fromEntries(Object.entries(CLEAN_FEATURES).filter(([k]) => !AUTHOR_PROXIES.includes(k))),
  };
  const armNames = Object.keys(arms);
  const opts = { reps, seed };

  // Primary: time-ordered holdout.
  const { train, test, dropped } = timeSplit(resolved, TRAIN_FRACTION);
  const testLabels = test.map(label);
  const fits = Object.fromEntries(armNames.map((n) => [n, fitAndScore(train, test, arms[n])]));
  // Direction-free: a feature whose AUC is 0 separates the classes as perfectly as one at 1.
  const singleLeaky = Object.fromEntries(
    Object.entries(LEAKY_FEATURES).map(([k, f]) => {
      const raw = auc(test.map(f), testLabels);
      return [k, { raw_auc: round(raw), separation: round(raw === null ? null : Math.max(raw, 1 - raw)) }];
    }),
  );

  // Secondary: stratified CV, pooled out-of-fold scores.
  const fold = stratifiedFolds(resolved, CV_FOLDS, seed);
  const oof = Object.fromEntries(armNames.map((n) => [n, new Map()]));
  for (let k = 0; k < CV_FOLDS; k++) {
    const tr = resolved.filter((pr) => fold.get(pr) !== k);
    const te = resolved.filter((pr) => fold.get(pr) === k);
    for (const n of armNames) fitAndScore(tr, te, arms[n]).scores.forEach((s, i) => oof[n].set(te[i], s));
  }
  const cvLabels = resolved.map(label);

  return {
    generated_by: "scripts/ml/leakage-eval.mjs",
    data: path.relative(ROOT, PRS_PATH),
    target: "merged (merged_at non-null)",
    seed,
    bootstrap_reps: reps,
    model: {
      kind: "L2 logistic regression, full-batch gradient descent from zero weights, train-standardized features",
      l2: L2,
      learning_rate: LEARNING_RATE,
      iterations: ITERATIONS,
      tuned: false,
    },
    rows: {
      total: all.length,
      excluded_open: all.length - resolved.length,
      used: resolved.length,
      used_balance: balance(cvLabels),
      exclusion_reason: "Open PRs have no outcome yet; labelling them not-merged would invent labels.",
    },
    features: {
      leaky_arm: Object.keys(arms.leaky),
      clean_arm: Object.keys(arms.clean),
      no_author_arm: Object.keys(arms.no_author),
      author_proxies: AUTHOR_PROXIES,
      leaky: Object.keys(LEAKY_FEATURES).map((name) => ({ name, reason: LEAKY_REASONS[name] })),
      not_leaky_notes: NOT_LEAKY_NOTES,
      dropped_constant: DROPPED_CONSTANT,
    },
    primary_time_split: {
      design: `Sorted by created_at; test = the latest ${Math.round((1 - TRAIN_FRACTION) * 100)}%; train = the earliest ${Math.round(TRAIN_FRACTION * 100)}% minus any PR not closed before the first test PR opened (its label would come from the test period).`,
      train_dropped_closed_after_test_start: { ...balance(dropped.map(label)), prs: dropped.map((pr) => `${pr.repo}#${pr.number}`) },
      train: { ...balance(train.map(label)), created_from: train[0].created_at, created_to: train.at(-1).created_at },
      test: { ...balance(testLabels), created_from: test[0].created_at, created_to: test.at(-1).created_at },
      ...compare(Object.fromEntries(armNames.map((n) => [n, fits[n].scores])), testLabels, opts),
      single_leaky_feature_test_auc: singleLeaky,
      weights: Object.fromEntries(armNames.map((n) => [n, fits[n].weights])),
    },
    secondary_stratified_cv: {
      design: `Stratified ${CV_FOLDS}-fold CV over all used rows, out-of-fold scores pooled. NOT time-ordered: trains on later PRs to score earlier ones, so it ignores drift. Secondary only.`,
      ...balance(cvLabels),
      ...compare(Object.fromEntries(armNames.map((n) => [n, resolved.map((pr) => oof[n].get(pr))])), cvLabels, opts),
    },
    ci_scope:
      "Percentile bootstrap over the scored rows with the fitted model held fixed: covers test-set sampling, not training variance.",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name, fallback) => {
    const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? Number(hit.split("=")[1]) : fallback;
  };
  const result = run({ reps: arg("reps", 2000), seed: arg("seed", 1) });
  writeFileSync(OUT_PATH, `${JSON.stringify(result, null, 2)}\n`);
  const p = result.primary_time_split;
  console.log(`wrote ${path.relative(ROOT, OUT_PATH)}`);
  console.log(`train ${JSON.stringify(p.train)}\ndropped ${JSON.stringify(p.train_dropped_closed_after_test_start)}\ntest  ${JSON.stringify(p.test)}`);
  for (const [name, r] of [["time split", p], ["stratified cv", result.secondary_stratified_cv]]) {
    const arms = ["leaky", "clean", "no_author"].map((a) => `${a} ${r[a].auc} ${JSON.stringify(r[a].ci95)}`).join("  ");
    console.log(`${name}: ${arms}`);
    console.log(`  leaky-clean ${JSON.stringify(r.diff_leaky_minus_clean)}`);
    console.log(`  clean-no_author ${JSON.stringify(r.diff_clean_minus_no_author)}`);
  }
}
