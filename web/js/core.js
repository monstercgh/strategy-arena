// Strategy Arena - Core Rules, Adaptive Router, Survival Engine & Scoring
// Pure ES Module: zero window/document dependencies (runs in both Browser & Node v24)

export const SCHEMA_VERSION = '1.0.0';

export const REGIME_IDS = [
  'goldilocks',
  'reflation',
  'stagflation',
  'deflation_bust',
  'liquidity_crunch',
  'choppy_range',
];

export const STRATEGY_IDS = [
  'cash_tbill',
  'classic_60_40',
  'all_weather',
  'tsmom',
  'turtle_breakout',
  'equity_value',
  'equity_momentum',
  'equity_quality',
  'low_beta_bab',
  'fx_carry',
  'mean_reversion',
  'overfit_micro_alpha',
];

export const STRATEGY_LEVERAGE = {
  cash_tbill: 0.0,
  classic_60_40: 1.0,
  all_weather: 1.5,
  tsmom: 1.3,
  turtle_breakout: 1.2,
  equity_value: 1.2,
  equity_momentum: 1.2,
  equity_quality: 1.1,
  low_beta_bab: 2.1,
  fx_carry: 1.8,
  mean_reversion: 2.0,
  overfit_micro_alpha: 1.6,
};

export const LEVEL_CONFIG = {
  1: {
    level: 1,
    code: 'L1',
    name: '初识信号',
    short_name: 'L1·初识',
    mode: 'single_pick',
    horizon_months: 12,
    real_ratio: 0.7,
    pool: ['tsmom', 'all_weather', 'fx_carry', 'cash_tbill'],
    candidate_count: 4,
    survival_enabled: false,
    overfit_trap: false,
    description: '4选1：读懂跨资产信号，选出未来12个月最适配的策略。',
  },
  2: {
    level: 2,
    code: 'L2',
    name: '攻防排雷',
    short_name: 'L2·排雷',
    mode: 'pick_and_veto',
    horizon_months: 12,
    real_ratio: 0.5,
    pool: [
      'tsmom',
      'all_weather',
      'fx_carry',
      'cash_tbill',
      'turtle_breakout',
      'equity_value',
      'equity_momentum',
      'equity_quality',
    ],
    candidate_count: 4,
    survival_enabled: false,
    overfit_trap: false,
    description: '双选：选出1个【主攻】策略 + 1个最易爆雷的【避雷】否决项。',
  },
  3: {
    level: 3,
    code: 'L3',
    name: '体制与配权',
    short_name: 'L3·配权',
    mode: 'regime_and_weights',
    horizon_months: 12,
    real_ratio: 0.5,
    pool: [
      'tsmom',
      'all_weather',
      'fx_carry',
      'cash_tbill',
      'turtle_breakout',
      'equity_value',
      'equity_momentum',
      'equity_quality',
      'low_beta_bab',
      'mean_reversion',
      'classic_60_40',
    ],
    candidate_count: 5,
    survival_enabled: false,
    overfit_trap: false,
    description: '先诊断体制并给出置信度（Brier校准），再给候选策略分配100%权重。',
  },
  4: {
    level: 4,
    code: 'L4',
    name: '资金约束生存',
    short_name: 'L4·生存',
    mode: 'stepped_survival',
    horizon_months: 18,
    real_ratio: 0.5,
    pool: [
      'tsmom',
      'all_weather',
      'fx_carry',
      'cash_tbill',
      'turtle_breakout',
      'equity_value',
      'equity_momentum',
      'equity_quality',
      'low_beta_bab',
      'mean_reversion',
      'classic_60_40',
    ],
    candidate_count: 5,
    survival_enabled: true,
    overfit_trap: false,
    description: '18个月分3步（T0/T+6M/T+12M）调仓，同时守住保证金维持率与LP耐心红线。',
  },
  5: {
    level: 5,
    code: 'L5',
    name: '全盲大师考场',
    short_name: 'L5·大师',
    mode: 'master_blind',
    horizon_months: 18,
    real_ratio: 0.5,
    pool: [...STRATEGY_IDS],
    candidate_count: 6,
    survival_enabled: true,
    overfit_trap: true,
    description: '全盲压力测试：含高噪音、体制切换、生存红线与高夏普过拟合陷阱卡。',
  },
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function makePrng(seed) {
  let s = (seed >>> 0) || 1;
  return function next() {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function deterministicShuffle(arr, seed) {
  const out = [...arr];
  const rand = makePrng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function createDefaultProfile() {
  const regime_mastery = {};
  for (const r of REGIME_IDS) regime_mastery[r] = 50;
  const strategy_mastery = {};
  for (const s of STRATEGY_IDS) strategy_mastery[s] = 50;

  return {
    schema_version: SCHEMA_VERSION,
    updated_at: new Date().toISOString(),
    current_level: 1,
    unlocked_level: 1,
    streak: 0,
    total_rounds: 0,
    settings: {
      color_scheme: 'intl',
      show_hints: true,
      blind_mode_strict: true,
    },
    regime_mastery,
    strategy_mastery,
    history: [],
  };
}

export function computeSeriesMetrics(monthlyReturns) {
  if (!monthlyReturns || monthlyReturns.length === 0) {
    return { cum_ret: 0, ann_ret: 0, ann_vol: 0, sharpe: 0, max_dd: 0, composite_score: 0, nav_curve: [100] };
  }
  const n = monthlyReturns.length;
  let nav = 1.0;
  let peak = 1.0;
  let maxDd = 0.0;
  const navCurve = [100.0];
  let sum = 0;

  for (let i = 0; i < n; i++) {
    const r = Number.isFinite(monthlyReturns[i]) ? monthlyReturns[i] : 0;
    sum += r;
    nav *= 1 + r;
    if (nav < 0.01) nav = 0.01;
    if (nav > peak) peak = nav;
    const dd = (peak - nav) / peak;
    if (dd > maxDd) maxDd = dd;
    navCurve.push(Number((nav * 100).toFixed(2)));
  }

  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const r = Number.isFinite(monthlyReturns[i]) ? monthlyReturns[i] : 0;
    varSum += (r - mean) * (r - mean);
  }
  const std = n > 1 ? Math.sqrt(varSum / (n - 1)) : 0;
  const cumRet = nav - 1.0;
  const annRet = Math.pow(nav, 12 / n) - 1.0;
  const annVol = std * Math.sqrt(12);
  const sharpe = annVol > 1e-6 ? (mean * 12) / annVol : 0;
  const compositeScore = 0.6 * annRet + 0.4 * sharpe * 0.1 - 0.5 * maxDd;

  return {
    cum_ret: Number(cumRet.toFixed(4)),
    ann_ret: Number(annRet.toFixed(4)),
    ann_vol: Number(annVol.toFixed(4)),
    sharpe: Number(sharpe.toFixed(3)),
    max_dd: Number(maxDd.toFixed(4)),
    composite_score: Number(compositeScore.toFixed(4)),
    nav_curve: navCurve,
  };
}

function getStrategyScore12m(episode, sid) {
  const s = episode?.future_engine?.strategy_summary_12m?.[sid];
  if (s && Number.isFinite(s.composite_score)) {
    return s.composite_score;
  }
  const rets = (episode?.future_engine?.strategy_monthly_returns?.[sid] || []).slice(0, 12);
  return computeSeriesMetrics(rets).composite_score;
}

function getStrategyMaxDd12m(episode, sid) {
  const s = episode?.future_engine?.strategy_summary_12m?.[sid];
  if (s && Number.isFinite(s.max_dd)) {
    return s.max_dd;
  }
  const rets = (episode?.future_engine?.strategy_monthly_returns?.[sid] || []).slice(0, 12);
  return computeSeriesMetrics(rets).max_dd;
}

export function normalizeWeights(weightsObj, allowedIds = null) {
  const out = {};
  let total = 0;
  for (const [k, v] of Object.entries(weightsObj || {})) {
    if (allowedIds && !allowedIds.includes(k)) continue;
    const num = Number(v);
    if (Number.isFinite(num) && num > 0) {
      out[k] = num;
      total += num;
    }
  }
  if (total <= 0) {
    return { cash_tbill: 1.0 };
  }
  for (const k of Object.keys(out)) {
    out[k] = out[k] / total;
  }
  return out;
}

export function selectNextEpisode(bundle, profile, options = {}) {
  const episodes = bundle?.episodes || [];
  if (episodes.length === 0) {
    throw new Error('Bundle contains no episodes');
  }
  const level = clamp(Number(options.level ?? profile?.current_level ?? 1), 1, 5);
  const cfg = LEVEL_CONFIG[level];
  const rand = typeof options.rng === 'function' ? options.rng : Math.random;

  // Exclude recently played episodes (last 15) if pool allows
  const recentIds = new Set(
    (profile?.history || []).slice(-15).map((h) => h.episode_id)
  );
  if (options.excludeId) recentIds.add(options.excludeId);

  let pool = episodes.filter((ep) => {
    if (options.regimeFilter && ep.reveal?.dominant_regime !== options.regimeFilter) return false;
    if (options.sourceFilter && ep.reveal?.source !== options.sourceFilter) return false;
    if (Array.isArray(ep.difficulty_tags) && ep.difficulty_tags.length > 0) {
      return ep.difficulty_tags.includes(level);
    }
    return true;
  });

  if (pool.length === 0) {
    pool = episodes.filter((ep) => {
      if (options.regimeFilter && ep.reveal?.dominant_regime !== options.regimeFilter) return false;
      if (options.sourceFilter && ep.reveal?.source !== options.sourceFilter) return false;
      return true;
    });
  }
  if (pool.length === 0) pool = episodes;

  const freshPool = pool.filter((ep) => !recentIds.has(ep.id));
  if (freshPool.length > 0) pool = freshPool;

  // Enforce real vs synthetic mix ratio unless explicitly filtered
  if (!options.sourceFilter) {
    const wantReal = rand() < cfg.real_ratio;
    const sourceSubset = pool.filter((ep) =>
      wantReal ? ep.reveal?.source === 'real' : ep.reveal?.source === 'synthetic'
    );
    if (sourceSubset.length > 0) {
      pool = sourceSubset;
    }
  }

  // Smart Router: 50% weak-spot weighted, 30% random exploration, 20% mistake spaced repetition
  const roll = rand();

  if (roll < 0.2 && profile?.history?.length > 0) {
    const mistakes = profile.history.filter((h) => h.score < 65 || !h.survived);
    if (mistakes.length > 0) {
      const pickMistake = mistakes[Math.floor(rand() * mistakes.length)];
      const sameRegimeOther = pool.filter(
        (ep) =>
          ep.reveal?.dominant_regime === pickMistake.dominant_regime &&
          ep.id !== pickMistake.episode_id
      );
      if (sameRegimeOther.length > 0) {
        return sameRegimeOther[Math.floor(rand() * sameRegimeOther.length)];
      }
    }
  }

  if (roll < 0.7 && profile?.regime_mastery) {
    // Weighted by (100 - mastery)^2 of the episode's dominant regime
    const weights = pool.map((ep) => {
      const reg = ep.reveal?.dominant_regime || 'goldilocks';
      const m = clamp(Number(profile.regime_mastery[reg] ?? 50), 0, 99);
      return Math.pow(100 - m, 2) + 1;
    });
    const totalW = weights.reduce((a, b) => a + b, 0);
    let target = rand() * totalW;
    for (let i = 0; i < pool.length; i++) {
      target -= weights[i];
      if (target <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  // 30% uniform exploration
  return pool[Math.floor(rand() * pool.length)];
}

export function buildQuestionSpec(episode, levelInput, strategiesMeta = null) {
  const level = clamp(Number(levelInput || 1), 1, 5);
  const cfg = LEVEL_CONFIG[level];
  const seed = hashString(`${episode.id}_L${level}`);
  const pool = [...cfg.pool];

  // Rank pool by 12m composite score so every question has clear contrast
  const scored = pool.map((sid) => ({
    id: sid,
    score: getStrategyScore12m(episode, sid),
    maxDd: getStrategyMaxDd12m(episode, sid),
  }));
  scored.sort((a, b) => b.score - a.score);

  let selected = [];
  if (level === 1) {
    selected = [...cfg.pool];
  } else if (level === 2) {
    // 4 candidates: top winner, worst loser, plus 2 distinct mid strategies
    const best = scored[0].id;
    const worst = scored[scored.length - 1].id;
    const middle = deterministicShuffle(
      scored.slice(1, -1).map((x) => x.id),
      seed + 11
    );
    selected = [best, worst, ...middle.slice(0, 2)];
  } else if (level === 3 || level === 4) {
    // 5 candidates: top 2, worst 1, cash_tbill (if not already included), plus 1 mid/high-lev
    const set = new Set([scored[0].id, scored[1].id, scored[scored.length - 1].id]);
    if (level === 4) {
      // Ensure at least one leveraged strategy & one defensive option exist in L4
      if (!set.has('cash_tbill')) set.add('cash_tbill');
      const levPool = deterministicShuffle(['low_beta_bab', 'fx_carry', 'all_weather', 'mean_reversion'], seed + 17);
      for (const s of levPool) {
        if (set.size >= 5) break;
        set.add(s);
      }
    }
    const rest = deterministicShuffle(
      scored.map((x) => x.id).filter((id) => !set.has(id)),
      seed + 23
    );
    for (const s of rest) {
      if (set.size >= cfg.candidate_count) break;
      set.add(s);
    }
    selected = Array.from(set).slice(0, cfg.candidate_count);
  } else {
    // Level 5: 6 candidates, ALWAYS inject overfit_micro_alpha trap card
    const nonTrap = scored.filter((x) => x.id !== 'overfit_micro_alpha');
    const set = new Set([
      'overfit_micro_alpha',
      nonTrap[0].id,
      nonTrap[1].id,
      nonTrap[nonTrap.length - 1].id,
    ]);
    if (!set.has('cash_tbill')) set.add('cash_tbill');
    const rest = deterministicShuffle(
      nonTrap.map((x) => x.id).filter((id) => !set.has(id)),
      seed + 31
    );
    for (const s of rest) {
      if (set.size >= cfg.candidate_count) break;
      set.add(s);
    }
    selected = Array.from(set).slice(0, cfg.candidate_count);
  }

  // Deterministic order without leaking rank
  const candidate_ids = deterministicShuffle(selected, seed + 97);

  const metaMap = {};
  if (Array.isArray(strategiesMeta)) {
    for (const m of strategiesMeta) metaMap[m.id] = m;
  }

  return {
    episode_id: episode.id,
    level,
    level_name: cfg.name,
    mode: cfg.mode,
    horizon_months: cfg.horizon_months,
    rebalance_steps: cfg.survival_enabled ? episode.rebalance_steps || [0, 6, 12] : [0],
    survival_enabled: cfg.survival_enabled,
    overfit_trap_active: cfg.overfit_trap,
    candidate_ids,
    candidates: candidate_ids.map((id) => ({
      id,
      meta: metaMap[id] || null,
      in_sample_curve: episode.prompt?.in_sample_strategy_curves?.[id] || null,
    })),
    require_regime_guess: level >= 3,
    confidence_choices: [0.5, 0.7, 0.9],
    instruction: cfg.description,
  };
}

export function simulateSurvivalPath(episode, stepWeightsInput, strategiesMeta = null) {
  const retsMap = episode?.future_engine?.strategy_monthly_returns || {};
  const nfciPath = episode?.future_engine?.nfci_path || [];
  const horizon = Math.min(
    episode?.future_months || 18,
    (retsMap.cash_tbill || []).length || 18
  );

  const levMap = { ...STRATEGY_LEVERAGE };
  if (Array.isArray(strategiesMeta)) {
    for (const m of strategiesMeta) {
      if (Number.isFinite(m.implied_leverage)) levMap[m.id] = m.implied_leverage;
    }
  }

  // Normalize stepWeightsInput into { 0: w0, 6: w6, 12: w12 }
  let stepWeights = {};
  if (Array.isArray(stepWeightsInput)) {
    const steps = [0, 6, 12];
    for (let i = 0; i < stepWeightsInput.length; i++) {
      if (stepWeightsInput[i]) stepWeights[steps[i]] = normalizeWeights(stepWeightsInput[i]);
    }
  } else if (stepWeightsInput && (stepWeightsInput[0] || stepWeightsInput['0'])) {
    for (const [k, v] of Object.entries(stepWeightsInput)) {
      if (v) stepWeights[Number(k)] = normalizeWeights(v);
    }
  } else {
    stepWeights[0] = normalizeWeights(stepWeightsInput || { cash_tbill: 1 });
  }
  if (!stepWeights[0]) stepWeights[0] = { cash_tbill: 1.0 };

  let currentWeights = stepWeights[0];
  let nav = 1.0;
  let peak = 1.0;
  let benchNav = 1.0;
  let marginHealth = 100.0;
  let lpPatience = 100.0;
  let survived = true;
  let failureReason = null;
  let failureMonth = null;
  let totalTurnover = 0;
  let totalTxCost = 0;

  const monthlyReturns = [];
  const navCurve = [100.0];
  const benchCurve = [100.0];
  const marginCurve = [100.0];
  const lpCurve = [100.0];
  const events = [];

  for (let m = 0; m < horizon; m++) {
    let txCost = 0;
    if (survived && m > 0 && stepWeights[m]) {
      const nextW = stepWeights[m];
      const keys = new Set([...Object.keys(currentWeights), ...Object.keys(nextW)]);
      let l1 = 0;
      for (const k of keys) {
        l1 += Math.abs((nextW[k] || 0) - (currentWeights[k] || 0));
      }
      const turnover = 0.5 * l1;
      txCost = 0.0025 * turnover;
      totalTurnover += turnover;
      totalTxCost += txCost;
      currentWeights = nextW;
    }

    const benchRet = Number(retsMap.classic_60_40?.[m] ?? 0);
    benchNav *= 1 + benchRet;
    benchCurve.push(Number((benchNav * 100).toFixed(2)));

    if (!survived) {
      // Forced into cash after liquidation / redemption freeze
      const cashRet = Number(retsMap.cash_tbill?.[m] ?? 0);
      const r = failureReason === 'lp_redemption' ? 0 : cashRet;
      nav *= 1 + r;
      monthlyReturns.push(r);
      navCurve.push(Number((nav * 100).toFixed(2)));
      marginCurve.push(Number(marginHealth.toFixed(1)));
      lpCurve.push(Number(lpPatience.toFixed(1)));
      continue;
    }

    let portRet = -txCost;
    let portLev = 0;
    for (const [sid, w] of Object.entries(currentWeights)) {
      const sr = Number(retsMap[sid]?.[m] ?? 0);
      portRet += w * sr;
      portLev += w * (levMap[sid] ?? 1.0);
    }

    nav *= 1 + portRet;
    if (nav < 0.01) nav = 0.01;
    const madeNewHigh = nav >= peak;
    if (nav > peak) peak = nav;
    const currentDd = (peak - nav) / peak;

    const nfci = Number(nfciPath[m] ?? 0);

    // 1. Margin Health constraint
    if (portLev > 1.0 && (nfci > 0.6 || currentDd > 0.04)) {
      marginHealth = clamp(
        100 - Math.max(0, portLev - 1.0) * (18 * Math.max(0, nfci) + 220 * Math.max(0, currentDd)),
        0,
        100
      );
    } else {
      marginHealth = clamp(marginHealth + 8, 0, 100);
    }

    // 2. LP Patience constraint
    const underperf = benchRet - portRet;
    if (underperf > 0.015 || currentDd > 0.1) {
      const lpDrop =
        8 * Math.max(0, underperf / 0.02) +
        12 * Math.max(0, (currentDd - 0.1) / 0.05);
      lpPatience = clamp(lpPatience - lpDrop, 0, 100);
    } else if (portRet >= benchRet || madeNewHigh) {
      lpPatience = clamp(lpPatience + 6, 0, 100);
    }

    if (marginHealth <= 20) {
      survived = false;
      failureReason = 'margin_call';
      failureMonth = m + 1;
      // -3% forced deleveraging slippage
      nav *= 0.97;
      portRet = (1 + portRet) * 0.97 - 1;
      events.push({
        month: m + 1,
        type: 'margin_call',
        message: `T+${m + 1}M 触发强平去杠杆（Margin Health ${marginHealth.toFixed(1)}% ≤ 20%，隐含杠杆 ${portLev.toFixed(2)}x，NFCI ${nfci.toFixed(2)}），被迫以 -3% 滑点砍仓转现金。`,
      });
    } else if (lpPatience <= 0) {
      survived = false;
      failureReason = 'lp_redemption';
      failureMonth = m + 1;
      events.push({
        month: m + 1,
        type: 'lp_redemption',
        message: `T+${m + 1}M 触发 LP 集中赎回清盘（LP 耐心耗尽至 0%），账户被强行拔网线出局。`,
      });
    }

    monthlyReturns.push(Number(portRet.toFixed(6)));
    navCurve.push(Number((nav * 100).toFixed(2)));
    marginCurve.push(Number(marginHealth.toFixed(1)));
    lpCurve.push(Number(lpPatience.toFixed(1)));
  }

  const metrics = computeSeriesMetrics(monthlyReturns);
  const benchMetrics = computeSeriesMetrics(
    (retsMap.classic_60_40 || []).slice(0, horizon)
  );

  return {
    horizon,
    survived,
    failure_reason: failureReason,
    failure_month: failureMonth,
    final_margin_health: Number(marginHealth.toFixed(1)),
    final_lp_patience: Number(lpPatience.toFixed(1)),
    min_margin_health: Number(Math.min(...marginCurve).toFixed(1)),
    min_lp_patience: Number(Math.min(...lpCurve).toFixed(1)),
    total_turnover: Number(totalTurnover.toFixed(4)),
    total_tx_cost: Number(totalTxCost.toFixed(5)),
    monthly_returns: monthlyReturns,
    nav_curve: navCurve,
    bench_curve: benchCurve,
    margin_curve: marginCurve,
    lp_curve: lpCurve,
    metrics,
    bench_metrics: benchMetrics,
    events,
  };
}

function getPortfolioBounds(episode, candidateIds, horizon) {
  const retsMap = episode?.future_engine?.strategy_monthly_returns || {};
  const valid = candidateIds.filter((id) => id !== 'overfit_micro_alpha' && Array.isArray(retsMap[id]));
  const ids = valid.length >= 2 ? valid : candidateIds.filter((id) => Array.isArray(retsMap[id]));

  let bestScore = -Infinity;
  let worstScore = Infinity;

  // Evaluate all single strategies and 50/50 pairs in candidate pool
  for (let i = 0; i < ids.length; i++) {
    const rA = retsMap[ids[i]].slice(0, horizon);
    const sA = computeSeriesMetrics(rA).composite_score;
    if (sA > bestScore) bestScore = sA;
    if (sA < worstScore) worstScore = sA;

    for (let j = i + 1; j < ids.length; j++) {
      const rB = retsMap[ids[j]].slice(0, horizon);
      const mix = rA.map((v, idx) => 0.5 * v + 0.5 * (rB[idx] ?? 0));
      const sMix = computeSeriesMetrics(mix).composite_score;
      if (sMix > bestScore) bestScore = sMix;
      if (sMix < worstScore) worstScore = sMix;
    }
  }

  if (!Number.isFinite(bestScore) || !Number.isFinite(worstScore) || bestScore - worstScore < 1e-5) {
    return { bestScore: 0.1, worstScore: -0.1 };
  }
  return { bestScore, worstScore };
}

function scoreToGrade(score) {
  if (score >= 90) return 'S';
  if (score >= 80) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  return 'D';
}

export function evaluateSubmission(episode, levelInput, submission = {}, strategiesMeta = null) {
  const level = clamp(Number(levelInput || 1), 1, 5);
  const spec = buildQuestionSpec(episode, level, strategiesMeta);
  const candidates = spec.candidate_ids;
  const horizon = spec.horizon_months;
  const retsMap = episode?.future_engine?.strategy_monthly_returns || {};

  // Rank candidates by 12m composite score
  const ranked = candidates
    .map((id) => {
      const rets = (retsMap[id] || []).slice(0, horizon);
      const m = computeSeriesMetrics(rets);
      const s12 = episode?.future_engine?.strategy_summary_12m?.[id];
      return {
        id,
        cum_ret: s12 && horizon === 12 ? s12.cum_ret : m.cum_ret,
        ann_vol: s12 && horizon === 12 ? s12.ann_vol : m.ann_vol,
        sharpe: s12 && horizon === 12 ? s12.sharpe : m.sharpe,
        max_dd: s12 && horizon === 12 ? s12.max_dd : m.max_dd,
        composite_score: s12 && horizon === 12 ? s12.composite_score : m.composite_score,
        nav_curve: m.nav_curve,
      };
    })
    .sort((a, b) => b.composite_score - a.composite_score);

  const worstOrder = [...ranked].sort(
    (a, b) => (a.composite_score - 0.35 * a.max_dd) - (b.composite_score - 0.35 * b.max_dd)
  );

  const dominantRegime = episode.reveal?.dominant_regime || 'goldilocks';
  const secondaryRegimes = episode.reveal?.secondary_regimes || [];

  let totalScore = 0;
  let brier = null;
  let regimeCorrect = null;
  let survived = true;
  let failureReason = null;
  let survivalResult = null;
  let overfitTrapTriggered = false;
  let beatBenchmark = false;
  let vetoHit = false;
  let breakdown = {};
  let userNavCurve = null;
  let involvedStrategies = [];

  if (level === 1) {
    const pick = submission.pick || candidates[0];
    const rankIdx = ranked.findIndex((r) => r.id === pick);
    const scoreTable = [100, 65, 30, 0];
    totalScore = rankIdx >= 0 ? (scoreTable[rankIdx] ?? 0) : 0;
    const chosen = ranked[rankIdx] || ranked[ranked.length - 1];
    userNavCurve = chosen.nav_curve;
    const bench = computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon));
    beatBenchmark = chosen.sharpe >= bench.sharpe;
    involvedStrategies = [pick, ranked[0].id];
    breakdown = {
      pick,
      pick_rank: rankIdx + 1,
      best_strategy: ranked[0].id,
      score: totalScore,
    };
  } else if (level === 2) {
    const pick = submission.pick || candidates[0];
    const veto = submission.veto || candidates[candidates.length - 1];
    const pickIdx = ranked.findIndex((r) => r.id === pick);
    const vetoIdx = worstOrder.findIndex((r) => r.id === veto);

    const pickTable = [55, 35, 15, 0];
    const pickScore = pickIdx >= 0 ? (pickTable[pickIdx] ?? 0) : 0;
    const vetoScore =
      veto === pick ? 0 : vetoIdx === 0 ? 45 : vetoIdx === 1 ? 25 : 0;
    vetoHit = vetoScore >= 25;
    totalScore = pickScore + vetoScore;

    const chosen = ranked[pickIdx] || ranked[ranked.length - 1];
    userNavCurve = chosen.nav_curve;
    const bench = computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon));
    beatBenchmark = chosen.sharpe >= bench.sharpe;
    involvedStrategies = [pick, veto, ranked[0].id, worstOrder[0].id];
    breakdown = {
      pick,
      pick_rank: pickIdx + 1,
      pick_score: pickScore,
      veto,
      veto_worst_rank: vetoIdx + 1,
      veto_score: vetoScore,
      best_strategy: ranked[0].id,
      worst_strategy: worstOrder[0].id,
    };
  } else {
    // L3, L4, L5
    const regimeGuess = submission.regime_guess || null;
    const confidence = clamp(Number(submission.confidence ?? 0.7), 0.5, 0.95);
    let y = 0;
    if (regimeGuess === dominantRegime) {
      y = 1;
      regimeCorrect = true;
    } else if (secondaryRegimes.includes(regimeGuess)) {
      y = 0.65;
      regimeCorrect = true;
    } else {
      y = 0;
      regimeCorrect = false;
    }
    brier = Number(Math.pow(confidence - y, 2).toFixed(4));
    const regimeScore = Math.round(30 * Math.max(0, 1 - brier / 0.5));

    let portMetrics;
    let benchMetrics;
    let stepWeightsUsed = null;

    if (level === 3) {
      const weights = normalizeWeights(submission.weights, candidates);
      const portRets = [];
      for (let m = 0; m < horizon; m++) {
        let r = 0;
        for (const [sid, w] of Object.entries(weights)) {
          r += w * Number(retsMap[sid]?.[m] ?? 0);
        }
        portRets.push(r);
      }
      portMetrics = computeSeriesMetrics(portRets);
      benchMetrics = computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon));
      userNavCurve = portMetrics.nav_curve;
      involvedStrategies = Object.keys(weights).filter((k) => weights[k] >= 0.15);
    } else {
      // L4 / L5 stepped survival
      stepWeightsUsed = submission.step_weights || { 0: submission.weights || { cash_tbill: 1 } };
      survivalResult = simulateSurvivalPath(episode, stepWeightsUsed, strategiesMeta);
      survived = survivalResult.survived;
      failureReason = survivalResult.failure_reason;
      portMetrics = survivalResult.metrics;
      benchMetrics = survivalResult.bench_metrics;
      userNavCurve = survivalResult.nav_curve;

      // Check L5 overfit_micro_alpha trap (> 15% weight in any step)
      const stepList = Array.isArray(stepWeightsUsed)
        ? stepWeightsUsed
        : Object.values(stepWeightsUsed);
      const usedSet = new Set();
      for (const sw of stepList) {
        const nw = normalizeWeights(sw, candidates);
        for (const [k, v] of Object.entries(nw)) {
          if (v >= 0.15) usedSet.add(k);
        }
        if (level === 5 && (nw.overfit_micro_alpha || 0) > 0.15) {
          overfitTrapTriggered = true;
        }
      }
      involvedStrategies = Array.from(usedSet);
    }

    beatBenchmark = portMetrics.sharpe >= benchMetrics.sharpe;

    const { bestScore, worstScore } = getPortfolioBounds(episode, candidates, horizon);
    const pct = clamp((portMetrics.composite_score - worstScore) / (bestScore - worstScore), 0, 1);
    const portfolioScore = Math.round(70 * pct);

    let rawTotal = regimeScore + portfolioScore;
    if (level >= 4 && !survived) {
      rawTotal = Math.min(rawTotal, 35);
    }
    if (overfitTrapTriggered) {
      rawTotal = Math.max(0, rawTotal - 15);
    }
    totalScore = clamp(Math.round(rawTotal), 0, 100);

    breakdown = {
      regime_guess: regimeGuess,
      dominant_regime: dominantRegime,
      confidence,
      brier,
      regime_correct: regimeCorrect,
      regime_score: regimeScore,
      portfolio_score: portfolioScore,
      portfolio_metrics: portMetrics,
      benchmark_metrics: benchMetrics,
      beat_benchmark: beatBenchmark,
      overfit_trap_triggered: overfitTrapTriggered,
      overfit_penalty: overfitTrapTriggered ? -15 : 0,
      survival_cap_applied: level >= 4 && !survived,
    };
  }

  return {
    episode_id: episode.id,
    level,
    score: totalScore,
    grade: scoreToGrade(totalScore),
    brier,
    regime_correct: regimeCorrect,
    veto_hit: vetoHit,
    beat_benchmark: beatBenchmark,
    survived,
    failure_reason: failureReason,
    overfit_trap_triggered: overfitTrapTriggered,
    ranked_candidates: ranked,
    user_nav_curve: userNavCurve,
    benchmark_nav_curve: computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon)).nav_curve,
    survival: survivalResult,
    involved_strategies: Array.from(new Set(involvedStrategies)),
    breakdown,
  };
}

export function checkLevelProgression(profile) {
  const unlocked = clamp(Number(profile.unlocked_level || 1), 1, 5);
  const history = profile.history || [];
  let nextUnlocked = unlocked;

  if (unlocked === 1) {
    const l1 = history.filter((h) => h.level === 1);
    if (l1.length >= 6) {
      const recent = l1.slice(-8);
      const hits = recent.filter((h) => h.score >= 65).length;
      if (hits / recent.length >= 0.7) nextUnlocked = 2;
    }
  } else if (unlocked === 2) {
    const l2 = history.filter((h) => h.level === 2);
    if (l2.length >= 10) {
      const recent = l2.slice(-10);
      const avgScore = recent.reduce((a, b) => a + b.score, 0) / recent.length;
      const vetoRate = recent.filter((h) => h.veto_hit).length / recent.length;
      if (avgScore >= 72 && vetoRate >= 0.65) nextUnlocked = 3;
    }
  } else if (unlocked === 3) {
    const l3 = history.filter((h) => h.level === 3);
    if (l3.length >= 10) {
      const recent = l3.slice(-10);
      const beatRate = recent.filter((h) => h.beat_benchmark).length / recent.length;
      const avgBrier =
        recent.reduce((a, b) => a + (Number.isFinite(b.brier) ? b.brier : 0.25), 0) /
        recent.length;
      if (beatRate >= 0.65 && avgBrier <= 0.22) nextUnlocked = 4;
    }
  } else if (unlocked === 4) {
    const l4 = history.filter((h) => h.level === 4);
    if (l4.length >= 6) {
      const recent = l4.slice(-6);
      const allSafeAndB = recent.every((h) => h.survived && h.score >= 70);
      if (allSafeAndB) nextUnlocked = 5;
    }
  }

  return nextUnlocked;
}

export function updateProfileAfterRound(profileInput, roundResult) {
  const base = profileInput ? JSON.parse(JSON.stringify(profileInput)) : createDefaultProfile();
  const {
    episode,
    level,
    submission,
    evalResult,
  } = roundResult;

  const score = clamp(Number(evalResult.score ?? 0), 0, 100);
  const dominantRegime = episode.reveal?.dominant_regime || 'goldilocks';

  // Update regime mastery (EMA: 0.82 * old + 0.18 * score)
  if (!base.regime_mastery) base.regime_mastery = {};
  const oldReg = Number(base.regime_mastery[dominantRegime] ?? 50);
  base.regime_mastery[dominantRegime] = clamp(
    Math.round(0.82 * oldReg + 0.18 * score),
    5,
    99
  );

  // Update strategy mastery for involved strategies
  if (!base.strategy_mastery) base.strategy_mastery = {};
  const involved = evalResult.involved_strategies || [];
  for (const sid of involved) {
    const oldS = Number(base.strategy_mastery[sid] ?? 50);
    base.strategy_mastery[sid] = clamp(
      Math.round(0.82 * oldS + 0.18 * score),
      5,
      99
    );
  }

  // Update streak & total rounds
  const isPass = score >= 65 && evalResult.survived !== false;
  base.streak = isPass ? (base.streak || 0) + 1 : 0;
  base.total_rounds = (base.total_rounds || 0) + 1;

  // Append history record (conforming to SCHEMAS.md section 4)
  if (!Array.isArray(base.history)) base.history = [];
  base.history.push({
    round_id: `r_${Date.now()}_${base.total_rounds}`,
    played_at: new Date().toISOString(),
    episode_id: episode.id,
    level,
    source: episode.reveal?.source || 'unknown',
    dominant_regime: dominantRegime,
    user_action: submission || {},
    score,
    brier: evalResult.brier,
    veto_hit: Boolean(evalResult.veto_hit),
    beat_benchmark: Boolean(evalResult.beat_benchmark),
    survived: evalResult.survived !== false,
    failure_reason: evalResult.failure_reason || null,
  });

  // Cap stored history to last 300 rounds to keep JSON lightweight
  if (base.history.length > 300) {
    base.history = base.history.slice(-300);
  }

  const prevUnlocked = base.unlocked_level || 1;
  const newUnlocked = checkLevelProgression(base);
  base.unlocked_level = Math.max(prevUnlocked, newUnlocked);
  if (newUnlocked > prevUnlocked && base.current_level === prevUnlocked) {
    base.current_level = newUnlocked;
  }

  base.updated_at = new Date().toISOString();
  return base;
}

export function exportRoundMarkdown(episode, level, submission, evalResult, bundle = null) {
  const stratName = (id) => {
    const found = bundle?.strategies?.find((s) => s.id === id);
    return found ? `${found.name} (${id})` : id;
  };
  const regimeName = (id) => {
    const found = bundle?.regimes?.find((r) => r.id === id);
    return found ? `${found.name} (${id})` : id;
  };

  const reveal = episode.reveal || {};
  const sourceLabel =
    reveal.source === 'real'
      ? `真实历史 · ${reveal.true_period || ''} · ${reveal.event_title || ''}`
      : `合成推演 · ${reveal.event_title || ''}`;

  const lines = [];
  lines.push(`# Strategy Arena 复盘笔记 · ${episode.id} (L${level})`);
  lines.push('');
  lines.push(`- **题源揭晓**：${sourceLabel}`);
  lines.push(`- **主导体制**：${regimeName(reveal.dominant_regime)}`);
  lines.push(`- **本局得分**：**${evalResult.score} / 100**（评级 ${evalResult.grade}）`);
  if (evalResult.brier !== null && evalResult.brier !== undefined) {
    lines.push(`- **Brier 校准分**：${evalResult.brier}（越低越准）`);
  }
  if (level >= 4) {
    lines.push(
      `- **生存状态**：${evalResult.survived ? '✅ 存活' : `🚨 出局 (${evalResult.failure_reason})`}`
    );
  }
  if (evalResult.overfit_trap_triggered) {
    lines.push(`- **过拟合陷阱警告**：⚠️ 分配了 >15% 权重给高换手过拟合圣杯卡（扣 15 分）`);
  }
  lines.push('');
  lines.push('## 我的决策');
  if (level === 1) {
    lines.push(`- 选择主攻：${stratName(submission?.pick)}`);
  } else if (level === 2) {
    lines.push(`- 主攻策略：${stratName(submission?.pick)}`);
    lines.push(`- 避雷否决：${stratName(submission?.veto)}`);
  } else {
    lines.push(
      `- 体制诊断：${regimeName(submission?.regime_guess)}（置信度 ${Math.round(
        (submission?.confidence || 0.7) * 100
      )}%）`
    );
    const w = submission?.step_weights?.[0] || submission?.weights || {};
    const wStr = Object.entries(w)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${stratName(k)} ${Math.round(v * 100)}%`)
      .join(' / ');
    lines.push(`- 初始配权：${wStr}`);
  }
  lines.push('');
  lines.push('## 候选策略实盘表现排名');
  lines.push('| 排名 | 策略 | 累计收益 | 夏普 | 最大回撤 |');
  lines.push('|---|---|---|---|---|');
  (evalResult.ranked_candidates || []).forEach((c, idx) => {
    lines.push(
      `| #${idx + 1} | ${stratName(c.id)} | ${(c.cum_ret * 100).toFixed(1)}% | ${c.sharpe.toFixed(
        2
      )} | -${(c.max_dd * 100).toFixed(1)}% |`
    );
  });
  lines.push('');
  lines.push('## 市场语言解码');
  for (const d of reveal.mechanism_decode || []) {
    lines.push(`- ${d}`);
  }

  return lines.join('\n');
}
