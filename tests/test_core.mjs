// Strategy Arena - WP-04 Automated Node v24 Test Suite
// Simulates 500 rounds across L1-L5, verifying scoring, Margin Call, LP Redemption,
// L5 overfit trap penalty, level progression, and weak-spot weighted routing.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  createDefaultProfile, buildChecks,
  selectNextEpisode,
  buildQuestionSpec,
  evaluateSubmission,
  simulateSurvivalPath,
  updateProfileAfterRound,
  exportRoundMarkdown,
} from '../web/js/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.resolve(__dirname, '../web/data/episodes.js');

// Load window.STRATEGY_ARENA_BUNDLE in isolated VM
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(bundlePath, 'utf8'), ctx);
const bundle = ctx.window.STRATEGY_ARENA_BUNDLE;
assert.ok(bundle && Array.isArray(bundle.episodes) && bundle.episodes.length >= 180, 'Bundle loaded');

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// 1. Test L1-L5 basic evaluation & zero NaN across 500 simulated rounds
const rng = makeRng(20261215);
let profile = createDefaultProfile();
let totalRounds = 0;

for (let i = 0; i < 500; i++) {
  const level = (i % 5) + 1;
  const ep = selectNextEpisode(bundle, profile, { level, rng });
  const spec = buildQuestionSpec(ep, level, bundle.strategies);

  assert.equal(spec.level, level);
  assert.ok(spec.candidate_ids.length >= 4);
  if (level === 5) {
    assert.ok(spec.candidate_ids.includes('overfit_micro_alpha'), 'L5 must include overfit trap');
  }

  let submission = {};
  if (level === 1) {
    submission = { pick: spec.candidate_ids[Math.floor(rng() * spec.candidate_ids.length)] };
  } else if (level === 2) {
    submission = {
      pick: spec.candidate_ids[0],
      veto: spec.candidate_ids[spec.candidate_ids.length - 1],
    };
  } else if (level === 3) {
    const w = {};
    spec.candidate_ids.forEach((id) => {
      w[id] = 1 / spec.candidate_ids.length;
    });
    submission = {
      regime_guess: ep.reveal.dominant_regime,
      confidence: 0.7,
      weights: w,
    };
  } else {
    const w0 = { [spec.candidate_ids[0]]: 0.5, [spec.candidate_ids[1]]: 0.5 };
    const w6 = { [spec.candidate_ids[1]]: 0.5, [spec.candidate_ids[2]]: 0.5 };
    const w12 = { [spec.candidate_ids[0]]: 0.4, [spec.candidate_ids[2]]: 0.6 };
    submission = {
      regime_guess: ep.reveal.dominant_regime,
      confidence: 0.7,
      step_weights: { 0: w0, 6: w6, 12: w12 },
    };
  }

  const res = evaluateSubmission(ep, level, submission, bundle.strategies);
  assert.ok(Number.isFinite(res.score) && res.score >= 0 && res.score <= 100, `Valid score ${res.score}`);
  assert.ok(Array.isArray(res.user_nav_curve) && res.user_nav_curve.length >= 13);

  profile = updateProfileAfterRound(profile, {
    episode: ep,
    level,
    submission,
    evalResult: res,
  });
  totalRounds++;
}
assert.equal(totalRounds, 500);
assert.equal(profile.total_rounds, 500);
console.log('[PASS] 1. 500-round L1-L5 simulation: 0 NaN, all scores in [0,100]');

// 2. Test Margin Call trigger under liquidity_crunch with high leverage (low_beta_bab + mean_reversion)
const crunchEpisodes = bundle.episodes.filter((e) => e.reveal.dominant_regime === 'liquidity_crunch');
assert.ok(crunchEpisodes.length > 0, 'Has liquidity_crunch episodes');
let marginCallCount = 0;
for (const ep of crunchEpisodes) {
  const sim = simulateSurvivalPath(
    ep,
    { 0: { low_beta_bab: 0.6, mean_reversion: 0.4 } },
    bundle.strategies
  );
  if (!sim.survived && sim.failure_reason === 'margin_call') {
    marginCallCount++;
  }
}
assert.ok(marginCallCount >= 1, `Expected Margin Call in liquidity_crunch, got ${marginCallCount}`);
console.log(`[PASS] 2. Margin Call survival constraint verified (${marginCallCount}/${crunchEpisodes.length} crunch episodes triggered)`);

// 3. Test LP Redemption Freeze trigger under sustained underperformance / deep drawdown
let lpRedemptionTriggered = false;
const syntheticStressEp = {
  id: 'ep_stress_lp',
  future_months: 18,
  future_engine: {
    nfci_path: Array(18).fill(-0.2), // Calm funding so Margin Call does not fire first
    strategy_monthly_returns: {
      cash_tbill: Array(18).fill(0.002),
      classic_60_40: Array(18).fill(0.025),
      equity_value: Array(18).fill(-0.025),
    },
  },
  reveal: { dominant_regime: 'goldilocks', secondary_regimes: [], source: 'synthetic' },
};
const lpSim = simulateSurvivalPath(syntheticStressEp, { 0: { equity_value: 1.0 } }, bundle.strategies);
if (!lpSim.survived && lpSim.failure_reason === 'lp_redemption') {
  lpRedemptionTriggered = true;
}
assert.ok(lpRedemptionTriggered, 'Expected LP Redemption Freeze to trigger');
console.log(`[PASS] 3. LP Redemption Freeze verified (triggered at T+${lpSim.failure_month}M)`);

// 4. Test L5 overfit_micro_alpha trap penalty (>15% weight triggers warning + -15 penalty)
const epForL5 = bundle.episodes[0];
const l5Spec = buildQuestionSpec(epForL5, 5, bundle.strategies);
const safeId = l5Spec.candidate_ids.find((id) => id !== 'overfit_micro_alpha');
const resTrap = evaluateSubmission(
  epForL5,
  5,
  {
    regime_guess: epForL5.reveal.dominant_regime,
    confidence: 0.9,
    step_weights: { 0: { overfit_micro_alpha: 0.5, [safeId]: 0.5 } },
  },
  bundle.strategies
);
assert.equal(resTrap.overfit_trap_triggered, true, 'L5 overfit trap must trigger');
assert.equal(resTrap.breakdown.overfit_penalty, -15, 'L5 overfit penalty must be -15');
console.log(`[PASS] 4. L5 overfit_micro_alpha trap verified (penalty=${resTrap.breakdown.overfit_penalty}, score=${resTrap.score})`);

// 5. Test Level Progression L1 -> L2 -> L3 -> L4 -> L5 with expert answers
let progProfile = createDefaultProfile();
assert.equal(progProfile.unlocked_level, 1);

// Outcome oracle alone earns at most 30. Independent checks required.
for (let k = 0; k < 8; k++) {
  const ep = bundle.episodes[k];
  const spec = buildQuestionSpec(ep, 1, bundle.strategies);
  const best = spec.candidate_ids
    .map((id) => ({ id, s: ep.future_engine.strategy_summary_12m[id].composite_score }))
    .sort((a, b) => b.s - a.s)[0].id;
  assert.equal(evaluateSubmission(ep, 1, { pick: best }, bundle.strategies).score, 30);
  const q = buildChecks(ep,1,spec.candidate_ids);
  const sub = {pick:best,signal:q.signal.answer,risk:q.risk.answer};
  const ev = evaluateSubmission(ep,1,sub,bundle.strategies);
  assert.equal(ev.score, 100);
  progProfile = updateProfileAfterRound(progProfile, { episode: ep, level: 1, submission: sub, evalResult: ev });
}
assert.equal(progProfile.unlocked_level, 2, 'Should unlock L2');

// Pass L2 (10 rounds, best pick + worst veto)
for (let k = 10; k < 20; k++) {
  const ep = bundle.episodes[k];
  const spec = buildQuestionSpec(ep, 2, bundle.strategies);
  const ranked = spec.candidate_ids
    .map((id) => ({ id, s: ep.future_engine.strategy_summary_12m[id].composite_score, dd: ep.future_engine.strategy_summary_12m[id].max_dd }))
    .sort((a, b) => b.s - a.s);
  const worst = [...ranked].sort((a, b) => (a.s - 0.35 * a.dd) - (b.s - 0.35 * b.dd))[0].id;
  const q = buildChecks(ep,2,spec.candidate_ids);
  const sub = { pick: ranked[0].id, veto: worst,signal:q.signal.answer,risk:q.risk.answer };
  const ev = evaluateSubmission(ep, 2, sub, bundle.strategies);
  assert.equal(ev.score, 100);
  progProfile = updateProfileAfterRound(progProfile, { episode: ep, level: 2, submission: sub, evalResult: ev });
}
assert.equal(progProfile.unlocked_level, 3, 'Should unlock L3');

// Pass L3 (10 rounds, right regime conf=0.9 + best strategy weight=100%)
for (let k = 20; k < 30; k++) {
  const ep = bundle.episodes[k];
  const spec = buildQuestionSpec(ep, 3, bundle.strategies);
  const ranked = spec.candidate_ids
    .map((id) => ({ id, s: ep.future_engine.strategy_summary_12m[id].composite_score }))
    .sort((a, b) => b.s - a.s);
  const sub = {
    regime_guess: ep.reveal.dominant_regime,
    confidence: 0.9,
    weights: { [ranked[0].id]: 1.0 },
  };
  const ev = evaluateSubmission(ep, 3, sub, bundle.strategies);
  progProfile = updateProfileAfterRound(progProfile, { episode: ep, level: 3, submission: sub, evalResult: ev });
}
assert.equal(progProfile.unlocked_level, 4, 'Should unlock L4');

// Pass L4 (6 consecutive survived rounds >= 70)
let l4Passes = 0;
for (let k = 30; k < bundle.episodes.length && l4Passes < 6; k++) {
  const ep = bundle.episodes[k];
  const spec = buildQuestionSpec(ep, 4, bundle.strategies);
  const ranked = spec.candidate_ids
    .map((id) => ({ id, s: ep.future_engine.strategy_summary_12m[id].composite_score }))
    .sort((a, b) => b.s - a.s);
  const sub = {
    regime_guess: ep.reveal.dominant_regime,
    confidence: 0.9,
    step_weights: { 0: { [ranked[0].id]: 0.7, cash_tbill: 0.3 } },
  };
  const ev = evaluateSubmission(ep, 4, sub, bundle.strategies);
  if (ev.survived && ev.score >= 70) {
    progProfile = updateProfileAfterRound(progProfile, { episode: ep, level: 4, submission: sub, evalResult: ev });
    l4Passes++;
  }
}
assert.equal(progProfile.unlocked_level, 5, 'Should unlock L5');
console.log('[PASS] 5. Full progression L1 -> L2 -> L3 -> L4 -> L5 verified');

// 6. Test weak-spot weighted router bias
const weakProfile = createDefaultProfile();
weakProfile.regime_mastery = {
  goldilocks: 95,
  reflation: 95,
  stagflation: 10, // Very weak
  deflation_bust: 95,
  liquidity_crunch: 95,
  choppy_range: 95,
};
let stagCount = 0;
const routerRng = makeRng(999);
for (let i = 0; i < 200; i++) {
  const ep = selectNextEpisode(bundle, weakProfile, { level: 3, rng: routerRng });
  if (ep.reveal.dominant_regime === 'stagflation') stagCount++;
}
assert.ok(stagCount > 55, `Weak regime stagflation should be heavily oversampled, got ${stagCount}/200`);
console.log(`[PASS] 6. Weak-spot weighted router verified (stagflation drawn ${stagCount}/200 times)`);

// 7. Test Markdown export
const md = exportRoundMarkdown(epForL5, 5, { regime_guess: 'stagflation', confidence: 0.7, step_weights: { 0: { tsmom: 1 } } }, resTrap, bundle);
assert.ok(md.includes('# Strategy Arena 复盘笔记') && md.includes('市场语言解码'));
console.log('[PASS] 7. Markdown export verified');

console.log('WP-04 ALL TESTS PASS');
