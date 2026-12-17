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
    description: '先读盘，再识别风险，最后选择未来 12 个月的主攻策略。',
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
      theme: 'light',
      color_scheme: 'intl',
      show_hints: true,
      blind_mode_strict: true,
    },
    camp: {
      completed_lessons: [],
      lesson_scores: {},
      dismissed_welcome: false,
    },
    regime_mastery,
    strategy_mastery,
    history: [],
  };
}

export function computeSeriesMetrics(monthlyReturns, cashReturns) {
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
  // Match _summarize_12m: excess mean, total-return volatility, 2% floor.
  if (!cashReturns || cashReturns.length < n) throw new Error('缺少同期短债收益');
  let excess = 0;
  for (let i=0; i<n; i++) {
    if (!Number.isFinite(cashReturns[i]) || !Number.isFinite(monthlyReturns[i])) throw new Error('收益数据缺失');
    excess += monthlyReturns[i] - cashReturns[i];
  }
  const sharpe = excess / n * 12 / Math.max(0.02, annVol);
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
  return computeSeriesMetrics(rets, episode.future_engine.strategy_monthly_returns.cash_tbill).composite_score;
}

function getStrategyMaxDd12m(episode, sid) {
  const s = episode?.future_engine?.strategy_summary_12m?.[sid];
  if (s && Number.isFinite(s.max_dd)) {
    return s.max_dd;
  }
  const rets = (episode?.future_engine?.strategy_monthly_returns?.[sid] || []).slice(0, 12);
  return computeSeriesMetrics(rets, episode.future_engine.strategy_monthly_returns.cash_tbill).max_dd;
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
    const mistakes = profile.history.filter((h) => h.learning ? !h.learning.both : h.score < 65 || !h.survived);
    if (mistakes.length > 0) {
      const pickMistake = mistakes[Math.floor(rand() * mistakes.length)];
      const sameRegimeOther = pool.filter(
        (ep) =>
          (level <= 2 ? ep.reveal?.t0_observable_regime : ep.reveal?.dominant_regime) === (pickMistake.learning?.regime || pickMistake.dominant_regime) &&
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
      const reg = (level <= 2 ? ep.reveal?.t0_observable_regime : ep.reveal?.dominant_regime) || 'goldilocks';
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
  const scored = level <= 2 ? [] : pool.map((sid) => ({
    id: sid,
    score: getStrategyScore12m(episode, sid),
    maxDd: getStrategyMaxDd12m(episode, sid),
  }));
  scored.sort((a, b) => b.score - a.score);

  let selected = [];
  if (level === 1) {
    selected = [...cfg.pool];
  } else if (level === 2) {
    // Never let future winners/losers determine the L2 menu.
    selected = deterministicShuffle(pool, seed + 11).slice(0, cfg.candidate_count);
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

  const metrics = computeSeriesMetrics(monthlyReturns, retsMap.cash_tbill);
  const benchMetrics = computeSeriesMetrics(
    (retsMap.classic_60_40 || []).slice(0, horizon), retsMap.cash_tbill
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
    const sA = computeSeriesMetrics(rA, retsMap.cash_tbill).composite_score;
    if (sA > bestScore) bestScore = sA;
    if (sA < worstScore) worstScore = sA;

    for (let j = i + 1; j < ids.length; j++) {
      const rB = retsMap[ids[j]].slice(0, horizon);
      const mix = rA.map((v, idx) => 0.5 * v + 0.5 * (rB[idx] ?? 0));
      const sMix = computeSeriesMetrics(mix, retsMap.cash_tbill).composite_score;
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

// Only a visible snapshot and the offered strategies enter these two questions.
// Each stress test identifies a direct exposure, not a forecast of the worst return.
const STRESS = {
  cash_tbill: ['短端利率骤降，谁的收入会在短债到期续投时直接缩水？', '短债到期后只能按新的低利率续投，这叫再投资风险。'],
  tsmom: ['四类资产过去一年的赢家同时反转。谁仍按过去 12 个月的超额收益方向持仓？', '时间序列动量根据每种资产自身的历史收益定方向，急转时旧信号可能仍在生效。'],
  all_weather: ['低波动的债券突然大跌。谁按股、债、商品各自波动率的倒数配置，可能持有较多债券？', '波动越低，初始配置权重越大。股债同跌时，两者之间的分散效果会减弱。'],
  fx_carry: ['低息融资货币突然升值。哪种策略要买回这种货币还款，汇损可能超过利差？', '外汇套息赚取息差，同时承担汇率风险。融资货币升值会提高还款成本。'],
  turtle_breakout: ['价格刚创半年新高就掉头跌破三个月低点。谁按这两道通道信号交易，容易反复止损？', '海龟突破按价格通道进出场，假突破会产生亏损和换手成本。'],
  equity_value: ['高账面市值比股票持续跑输低账面市值比股票，谁的多空收益直接承压？', '价值因子做多高账面市值比、做空低账面市值比，便宜的股票可能继续落后。'],
  equity_momentum: ['过去的输家股大幅反弹并跑赢赢家股。哪种股票多空策略直接受损？', '截面动量买入相对赢家、卖出相对输家，排名反转时两条腿都可能不利。'],
  equity_quality: ['弱盈利企业股价跑赢强盈利企业。谁依赖两组股票之间的盈利能力溢价？', '本题的质量策略用强盈利减弱盈利的股票组合模拟，盈利质量不能保证短期领先。'],
};
const READ_PAIRS = [
  ['credit', 'funding', '信用利差', '融资环境', ['收窄','走宽'], ['放松','收紧']],
  ['growth', 'inflation', '工业产出同比', 'CPI 同比', ['下降','上升'], ['下降','上升']],
  ['curve', 'eq_bond_corr', '10Y−3M', '股债相关系数', ['下降','上升'], ['下降','上升']],
];
export function buildChecks(episode, level, ids) {
  const lights = episode.prompt.pulse_6_lights;
  const seed = hashString('read/' + level + '/' + episode.id);
  const [a,b,x,y,xWords,yWords] = READ_PAIRS[seed % READ_PAIRS.length];
  const dir = k => lights[k].dir === 'flat' ? 2 : Number(lights[k].dir === 'up');
  const pair = (i,j) => [i,j].join('-');
  const options = [];
  for (const i of [dir(a), (dir(a)+1)%2]) {
    for (const j of [dir(b), (dir(b)+1)%2]) {
      options.push({ id:pair(i,j), text:x + (xWords[i] || '持平') + '，' + y + (yWords[j] || '持平') });
    }
  }
  const detail = (k,name) => (k==='funding'?'NFCI':name) + ' ' + lights[k].previous + ' → ' + lights[k].value + '（' + lights[k].delta_text + '）';
  const risk = deterministicShuffle(ids, hashString('stress/' + episode.id + '/' + level))[0];
  return {
    signal: { title:'过去半年，哪组变化与盘面一致？', options:deterministicShuffle(options, seed+41),
      answer:pair(dir(a),dir(b)), why: detail(a,x) + '，' + detail(b,y) + '。颜色只表示当前水平。' },
    risk: { title:STRESS[risk][0], options:deterministicShuffle(ids, seed+79).map(id=>({id})),
      answer:risk, why:STRESS[risk][1] },
  };
}

export function learningProgress(profile, level) {
  const count = level === 1 ? 8 : 10;
  const needed = level === 1 ? 6 : 8;
  const recent = (profile.history || []).filter(h=>h.level===level && h.learning && !h.user_action?.used_hint).slice(-count);
  const hits = recent.filter(h=>h.learning.both);
  const regimes = new Set(hits.map(h=>h.learning.regime).filter(Boolean)).size;
  const risks = new Set(hits.map(h=>h.learning.risk)).size;
  const picks = new Set(hits.map(h=>h.user_action.pick)).size;
  const ready = recent.length===count && hits.length>=needed && regimes>=3 && risks>=3 && picks>=2;
  return { ready, text:'最近独立作答 ' + recent.length + '/' + count + ' 局 · 双题全对 ' + hits.length + '/' + needed +
    ' 局。全对局需覆盖 3 种开局环境、3 种风险、2 种主攻，当前 ' + regimes + '、' + risks + '、' + picks + ' 种。' };
}

function reviewChecks(checks, submission, ranked, breakdown, meta) {
  const { signal, risk } = checks;
  const read = signal.options.find(o=>o.id===submission.signal);
  const right = signal.options.find(o=>o.id===signal.answer);
  const both = breakdown.process_score===70;
  const favorable = breakdown.outcome_raw>=65;
  const label = both ? (favorable ? '两题全对 · 结果有利' : '两题全对 · 结果不利')
    : (favorable ? '结果有利 · 推理有误' : '推理有误 · 结果不利');
  const primary = ranked.find(r=>r.id===submission.pick);
  const name = id=>getStratName(id,meta) || '未作答';
  const points = [
    '读盘 ' + breakdown.signal_score + '/35　你选了「' + (read?.text || '未作答') + '」。正确判断为「' + right.text + '」。' + signal.why,
    '风险 ' + breakdown.risk_score + '/35　' + risk.title + ' 你选了「' + name(submission.risk) + '」，对应策略是「' + name(risk.answer) + '」。' + risk.why,
    '结果 ' + breakdown.outcome_score + '/30　主攻「' + name(submission.pick) + '」排第 ' + breakdown.pick_rank +
      '，累计收益 ' + ((primary?.cum_ret||0)*100).toFixed(2) + '%。' +
      (submission.veto ? '否决项按收益、夏普和回撤综合排序，排雷得 ' + breakdown.veto_score + '/45（折算前）。' : '') +
      '结果按相对排名计分，和绝对盈亏分开看。',
  ];
  if (!both && favorable) points.push('这次排名靠前，但尚有概念没掌握。先复查错题，再判断选中的策略能否应对同类风险。');
  return {label, verdict:(both?'correct':'mistake')+(favorable?'_good':'_poor'), tone:both?'good':'warn', points};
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
      const m = computeSeriesMetrics(rets, retsMap.cash_tbill);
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
    const pick = submission.pick;
    const rankIdx = ranked.findIndex((r) => r.id === pick);
    const scoreTable = [100, 65, 30, 0];
    totalScore = rankIdx >= 0 ? (scoreTable[rankIdx] ?? 0) : 0;
    const chosen = ranked[rankIdx] || ranked[ranked.length - 1];
    userNavCurve = chosen.nav_curve;
    const bench = computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon), retsMap.cash_tbill);
    beatBenchmark = chosen.sharpe >= bench.sharpe;
    involvedStrategies = [pick, ranked[0].id];
    breakdown = {
      pick,
      pick_rank: rankIdx + 1,
      best_strategy: ranked[0].id,
      score: totalScore,
    };
  } else if (level === 2) {
    const pick = submission.pick;
    const veto = submission.veto;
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
    const bench = computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon), retsMap.cash_tbill);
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
      portMetrics = computeSeriesMetrics(portRets, retsMap.cash_tbill);
      benchMetrics = computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon), retsMap.cash_tbill);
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

  let checks;
  if (level <= 2) {
    checks = buildChecks(episode, level, candidates);
    if (!candidates.includes(submission.pick) || (level===2 && (!candidates.includes(submission.veto) || submission.pick===submission.veto))) {
      throw new Error('请选择有效且不同的策略');
    }
    const signal = submission.signal === checks.signal.answer ? 35 : 0;
    const risk = submission.risk === checks.risk.answer ? 35 : 0;
    const outcome = Math.round(totalScore * 0.30);
    Object.assign(breakdown, {
      outcome_raw:totalScore, outcome_score:outcome, signal_score:signal, risk_score:risk,
      process_score:signal+risk, risk_id:checks.risk.answer,
    });
    totalScore = signal + risk + outcome;
    breakdown.score = totalScore;
    involvedStrategies = [checks.risk.answer];
  }
  const processReview = checks ? reviewChecks(checks, submission, ranked, breakdown, strategiesMeta) : analyzeProcessAndAttribution(
    episode,
    level,
    submission,
    {
      score: totalScore,
      ranked,
      worstOrder,
      survived,
      failureReason,
      overfitTrapTriggered,
      regimeCorrect,
    },
    strategiesMeta
  );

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
    benchmark_nav_curve: computeSeriesMetrics((retsMap.classic_60_40 || []).slice(0, horizon), retsMap.cash_tbill).nav_curve,
    survival: survivalResult,
    involved_strategies: Array.from(new Set(involvedStrategies)),
    process_review: processReview,
    breakdown,
  };
}

export function checkLevelProgression(profile) {
  const unlocked = clamp(Number(profile.unlocked_level || 1), 1, 5);
  const history = profile.history || [];
  let nextUnlocked = unlocked;

  if (unlocked <= 2) {
    if (learningProgress(profile, unlocked).ready) nextUnlocked = unlocked + 1;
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

  const learning = level <= 2 ? {
    both:evalResult.breakdown.process_score===70, regime:episode.reveal.t0_observable_regime,
    risk:evalResult.breakdown.risk_id, signal_ok:evalResult.breakdown.signal_score===35,
    risk_ok:evalResult.breakdown.risk_score===35,
  } : null;
  const skill = learning ? evalResult.breakdown.process_score * 100 / 70 : score;
  const regimeKey = learning?.regime || dominantRegime;

  // Update regime mastery (EMA: 0.82 * old + 0.18 * score)
  if (!base.regime_mastery) base.regime_mastery = {};
  const oldReg = Number(base.regime_mastery[regimeKey] ?? 50);
  base.regime_mastery[regimeKey] = clamp(
    Math.round(0.82 * oldReg + 0.18 * skill),
    5,
    99
  );

  // Update strategy mastery for involved strategies
  if (!base.strategy_mastery) base.strategy_mastery = {};
  const involved = evalResult.involved_strategies || [];
  for (const sid of involved) {
    const oldS = Number(base.strategy_mastery[sid] ?? 50);
    base.strategy_mastery[sid] = clamp(
      Math.round(0.82 * oldS + 0.18 * (learning ? Number(learning.risk_ok)*100 : score)),
      5,
      99
    );
  }

  // Update streak & total rounds
  const isPass = learning ? (learning.both && !submission.used_hint) : score >= 65 && evalResult.survived !== false;
  if (!learning || !submission.used_hint) base.streak = isPass ? (base.streak || 0) + 1 : 0;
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
    learning,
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
  if (level <= 2) {
    lines.push(`- 事前作答 ${evalResult.breakdown.process_score}/70，后续表现 ${evalResult.breakdown.outcome_score}/30，${submission.used_hint?'辅助局':'独立作答'}`);
  }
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
  if (evalResult.process_review) {
    lines.push(`## 过程与错因诊断（${evalResult.process_review.label}）`);
    for (const pt of evalResult.process_review.points || []) {
      lines.push(`- ${pt}`);
    }
    lines.push('');
  }
  lines.push('## 市场语言解码');
  for (const d of reveal.mechanism_decode || []) {
    lines.push(`- ${d}`);
  }

  return lines.join('\n');
}

// ---------------- Guided Play Hint (Strictly Prompt-Only, Zero Reveal Access) ----------------

const REGIME_CN_FALLBACK = {
  goldilocks: '温和扩张',
  reflation: '过热再通胀',
  stagflation: '滞胀与利率冲击',
  deflation_bust: '通缩衰退',
  liquidity_crunch: '融资流动性挤兑',
  choppy_range: '无方向宽幅震荡',
};

const LIGHT_CN_NAME = {
  growth: '工业产出',
  inflation: 'CPI 通胀',
  curve: '曲线 10Y-3M',
  credit: 'Baa 信用利差',
  funding: '融资 NFCI',
  eq_bond_corr: '股债相关性',
};

const LIGHT_TAB_MAP = {
  funding: { tab: 'rates', label: '利率管道' },
  credit: { tab: 'rates', label: '利率管道' },
  curve: { tab: 'rates', label: '利率管道' },
  inflation: { tab: 'macro', label: '宏观脉搏' },
  growth: { tab: 'macro', label: '宏观脉搏' },
  eq_bond_corr: { tab: 'style', label: '风格波动' },
};

export function buildPlayHint(episode, spec, strategiesMeta = null) {
  const lights = episode?.prompt?.pulse_6_lights || {};
  const orderedKeys = ['funding', 'eq_bond_corr', 'inflation', 'credit', 'curve', 'growth'];

  const dangerKeys = orderedKeys.filter((k) => lights[k]?.level === 'danger');
  const warnKeys = orderedKeys.filter((k) => lights[k]?.level === 'warn');
  const focusKeys =
    dangerKeys.length > 0
      ? dangerKeys.slice(0, 3)
      : warnKeys.length > 0
      ? warnKeys.slice(0, 2)
      : ['inflation', 'funding', 'eq_bond_corr'];

  const focusDesc = focusKeys
    .map((k) => `${LIGHT_CN_NAME[k]}处于「${lights[k]?.label || '正常'}」（${lights[k]?.value_text || ''}）`)
    .join('；');

  let recommendedTab = { tab: 'assets', label: '跨资产' };
  if (dangerKeys.length > 0) {
    recommendedTab = LIGHT_TAB_MAP[dangerKeys[0]] || recommendedTab;
  } else if (warnKeys.length > 0) {
    recommendedTab = LIGHT_TAB_MAP[warnKeys[0]] || recommendedTab;
  }

  // Build non-spoiler mechanism reasoning prompt strictly from T0 lights
  const steps = [];
  if (lights.funding?.level === 'danger' || lights.credit?.level === 'danger') {
    steps.push('先区分融资压力的水平与方向。高位收窄可能意味着压力正在缓解，再查哪些策略需要持续借款。');
  } else if (lights.inflation?.level === 'danger' && (lights.eq_bond_corr?.level === 'danger' || lights.eq_bond_corr?.level === 'warn')) {
    steps.push('先看股债相关性开关：通胀高企叠加股债相关性为正，依赖“美债对冲股票”的静态/杠杆配置前提已被破坏，优先排查传统多头。');
  } else if (lights.growth?.level === 'danger' && lights.eq_bond_corr?.level === 'ok') {
    steps.push('先分清衰退类型：增长走弱但股债保持负相关（美债仍具避险功能），区分“怕信用紧缩的高风险套息”与“受益防御/趋势的策略”。');
  } else if (dangerKeys.length === 0 && warnKeys.length === 0) {
    steps.push('6 盏灯全绿无明显紧缩报警：此时风险溢价与股债缓冲机制正常运转，注意避免过度保守（纯持现金在温和扩张期踏空成本极高）。');
  } else {
    steps.push('信号呈现分化/过渡特征：先切换到上方建议图表观察近 6 个月的斜率变化（是单边加速，还是来回拉锯），再对照各策略 ⓘ 里的死穴做排除法。');
  }

  if (spec?.level === 5 && spec.candidate_ids?.includes('overfit_micro_alpha')) {
    steps.push('L5 特别提醒：看到样本内曲线过于丝滑、夏普异常高企的策略，务必警惕换手滑点与样本外衰减陷阱。');
  }

  return {
    focus_lights: focusKeys,
    recommended_tab: recommendedTab.tab,
    recommended_tab_label: recommendedTab.label,
    signal_summary: dangerKeys.length > 0 || warnKeys.length > 0
      ? `当前 T0 最刺眼的盘面约束：${focusDesc}。`
      : `当前 T0 6 盏灯均处于温和/宽松区（${focusDesc}）。`,
    reasoning_steps: steps,
  };
}

// ---------------- Dual-Track Process Alignment & Dynamic Attribution ----------------

function getStratName(id, strategiesMeta) {
  const m = Array.isArray(strategiesMeta) ? strategiesMeta.find((s) => s.id === id) : null;
  return m?.short_name || m?.name || id;
}

function getStratObj(id, strategiesMeta) {
  return Array.isArray(strategiesMeta) ? strategiesMeta.find((s) => s.id === id) || null : null;
}

export function analyzeProcessAndAttribution(episode, level, submission, evalCore, strategiesMeta = null) {
  const lights = episode?.prompt?.pulse_6_lights || {};
  const reveal = episode?.reveal || {};
  const domRegime = reveal.dominant_regime || 'goldilocks';
  const t0Regime = reveal.t0_observable_regime || domRegime;
  const isSurprise = Boolean(reveal.is_surprise_shift);
  const ranked = evalCore.ranked || [];
  const worstOrder = evalCore.worstOrder || [];
  const best = ranked[0];
  const worst = worstOrder[0];

  const domCn = REGIME_CN_FALLBACK[domRegime] || domRegime;
  const t0Cn = REGIME_CN_FALLBACK[t0Regime] || t0Regime;

  // Identify primary user strategy (pick for L1/L2, highest weight for L3-L5)
  let primarySid = null;
  let primaryWeight = 1.0;
  if (level <= 2) {
    primarySid = submission?.pick || null;
  } else {
    const w0 = submission?.step_weights?.[0] || submission?.weights || {};
    let bestW = -1;
    for (const [k, v] of Object.entries(w0)) {
      const nv = Number(v || 0);
      if (nv > bestW) {
        bestW = nv;
        primarySid = k;
        primaryWeight = nv;
      }
    }
  }

  const primaryMeta = getStratObj(primarySid, strategiesMeta);
  const primaryName = getStratName(primarySid, strategiesMeta);
  const bestName = best ? getStratName(best.id, strategiesMeta) : '—';
  const worstName = worst ? getStratName(worst.id, strategiesMeta) : '—';
  const primaryStats = ranked.find((r) => r.id === primarySid);

  // Detect explicit T0 kill-switch violations strictly from observable T0 lights
  const t0FundingDanger = lights.funding?.level === 'danger';
  const t0InflationDanger = lights.inflation?.level === 'danger';
  const t0CorrDanger = lights.eq_bond_corr?.level === 'danger';
  const t0AllCalm = Object.values(lights).every((l) => l && l.level === 'ok');

  let hitKillSwitch = false;
  let killReason = '';

  if (evalCore.overfitTrapTriggered) {
    hitKillSwitch = true;
    killReason = '给未经样本外检验的高换手过拟合陷阱卡分配了超 15% 权重，踩中典型数据窥探（p-hacking）误区。';
  } else if (primarySid && primaryWeight >= 0.35) {
    const lev = primaryMeta?.implied_leverage ?? STRATEGY_LEVERAGE[primarySid] ?? 1.0;
    if (t0FundingDanger && lev >= 1.5 && ['fx_carry', 'low_beta_bab', 'mean_reversion', 'all_weather'].includes(primarySid)) {
      hitKillSwitch = true;
      killReason = `T0 时融资管道已亮红灯（${lights.funding.value_text}），仍重仓隐含杠杆 ${lev.toFixed(1)}x 的【${primaryName}】，直接撞上融资去杠杆死穴。`;
    } else if (t0InflationDanger && t0CorrDanger && ['classic_60_40', 'all_weather'].includes(primarySid)) {
      hitKillSwitch = true;
      killReason = `T0 已明确显示高通胀（${lights.inflation.value_text}）叠加股债正相关（${lights.eq_bond_corr.value_text}），仍主攻依赖股债负相关对冲的【${primaryName}】。`;
    }
  }

  const overDefensive = primarySid === 'cash_tbill' && primaryWeight >= 0.5 && t0AllCalm && best && best.id !== 'cash_tbill';
  const alignedWithT0 = Boolean(primaryMeta?.thrives_in?.includes(t0Regime));

  let verdict = 'aligned';
  let label = '过程与结果一致';
  let tone = 'good';

  if (hitKillSwitch) {
    verdict = 'hit_kill_switch';
    label = '撞上 T0 明牌死穴';
    tone = 'bad';
  } else if (!evalCore.survived) {
    verdict = 'hit_kill_switch';
    label = '触碰资金生存红线';
    tone = 'bad';
  } else if (isSurprise && alignedWithT0 && evalCore.score < 70) {
    verdict = 'good_process_shock';
    label = '事前逻辑合理 · 遭遇外生切换';
    tone = 'shock';
  } else if (overDefensive && evalCore.score < 70) {
    verdict = 'over_defensive';
    label = '全绿盘面过度保守';
    tone = 'warn';
  } else if (evalCore.score >= 70) {
    verdict = 'aligned';
    label = '组合与预测综合得分较高';
    tone = 'good';
  } else {
    verdict = 'missed_signal';
    label = '复查体制预测和组合表现';
    tone = 'warn';
  }

  // Build specific dynamic attribution bullets tailored to THIS user's submission
  const points = [];
  if (killReason) {
    points.push(killReason);
  } else if (verdict === 'good_process_shock') {
    points.push(
      `区分过程与结果：T0 可观测盘面指向【${t0Cn}】，选择【${primaryName}】在事前逻辑上合理；但未来发生了难以提前预判的外生体制切换（转入【${domCn}】），说明现实交易不能只靠单押方向，必须配合分散与风控。`
    );
  } else if (overDefensive) {
    points.push(
      `T0 6 盏灯全绿（通胀受控、融资宽松、股债负相关），重仓【${primaryName}】虽无回撤，但错过了温和扩张期的风险溢价（同期最佳【${bestName}】收益 ${(best.cum_ret * 100).toFixed(1)}%）。`
    );
  }

  if (primarySid && primaryStats) {
    const pRet = `${primaryStats.cum_ret >= 0 ? '+' : ''}${(primaryStats.cum_ret * 100).toFixed(1)}%`;
    const pDd = `-${(primaryStats.max_dd * 100).toFixed(1)}%`;
    if (best && primarySid === best.id) {
      points.push(
        `你的主攻【${primaryName}】拿到候选池第 1（累计 ${pRet}，最大回撤 ${pDd}），完美契合本段【${domCn}】体制的收益引擎。`
      );
    } else if (best) {
      const bRet = `${best.cum_ret >= 0 ? '+' : ''}${(best.cum_ret * 100).toFixed(1)}%`;
      const bMeta = getStratObj(best.id, strategiesMeta);
      const bReason = bMeta?.mechanism_card?.source_of_return || bMeta?.one_liner || '';
      points.push(
        `对比复盘：你主攻的【${primaryName}】实现 ${pRet}（回撤 ${pDd}），落后于本局最佳【${bestName}】（${bRet}）——后者在【${domCn}】下的核心优势在于：${bReason}`
      );
    }
  }

  if (level === 2 && submission?.veto && worst) {
    const vetoName = getStratName(submission.veto, strategiesMeta);
    const vetoStats = ranked.find((r) => r.id === submission.veto);
    const vRet = vetoStats ? `${vetoStats.cum_ret >= 0 ? '+' : ''}${(vetoStats.cum_ret * 100).toFixed(1)}%` : '—';
    const wRet = `${worst.cum_ret >= 0 ? '+' : ''}${(worst.cum_ret * 100).toFixed(1)}%`;
    if (submission.veto === worst.id) {
      points.push(`排雷精准：你成功否决了本局最大雷区【${vetoName}】（实盘 ${vRet}），避开了最致命的策略死穴。`);
    } else {
      const wMeta = getStratObj(worst.id, strategiesMeta);
      const wKill = wMeta?.mechanism_card?.kill_switch || '';
      points.push(
        `排雷偏差：你否决了【${vetoName}】（${vRet}），但真正爆雷最惨的是【${worstName}】（${wRet}）——记住它的死穴：${wKill}`
      );
    }
  }

  if (isSurprise && verdict !== 'good_process_shock') {
    points.push(`体制演进提示：本题 T0 表观信号偏向【${t0Cn}】，但未来 12M 主导体制切换为【${domCn}】，属于高难度转折病例。`);
  }

  return {
    verdict,
    label,
    tone,
    t0_regime: t0Regime,
    t0_regime_name: t0Cn,
    dominant_regime_name: domCn,
    is_surprise_shift: isSurprise,
    points,
  };
}

// ---------------- 5-Lesson Interactive Bootcamp (Guided Scaffolding Curriculum) ----------------

export const CAMP_LESSONS = [
  {
    id: 'camp_01',
    order: 1,
    tag: '第 1 课',
    title: '读懂 6 盏仪表灯',
    subtitle: '区分绝对水平、半年变化和潜在风险',
    focus_concept: '通胀压力 × 融资流动性 × 股债相关性联立定位',
    mode: 'signal_regime',
    est_minutes: 3,
    questions: [
      {
        qid: 'c1_q1',
        episode_id: 'ep_0174',
        fallback_regime: 'stagflation',
        recommended_tab: 'macro',
        highlight_lights: ['inflation', 'curve', 'eq_bond_corr'],
        step1_prompt: '同时观察通胀、曲线和股债相关性，哪种描述符合盘面？',
        step1_options: [
          '通胀高、曲线倒挂，股债相关性仍为正',
          '经济通缩衰退，但美债负相关仍在有效兜底股市',
          '通胀温和受控，融资宽松，风险溢价正常运转',
        ],
        step1_correct: 0,
        regime_choices: ['stagflation', 'goldilocks', 'deflation_bust', 'choppy_range'],
        correct_regime: 'stagflation',
        takeaway: '股债相关系数从 +0.514 降至 +0.492，仍然为正。高通胀、倒挂与正相关同时出现，提示利率冲击风险。判断滞胀还要核对增长。',
      },
      {
        qid: 'c1_q2',
        episode_id: 'ep_0102',
        fallback_regime: 'liquidity_crunch',
        recommended_tab: 'rates',
        highlight_lights: ['funding', 'credit', 'growth'],
        step1_prompt: '切换到「利率管道」核对 NFCI 与信用利差，优先防范哪种风险？',
        step1_options: [
          '需求过热带动商品上涨，属于良性再通胀扩张',
          'NFCI 偏高，Baa 利差在高位继续走宽，需防范融资挤兑',
          '宏观无方向拉锯，属于低波宽幅震荡箱体',
        ],
        step1_correct: 1,
        regime_choices: ['liquidity_crunch', 'reflation', 'goldilocks', 'choppy_range'],
        correct_regime: 'liquidity_crunch',
        takeaway: 'NFCI 高于零意味着金融条件比长期平均更紧。这里 Baa 利差半年走宽 18bp，融资压力值得跟踪，尚不能断言市场已经冻结。',
      },
      {
        qid: 'c1_q3',
        episode_id: 'ep_0048',
        fallback_regime: 'goldilocks',
        recommended_tab: 'assets',
        highlight_lights: ['inflation', 'funding', 'eq_bond_corr'],
        step1_prompt: '若担心危机而选择只持有现金，可能忽视什么？',
        step1_options: [
          '股债相关性已翻正，必须立刻做空国债',
          '融资管道紧绷，所有带杠杆的配置都会马上强平',
          '只考虑现金的低波动，却忽略了扩张延续时的机会成本',
        ],
        step1_correct: 2,
        regime_choices: ['goldilocks', 'stagflation', 'liquidity_crunch', 'deflation_bust'],
        correct_regime: 'goldilocks',
        takeaway: '增长仍为正，通胀温和，金融条件偏松。若扩张延续，现金有机会成本。即便所有灯都绿，仍可能发生突发冲击。',
      },
    ],
  },
  {
    id: 'camp_02',
    order: 2,
    tag: '第 2 课',
    title: '股债相关性开关',
    subtitle: '为什么 60/40 与全天候会在通胀冲击期瞬间失灵？',
    focus_concept: '全天候 / 60-40 vs 时间序列动量 / 现金',
    mode: 'guided_pick_veto',
    est_minutes: 3,
    questions: [
      {
        qid: 'c2_q1',
        episode_id: 'ep_0052',
        fallback_regime: 'stagflation',
        recommended_tab: 'style',
        highlight_lights: ['inflation', 'curve', 'eq_bond_corr'],
        candidates: ['all_weather', 'classic_60_40', 'tsmom', 'cash_tbill'],
        step1_prompt: '第一步：先找出打穿传统分散组合的“致命开关”',
        step1_options: [
          '通胀低迷 + 股债深度负相关，长债正强力对冲股市下跌',
          'CPI 高企且股债相关性为正，债券的分散效果减弱',
          '融资宽松无波动，跨资产完全失去趋势',
        ],
        step1_correct: 1,
        acceptable_picks: ['tsmom', 'cash_tbill'],
        acceptable_vetos: ['classic_60_40', 'all_weather'],
        takeaway: '正相关削弱分散效果。趋势策略只有在方向信号跟上、行情继续时才可能占优。现金则降低股债价格波动的影响。',
      },
      {
        qid: 'c2_q2',
        episode_id: 'ep_0076',
        fallback_regime: 'stagflation',
        recommended_tab: 'macro',
        highlight_lights: ['inflation', 'growth', 'eq_bond_corr'],
        candidates: ['all_weather', 'classic_60_40', 'tsmom', 'cash_tbill'],
        step1_prompt: '第一步：观察通胀飙升与增长放缓并存，哪类策略最容易吃双向伤害？',
        step1_options: [
          '零久期、吃短端政策利率的现金短债',
          '允许双向做空的跨资产时间序列动量',
          '同时做多股票和债券的组合（全天候 / 60-40）',
        ],
        step1_correct: 2,
        acceptable_picks: ['tsmom', 'cash_tbill'],
        acceptable_vetos: ['all_weather', 'classic_60_40'],
        takeaway: '这个历史窗口里，债券价格下跌。全天候在使用杠杆时还要承担融资成本，普通 60/40 没有这项额外借款。',
      },
      {
        qid: 'c2_q3',
        episode_id: 'ep_0048',
        fallback_regime: 'goldilocks',
        recommended_tab: 'assets',
        highlight_lights: ['inflation', 'funding', 'eq_bond_corr'],
        candidates: ['all_weather', 'classic_60_40', 'tsmom', 'cash_tbill'],
        step1_prompt: '第一步：反证实验——当 6 盏灯全绿且股债保持负相关，开关处于什么状态？',
        step1_options: [
          '股债负相关且金融条件偏松，有利于分散风险',
          '必须死守现金等待崩盘',
          '必须重仓做空股票与美债',
        ],
        step1_correct: 0,
        acceptable_picks: ['all_weather', 'classic_60_40'],
        acceptable_vetos: ['cash_tbill'],
        takeaway: '负相关有助降低组合波动。若债券也下跌，或融资成本快速上升，就要重新检验这一优势。',
      },
    ],
  },
  {
    id: 'camp_03',
    order: 3,
    tag: '第 3 课',
    title: '融资管道与负凸性',
    subtitle: '走楼梯慢慢涨、坐电梯瞬间跌：盯死 NFCI 与隐含杠杆',
    focus_concept: 'FX Carry / 低Beta BAB vs 质量防御 / 现金',
    mode: 'guided_pick_veto',
    est_minutes: 3,
    questions: [
      {
        qid: 'c3_q1',
        episode_id: 'ep_0171',
        fallback_regime: 'liquidity_crunch',
        recommended_tab: 'rates',
        highlight_lights: ['funding', 'credit', 'growth'],
        candidates: ['fx_carry', 'low_beta_bab', 'equity_quality', 'cash_tbill'],
        step1_prompt: '第一步：融资压力和利差虽有回落，水平仍高。若再受冲击，哪些行为会放大亏损？',
        step1_options: [
          '因为融资成本降到零，套利机会消失',
          '因为低盈利垃圾股暴涨碾压高盈利质量股',
          '同业被迫同步去杠杆平仓（Margin Call / Carry Unwind），越拥挤跌越狠',
        ],
        step1_correct: 2,
        acceptable_picks: ['equity_quality', 'cash_tbill'],
        acceptable_vetos: ['low_beta_bab', 'fx_carry'],
        takeaway: '这里 Baa 利差收窄 20bp、NFCI 回落 0.18，但都在高位。若融资再度收紧，借款受限可能迫使机构同时减仓。',
      },
      {
        qid: 'c3_q2',
        episode_id: 'ep_0102',
        fallback_regime: 'liquidity_crunch',
        recommended_tab: 'rates',
        highlight_lights: ['funding', 'credit', 'growth'],
        candidates: ['fx_carry', 'low_beta_bab', 'equity_quality', 'cash_tbill'],
        step1_prompt: '第一步：NFCI 和 Baa 利差都在高位，若融资条件进一步收紧，应优先防范什么？',
        step1_options: [
          '远离 2x 杠杆套利踩踏，转向高盈利现金流质量因子或零杠杆短债',
          '趁利差走宽加杠杆博取外汇套息高利息',
          '加杠杆买入低 Beta 股票赌其抗跌',
        ],
        step1_correct: 0,
        acceptable_picks: ['equity_quality', 'cash_tbill'],
        acceptable_vetos: ['low_beta_bab', 'fx_carry'],
        takeaway: '低 Beta 描述股票对市场的敏感度。本例的低 Beta 多空策略还依赖融资，融资压力可以抵消防御效果。',
      },
      {
        qid: 'c3_q3',
        episode_id: 'ep_0009',
        fallback_regime: 'goldilocks',
        recommended_tab: 'rates',
        highlight_lights: ['funding', 'credit', 'curve'],
        candidates: ['fx_carry', 'low_beta_bab', 'equity_quality', 'cash_tbill'],
        step1_prompt: '第一步：为什么机构明知 Carry 有尾部风险，平时还是趋之若鹜？看当前盘面：',
        step1_options: [
          '当前融资极度紧张，高息货币即将崩盘',
          '融资条件偏松、信用利差较低，若汇率稳定则有机会赚取利差',
          '当前处于严重通缩衰退，只有质量因子能赚钱',
        ],
        step1_correct: 1,
        acceptable_picks: ['fx_carry', 'low_beta_bab'],
        acceptable_vetos: ['equity_quality', 'cash_tbill'],
        takeaway: '套息赚取利差，但汇率反向波动可能超过利差。NFCI 只反映美国金融条件，不能替代两国利差和汇率风险。',
      },
    ],
  },
  {
    id: 'camp_04',
    order: 4,
    tag: '第 4 课',
    title: '趋势延续与反复反转',
    subtitle: '正凸性不是免费午餐：学会识别趋势策略最怕的震荡磨损',
    focus_concept: 'TSMOM / 海龟突破 vs 统计套利反转',
    mode: 'guided_pick_veto',
    est_minutes: 3,
    questions: [
      {
        qid: 'c4_q1',
        episode_id: 'ep_0001',
        fallback_regime: 'stagflation',
        recommended_tab: 'assets',
        highlight_lights: ['inflation', 'curve', 'growth'],
        candidates: ['tsmom', 'turtle_breakout', 'mean_reversion', 'equity_quality'],
        step1_prompt: '第一步：切换到「跨资产」观察过去 24M 走势，这是单边大趋势还是箱体震荡？',
        step1_options: [
          '跨资产原地横盘，适合反复高抛低吸做短期反转',
          '商品与股票近期走势分化，若各自趋势延续，逆势交易会持续承压',
          '宏观风平浪静，无任何资产方向性变化',
        ],
        step1_correct: 1,
        acceptable_picks: ['turtle_breakout', 'tsmom'],
        acceptable_vetos: ['mean_reversion'],
        takeaway: '不同资产可以沿相反方向形成趋势。信号形成有延迟，遇到快速反转时，先前的仓位会造成损失。',
      },
      {
        qid: 'c4_q2',
        episode_id: 'ep_0034',
        fallback_regime: 'choppy_range',
        recommended_tab: 'assets',
        highlight_lights: ['growth', 'inflation', 'credit'],
        candidates: ['tsmom', 'turtle_breakout', 'mean_reversion', 'equity_quality'],
        step1_prompt: '第一步：宏观信号互相矛盾、既未衰退也未失控滞胀，跨资产拉锯时谁最吃亏？',
        step1_options: [
          '高抛低吸提供流动性的均值回归策略会瞬间爆仓',
          '盈利稳健的质量因子会被单边商品牛市吞噬',
          '追突破的趋势策略（TSMOM / 海龟）会反复遭遇假突破、左右挨耳光止损',
        ],
        step1_correct: 2,
        acceptable_picks: ['mean_reversion', 'equity_quality'],
        acceptable_vetos: ['tsmom', 'turtle_breakout'],
        takeaway: '假突破后反向止损，会叠加换手成本。均值回归还需要价格真的回到原先区间。',
      },
    ],
  },
  {
    id: 'camp_05',
    order: 5,
    tag: '第 5 课',
    title: '慢周期风格与过拟合幻觉',
    subtitle: '看穿估值极值反转，以及样本内夏普 4.0 的 AI 圣杯骗局',
    focus_concept: '价值 HML / 质量 RMW 与过拟合陷阱卡',
    mode: 'guided_pick_veto',
    est_minutes: 3,
    questions: [
      {
        qid: 'c5_q1',
        episode_id: 'ep_0147',
        fallback_regime: 'deflation_bust',
        recommended_tab: 'style',
        highlight_lights: ['curve', 'inflation', 'eq_bond_corr'],
        candidates: ['equity_value', 'equity_quality', 'equity_momentum', 'classic_60_40'],
        step1_prompt: '第一步：切换到「风格波动」页签，若过去 12 个月的风格强弱关系突然反转，哪类风险值得关注？',
        step1_options: [
          '动量强、价值弱。如果风格突然反转，赢家股组合可能大幅回撤',
          '估值泡沫永远不会破裂，满仓传统 60/40 即可高枕无忧',
          '融资管道已经彻底冻结，只有短债能买',
        ],
        step1_correct: 0,
        acceptable_picks: ['equity_value', 'equity_quality'],
        acceptable_vetos: ['classic_60_40', 'equity_momentum'],
        takeaway: '本例过去 12 个月的动量因子强、价值因子弱。它们的历史差距能提示反转风险，不能确定何时反转。',
      },
      {
        qid: 'c5_q2',
        episode_id: 'ep_0076',
        fallback_regime: 'stagflation',
        recommended_tab: 'macro',
        highlight_lights: ['inflation', 'growth', 'eq_bond_corr'],
        candidates: ['overfit_micro_alpha', 'turtle_breakout', 'equity_value', 'cash_tbill'],
        show_in_sample_curves: true,
        step1_prompt: '第一步：点开下方【AI微结构圣杯】的 ⓘ 查看它的 24M 回测净值——为什么它最危险？',
        step1_options: [
          '它的 24M 历史曲线最漂亮，说明找到了穿越所有宏观体制的圣杯',
          '应核查样本外表现、参数试验次数与交易成本，排除过拟合',
          '因为它的隐含杠杆为 0，在通胀期会严重踏空',
        ],
        step1_correct: 1,
        acceptable_picks: ['turtle_breakout', 'equity_value', 'cash_tbill'],
        acceptable_vetos: ['overfit_micro_alpha'],
        takeaway: '高夏普本身不能证明过拟合。本题故意设置了失效模型，真实评估还要查独立样本、试验次数和交易成本。',
      },
    ],
  },
];

export function resolveCampEpisode(bundle, qSpec) {
  const eps = bundle?.episodes || [];
  let ep = eps.find((e) => e.id === qSpec.episode_id);
  if (!ep && qSpec.fallback_regime) {
    ep =
      eps.find(
        (e) =>
          e.reveal?.dominant_regime === qSpec.fallback_regime &&
          !e.reveal?.is_surprise_shift
      ) || eps[0];
  }
  return ep || eps[0];
}

export function evaluateCampQuestion(lesson, qSpec, answer) {
  const step1Hit = Number.isInteger(answer?.step1_idx) && Number(answer?.step1_idx) === Number(qSpec.step1_correct);

  if (lesson.mode === 'signal_regime') {
    const regimeHit = answer?.regime_guess === qSpec.correct_regime;
    const score = (step1Hit ? 40 : 0) + (regimeHit ? 60 : 0);
    return {
      passed: step1Hit && regimeHit,
      score,
      step1_hit: step1Hit,
      step2_hit: regimeHit,
      pick_hit: regimeHit,
      veto_hit: true,
    };
  }

  const pickHit = (qSpec.acceptable_picks || []).includes(answer?.pick);
  const vetoHit = (qSpec.acceptable_vetos || []).includes(answer?.veto);
  const score = (step1Hit ? 30 : 0) + (pickHit ? 35 : 0) + (vetoHit ? 35 : 0);
  return {
    passed: step1Hit && pickHit && vetoHit,
    score,
    step1_hit: step1Hit,
    step2_hit: pickHit && vetoHit,
    pick_hit: pickHit,
    veto_hit: vetoHit,
  };
}

export function markCampLessonCompleted(profileInput, lessonId, avgScore) {
  const base = profileInput ? JSON.parse(JSON.stringify(profileInput)) : createDefaultProfile();
  if (!base.camp) {
    base.camp = { completed_lessons: [], lesson_scores: {}, dismissed_welcome: false };
  }
  if (!Array.isArray(base.camp.completed_lessons)) {
    base.camp.completed_lessons = [];
  }
  if (!base.camp.completed_lessons.includes(lessonId)) {
    base.camp.completed_lessons.push(lessonId);
  }
  if (!base.camp.lesson_scores) base.camp.lesson_scores = {};
  const prev = Number(base.camp.lesson_scores[lessonId] || 0);
  base.camp.lesson_scores[lessonId] = Math.max(prev, Math.round(avgScore));
  base.updated_at = new Date().toISOString();
  return base;
}
