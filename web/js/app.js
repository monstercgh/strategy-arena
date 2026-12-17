// Strategy Arena - Mobile-First Web Application Controller
// Strict anti-spoiler invariant: never render episode.reveal before state.phase === 'reveal'
// (or Bootcamp feedback phase after user submits their guided reasoning).

import {
  LEVEL_CONFIG, buildChecks, learningProgress,
  REGIME_IDS,
  STRATEGY_IDS,
  CAMP_LESSONS,
  selectNextEpisode,
  buildQuestionSpec,
  evaluateSubmission,
  simulateSurvivalPath,
  updateProfileAfterRound,
  exportRoundMarkdown,
  normalizeWeights,
  buildPlayHint,
  resolveCampEpisode,
  evaluateCampQuestion,
  markCampLessonCompleted,
} from './core.js';

import {
  loadProfile,
  saveProfile,
  resetProfile,
  getStorageMode,
  exportProfileJson,
  parseImportedProfileJson,
} from './storage.js';

import {
  renderMultiLineChart,
  renderSurvivalDualBar,
  renderMasteryRadar,
} from './charts.js';

const PULSE_TITLES = {
  growth: '工业产出',
  inflation: 'CPI 同比',
  curve: '曲线 10Y-3M',
  credit: 'Baa 利差',
  funding: '融资 NFCI',
  eq_bond_corr: '股债相关',
};

function extractCompactNumber(valueText) {
  if (!valueText) return '—';
  const cleaned = String(valueText).replace(/\(.*?\)/g, '').trim();
  const m = cleaned.match(/([+-]?\d+(?:\.\d+)?%?)\s*$/);
  return m ? m[1] : cleaned;
}

const DIR_ARROW = { up: '↗', down: '↘', flat: '→' };

const CATEGORY_TITLES = {
  macro_beta: 'A 类 · 宏观 Beta 与跨资产配置',
  trend_convexity: 'B 类 · 趋势与波动率凸性',
  equity_factor: 'C 类 · 权益多因子与风格',
  carry_arb: 'D 类 · 利差套利与统计反转',
  trap_friction: 'E 类 · 实战陷阱与过拟合警报',
};

const CHART_TABS = [
  { id: 'assets', label: '跨资产' },
  { id: 'macro', label: '宏观脉搏' },
  { id: 'rates', label: '利率管道' },
  { id: 'style', label: '风格波动' },
];

const state = {
  bundle: null,
  profile: null,
  activeTab: 'play', // 'camp' | 'play' | 'codex' | 'profile'
  phase: 'play', // 'play' | 'reveal'
  episode: null,
  spec: null,
  chartTab: 'assets',
  hiddenSeries: new Set(),
  hintVisible: false,
  usedHint: false,
  // Current round user inputs
  pick: null,
  veto: null,
  regimeGuess: null,
  confidence: 0.7,
  weightsPct: {}, // integer 0..100 summing to 100
  // L4/L5 stepped simulation
  stepStage: 0, // 0 (T0), 1 (T+6M), 2 (T+12M)
  stepWeights: {}, // { 0: {...}, 6: {...}, 12: {...} }
  liveSurvival: { nav: 100, margin: 100, lp: 100, snapshotLights: null, assetDeltas: null },
  evalResult: null,
  lastSubmission: null,
  // Bootcamp (5-Lesson Interactive Scaffolding) state
  camp: {
    lessonId: null,
    qIdx: 0,
    phase: 'question', // 'question' | 'feedback' | 'summary'
    episode: null,
    chartTab: 'assets',
    hiddenSeries: new Set(),
    step1Idx: null,
    regimeGuess: null,
    pick: null,
    veto: null,
    scores: [],
    lastResult: null,
  },
  // Filters (L5 custom practice)
  sourceFilter: '',
  regimeFilter: '',
};

const $main = document.getElementById('main-view');
const $thumbBar = document.getElementById('thumb-bar');
const $levelPill = document.getElementById('btn-level-pill');
const $streakPill = document.getElementById('streak-pill');
const $sheetBackdrop = document.getElementById('sheet-backdrop');
const $sheetTitle = document.getElementById('sheet-title');
const $sheetBody = document.getElementById('sheet-body');
const $sheetClose = document.getElementById('sheet-close');
const $toast = document.getElementById('toast');

let toastTimer = null;
function showToast(msg) {
  $toast.textContent = msg;
  $toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.add('hidden'), 2400);
}

function getStrategyMeta(id) {
  return state.bundle?.strategies?.find((s) => s.id === id) || {
    id,
    name: id,
    short_name: id,
    one_liner: '',
    implied_leverage: 1.0,
    mechanism_card: {},
  };
}

function getRegimeMeta(id) {
  return state.bundle?.regimes?.find((r) => r.id === id) || {
    id,
    name: id,
    short_name: id,
    color: '#38bdf8',
    one_liner: '',
    signals: [],
  };
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPct(dec, digits = 1) {
  if (!Number.isFinite(dec)) return '—';
  const v = dec * 100;
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

function applyColorScheme() {
  const scheme = state.profile?.settings?.color_scheme || 'intl';
  const theme = state.profile?.settings?.theme || 'light';
  document.documentElement.setAttribute('data-color-scheme', scheme);
  document.documentElement.setAttribute('data-theme', theme);
}

function updateTopBar() {
  const lvl = state.profile?.current_level || 1;
  const cfg = LEVEL_CONFIG[lvl] || LEVEL_CONFIG[1];
  $levelPill.textContent = cfg.code;
  const st = state.profile?.streak || 0;
  $streakPill.textContent = st > 0 ? `${st}连胜` : `${state.profile?.total_rounds || 0}题`;
}

// ---------------- Bottom Sheet Drawer (Never resets play/camp state) ----------------
function openSheet(title, htmlContent, afterRender = null) {
  $sheetTitle.textContent = title;
  $sheetBody.innerHTML = htmlContent;
  $sheetBackdrop.classList.remove('hidden');
  $sheetBackdrop.setAttribute('aria-hidden', 'false');
  if (typeof afterRender === 'function') afterRender($sheetBody);
}

function closeSheet() {
  $sheetBackdrop.classList.add('hidden');
  $sheetBackdrop.setAttribute('aria-hidden', 'true');
}

function openStrategySheet(sid, opts = {}) {
  const s = getStrategyMeta(sid);
  const mc = s.mechanism_card || {};
  const thrives = (s.thrives_in || []).map((r) => getRegimeMeta(r).short_name).join('、') || '—';
  const killed = (s.killed_by || []).map((r) => getRegimeMeta(r).short_name).join('、') || '—';
  const epRef = opts.episode || (state.activeTab === 'camp' ? state.camp.episode : state.episode);
  const inSample = epRef?.prompt?.in_sample_strategy_curves?.[sid];
  const allowInSample = Boolean(opts.forceInSample) || (state.activeTab === 'play' && state.spec?.level >= 4);
  const showInSample = allowInSample && Array.isArray(inSample) && inSample.length > 2;

  openSheet(
    `${s.name}`,
    `
      <div class="sub-text">${esc(s.one_liner)} · 隐含杠杆 <strong class="num">${Number(s.implied_leverage ?? 1).toFixed(1)}x</strong></div>
      ${
        showInSample
          ? `<div class="mech-block">
              <div class="mech-label">样本内过去 24M 回测净值（起点=100）</div>
              <div class="canvas-wrap"><canvas id="sheet-insample-canvas"></canvas></div>
            </div>`
          : ''
      }
      <div class="mech-block">
        <div class="mech-label">赚什么钱（收益来源）</div>
        <div>${esc(mc.source_of_return || '—')}</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">收益形态（凸性）</div>
        <div>${esc(mc.payoff_shape || '—')}</div>
      </div>
      <div class="mech-block">
        <div class="mech-label kill">核心死穴（Kill Switch）</div>
        <div>${esc(mc.kill_switch || '—')}</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">适配体制 vs 忌讳体制</div>
        <div>顺风：<strong>${esc(thrives)}</strong><br/>死穴：<strong style="color:var(--down)">${esc(killed)}</strong></div>
      </div>
      <div class="mech-block">
        <div class="mech-label">经典案例与文献</div>
        <div>${esc(mc.classic_case || '—')}<br/><span class="sub-text">${esc(mc.paper_ref || '')}</span></div>
      </div>
    `,
    () => {
      if (showInSample) {
        const cv = document.getElementById('sheet-insample-canvas');
        renderMultiLineChart(
          cv,
          [{ key: sid, name: s.short_name, color: '#0284c7', data: inSample }],
          epRef.prompt.timeline_labels,
          { height: 150, baseLine: 100 }
        );
      }
    }
  );
}

function openMetricHelpSheet() {
  openSheet(
    '跨资产市场语言速查',
    `
      <div class="mech-block">
        <div class="mech-label">宏观发布滞后 (+1M)</div>
        <div>CPI、工业产出、失业率均已模拟真实世界的 1 个月发布滞后；市场价格与利差则同步反映预期。</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">收益率曲线 (10Y - 3M)</div>
        <div>长端收益率减短端收益率。负值为倒挂，半年差值增加为变陡。倒挂也可能正在缓解。</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">融资流动性 (NFCI)</div>
        <div>芝加哥联储金融条件指数高于零表示比长期平均更紧。本游戏用 +0.7 标注高压力区。是否被迫减仓还取决于杠杆和回撤。</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">股债 12M 滚动相关性</div>
        <div>负相关有助分散风险，正相关时这种作用减弱。相关系数不决定下一期涨跌，也无法单独说明原因。</div>
      </div>
    `
  );
}

// ---------------- Round Initialization ----------------
function initWeightsForCandidates(candidateIds) {
  const n = candidateIds.length;
  const base = Math.floor(100 / n / 5) * 5;
  const map = {};
  let rem = 100;
  candidateIds.forEach((id, idx) => {
    if (idx === n - 1) {
      map[id] = rem;
    } else {
      map[id] = base;
      rem -= base;
    }
  });
  return map;
}

function startNewRound(excludeId = null) {
  const level = state.profile.current_level || 1;
  const opts = { level, excludeId };
  if (level === 5) {
    if (state.sourceFilter) opts.sourceFilter = state.sourceFilter;
    if (state.regimeFilter) opts.regimeFilter = state.regimeFilter;
  }
  const ep = selectNextEpisode(state.bundle, state.profile, opts);
  const spec = buildQuestionSpec(ep, level, state.bundle.strategies);

  state.phase = 'play';
  state.episode = ep;
  state.spec = spec;
  state.answers = {};
  state.checks = level <= 2 ? buildChecks(ep,level,spec.candidate_ids) : null;
  state.chartTab = 'assets';
  state.hiddenSeries = new Set();
  state.hintVisible = false;
  state.usedHint = false;
  state.pick = null;
  state.veto = null;
  state.regimeGuess = null;
  state.confidence = 0.7;
  state.weightsPct = initWeightsForCandidates(spec.candidate_ids);
  state.stepStage = 0;
  state.stepWeights = {};
  state.liveSurvival = { nav: 100, margin: 100, lp: 100, snapshotLights: null, assetDeltas: null };
  state.evalResult = null;
  state.lastSubmission = null;

  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------- Chart Builders (With L4/L5 Step Continuation) ----------------
function sliceExtend(baseArr, futArr, extraMonths) {
  if (!extraMonths || !Array.isArray(futArr)) return baseArr || [];
  return [...(baseArr || []), ...futArr.slice(0, extraMonths)];
}

function getChartConfigForTab(episode, tabId, extraMonths = 0) {
  const prompt = episode.prompt;
  const c = prompt.charts;
  const cf = extraMonths > 0 ? episode.future_engine?.charts_future : null;
  const labels = sliceExtend(prompt.timeline_labels, cf?.timeline_labels, extraMonths);
  const extraOpts =
    extraMonths > 0 && cf
      ? { dividerIndex: prompt.timeline_labels.length - 1, dividerLabel: 'T0 建仓' }
      : {};

  if (tabId === 'assets') {
    return {
      labels,
      opts: { baseLine: 100, height: 176, ...extraOpts },
      series: [
        { key: 'equity', name: '股票', color: '#2563eb', data: sliceExtend(c.assets_rebased.equity, cf?.assets_rebased?.equity, extraMonths) },
        { key: 'bond_10y', name: '10Y债', color: '#7c3aed', data: sliceExtend(c.assets_rebased.bond_10y, cf?.assets_rebased?.bond_10y, extraMonths) },
        { key: 'commodity', name: '商品', color: '#d97706', data: sliceExtend(c.assets_rebased.commodity, cf?.assets_rebased?.commodity, extraMonths) },
        { key: 'fx_carry', name: 'Carry', color: '#059669', data: sliceExtend(c.assets_rebased.fx_carry, cf?.assets_rebased?.fx_carry, extraMonths) },
      ],
    };
  }
  if (tabId === 'macro') {
    return {
      labels,
      opts: { zeroLine: true, ySuffix: '%', height: 176, ...extraOpts },
      series: [
        { key: 'cpi_yoy', name: 'CPI同比', color: '#dc2626', data: sliceExtend(c.macro_lagged.cpi_yoy, cf?.macro_lagged?.cpi_yoy, extraMonths) },
        { key: 'indpro_yoy', name: '工业产出', color: '#15803d', data: sliceExtend(c.macro_lagged.indpro_yoy, cf?.macro_lagged?.indpro_yoy, extraMonths) },
        { key: 'unrate', name: '失业率', color: '#d97706', data: sliceExtend(c.macro_lagged.unrate, cf?.macro_lagged?.unrate, extraMonths) },
      ],
    };
  }
  if (tabId === 'rates') {
    return {
      labels,
      opts: { zeroLine: true, height: 176, ...extraOpts },
      series: [
        { key: 'tb3ms', name: '3M利率%', color: '#2563eb', data: sliceExtend(c.rates_plumbing.tb3ms, cf?.rates_plumbing?.tb3ms, extraMonths) },
        { key: 'gs10', name: '10Y利率%', color: '#7c3aed', data: sliceExtend(c.rates_plumbing.gs10, cf?.rates_plumbing?.gs10, extraMonths) },
        { key: 'curve_10y_3m', name: '曲线10-3M', color: '#15803d', data: sliceExtend(c.rates_plumbing.curve_10y_3m, cf?.rates_plumbing?.curve_10y_3m, extraMonths) },
        { key: 'baa_spread', name: 'Baa利差', color: '#d97706', data: sliceExtend(c.rates_plumbing.baa_spread, cf?.rates_plumbing?.baa_spread, extraMonths) },
        { key: 'nfci', name: 'NFCI', color: '#dc2626', data: sliceExtend(c.rates_plumbing.nfci, cf?.rates_plumbing?.nfci, extraMonths) },
      ],
    };
  }
  const corrAll = sliceExtend(c.style_vol.eq_bond_corr, cf?.style_vol?.eq_bond_corr, extraMonths).map((v) =>
    Number((v * 100).toFixed(1))
  );
  return {
    labels,
    opts: { zeroLine: true, height: 176, ...extraOpts },
    series: [
      { key: 'eq_vol_12m', name: '股波%', color: '#2563eb', data: sliceExtend(c.style_vol.eq_vol_12m, cf?.style_vol?.eq_vol_12m, extraMonths) },
      { key: 'eq_bond_corr', name: '股债相关×100', color: '#dc2626', data: corrAll },
      { key: 'value_12m', name: '价值12M%', color: '#d97706', data: sliceExtend(c.style_vol.value_12m, cf?.style_vol?.value_12m, extraMonths) },
      { key: 'mom_12m', name: '动量12M%', color: '#059669', data: sliceExtend(c.style_vol.mom_12m, cf?.style_vol?.mom_12m, extraMonths) },
    ],
  };
}

function mountInteractiveChart(canvasId, readoutId, episode, tabId, hiddenSet, extraMonths = 0) {
  const canvas = document.getElementById(canvasId);
  const readout = document.getElementById(readoutId);
  if (!canvas || !readout || !episode) return;

  const cfg = getChartConfigForTab(episode, tabId, extraMonths);
  const ctrl = renderMultiLineChart(canvas, cfg.series, cfg.labels, {
    ...cfg.opts,
    hiddenKeys: Array.from(hiddenSet),
    onScrub(info) {
      const chips = info.values
        .map((v) => {
          const valTxt = Number.isFinite(v.value)
            ? `${v.value.toFixed(1)}${cfg.opts.ySuffix || ''}`
            : '—';
          return `<span class="readout-chip ${v.hidden ? 'is-hidden' : ''}" data-series-key="${esc(v.key)}">
            <span class="dot-sm" style="background:${v.color}"></span>
            <span>${esc(v.name)}</span>
            <strong class="num">${valTxt}</strong>
          </span>`;
        })
        .join('');
      readout.innerHTML = `<span class="readout-time num">${esc(info.label)}</span>${chips}`;
    },
  });

  readout.onclick = (e) => {
    const chip = e.target.closest('[data-series-key]');
    if (!chip) return;
    const key = chip.getAttribute('data-series-key');
    if (hiddenSet.has(key)) hiddenSet.delete(key);
    else hiddenSet.add(key);
    ctrl.setHidden(Array.from(hiddenSet));
  };
}

// ---------------- Shared 3x2 Financial Ticker Matrix ----------------
function renderPulseLightsHtml(lightsObj, caseTag, opts = {}) {
  const subtitle = opts.subtitle || '盲盒真假未知 · 宏观滞后1M';
  const focusSet = new Set(opts.focusLights || []);
  const showHintBtn = Boolean(opts.showHintBtn);
  const hintActive = Boolean(opts.hintActive);

  const items = Object.keys(PULSE_TITLES)
    .map((k) => {
      const p = lightsObj?.[k];
      if (!p) return '';
      const lvlCls = `lvl-${p.level || 'ok'}`;
      const arrow = DIR_ARROW[p.dir] || '';
      const numVal = extractCompactNumber(p.value_text);
      const isFocus = focusSet.has(k);
      return `
        <div class="metric-cell ${isFocus ? 'is-focus' : ''}">
          <div class="metric-top">
            <span class="metric-name">${PULSE_TITLES[k]}</span>
            ${isFocus ? '<span class="focus-tag">重点</span>' : ''}
            <span class="status-dot ${lvlCls}"></span>
          </div>
          <div class="metric-val num">${esc(numVal)}</div>
          <div class="metric-status ${lvlCls}">${esc(p.label)}</div>
          <div class="metric-direction num">${arrow} ${esc(p.change || '')} ${esc(p.delta_text || '')}</div>
        </div>
      `;
    })
    .join('');

  return `
    <section class="card card-flush">
      <div class="case-bar">
        <div class="case-left">
          <span class="case-id num">${esc(caseTag)}</span>
          <span class="case-dot">/</span>
          <span>${esc(subtitle)}</span>
        </div>
        <div class="case-actions">
          ${
            showHintBtn
              ? `<button id="btn-toggle-hint" class="help-link ${hintActive ? 'hint-active' : ''}" type="button">${hintActive ? '收起思路' : '思路提示'}</button>`
              : ''
          }
          <button id="btn-metric-help" class="help-link" type="button">指标说明</button>
        </div>
      </div>
      <div class="metric-guide">颜色看水平　箭头看近 6 个月变化 · pp 百分点 / bp 基点</div><div class="metric-matrix">${items}</div>
    </section>
  `;
}

// ---------------- Render Play View (Zero Spoiler, High Screen Efficiency) ----------------
function getWeightSum() {
  return Object.values(state.weightsPct).reduce((a, b) => a + Number(b || 0), 0);
}

function renderChecks() {
  if (!state.checks) return '';
  const segment = (key, caption) => {
    const q = state.checks[key];
    const buttons = q.options.map(o => {
      const title = o.text || getStrategyMeta(o.id).short_name;
      return '<button type="button" class="check-answer" data-check="' + key +
        '" data-answer="' + esc(o.id) + '" aria-pressed="' + (state.answers[key] === o.id) +
        '">' + esc(title) + '</button>';
    }).join('');
    return '<section class="card"><div class="section-label"><span>' + caption +
      '</span><span class="sub-text">35 分</span></div><p class="check-question">' +
      esc(q.title) + '</p><div class="check-grid ' + key + '">' + buttons + '</div></section>';
  };
  return segment('signal','1　读盘') + segment('risk','2　假设冲击 · 独立于后面的预测');
}

const EXAMPLES = [
  ['高位也能在改善','信用利差从 5.46% 降到 2.90%，仍在高位，半年却收窄了 256 个基点。先读水平，再读方向。1 个百分点等于 100 个基点。'],
  ['两条腿能否互相抵消？','60% 股票跌 10%，40% 债券涨 5%，组合跌 4%。如果债券也跌 5%，组合就跌 8%。正相关会削弱分散效果，无法据此判断下次涨跌。'],
  ['一年利差能抵多少汇损？','借入 100，年息 0.5%，换汇后赚 4.5%。若高息货币贬值 5%，换回只剩 99.275，还款 100.5，净亏 1.225。这里忽略费用。'],
  ['趋势策略怕什么？','价格从 100 涨到 110 才触发买入，随后回到 100 并退出。标的回到原点，策略却亏 9.1%。反复反转还会累积交易成本。'],
  ['试验次数也有价值','假设每个无效模型独立地有 5% 概率碰巧通过检验。试 20 次，至少一次通过的概率约 64%。先查试过多少次，再看未参与调参的数据。'],
];



function renderDecisionSectionHtml() {
  const spec = state.spec;
  const level = spec.level;

  if (level === 1) {
    const cards = spec.candidate_ids
      .map((sid) => {
        const s = getStrategyMeta(sid);
        const sel = state.pick === sid ? 'selected-pick' : '';
        return `
          <div class="strat-card ${sel}" data-l1-pick="${esc(sid)}">
            <div class="strat-head">
              <div class="strat-name">${esc(s.short_name)}</div>
              <button class="strat-info-btn" type="button" data-info-sid="${esc(sid)}" aria-label="查看机制">ⓘ</button>
            </div>
            <div class="strat-one">${esc(s.one_liner)}</div>
          </div>
        `;
      })
      .join('');
    return `
      <section class="card">
        <div class="section-label">
          <span>3　预测未来 12 个月 · 选主攻（30 分）</span>
          <span class="sub-text">ⓘ 查原理</span>
        </div>
        <div class="strat-grid">${cards}</div>
      </section>
    `;
  }

  if (level === 2) {
    const cards = spec.candidate_ids
      .map((sid) => {
        const s = getStrategyMeta(sid);
        const cls = state.pick === sid ? 'selected-pick' : state.veto === sid ? 'selected-veto' : '';
        return `
          <div class="strat-card ${cls}">
            <div class="strat-head">
              <div class="strat-name">${esc(s.short_name)}</div>
              <button class="strat-info-btn" type="button" data-info-sid="${esc(sid)}" aria-label="查看机制">ⓘ</button>
            </div>
            <div class="strat-one">${esc(s.one_liner)}</div>
            <div class="l2-actions">
              <button class="l2-btn ${state.pick === sid ? 'active-pick' : ''}" type="button" data-l2-pick="${esc(sid)}">主攻</button>
              <button class="l2-btn ${state.veto === sid ? 'active-veto' : ''}" type="button" data-l2-veto="${esc(sid)}">避雷</button>
            </div>
          </div>
        `;
      })
      .join('');
    return `
      <section class="card">
        <div class="section-label">
          <span>3　未来 12 个月 · 主攻与避雷（30 分）</span>
          <span class="sub-text">各选一项</span>
        </div>
        <div class="strat-grid">${cards}</div>
      </section>
    `;
  }

  // L3 / L4 / L5
  const regimeChips = REGIME_IDS.map((rid) => {
    const rm = getRegimeMeta(rid);
    const active = state.regimeGuess === rid ? 'active' : '';
    return `<button class="choice-chip ${active}" type="button" data-regime-guess="${esc(rid)}">${esc(rm.short_name)}</button>`;
  }).join('');

  const confBtns = [0.5, 0.7, 0.9]
    .map((p) => {
      const active = Math.abs(state.confidence - p) < 0.01 ? 'active' : '';
      return `<button class="choice-chip ${active}" type="button" data-conf="${p}">置信 ${Math.round(p * 100)}%</button>`;
    })
    .join('');

  const weightRows = spec.candidate_ids
    .map((sid) => {
      const s = getStrategyMeta(sid);
      const val = Number(state.weightsPct[sid] ?? 0);
      const isTrap = sid === 'overfit_micro_alpha';
      return `
        <div class="weight-row ${isTrap ? 'trap-highlight' : ''}">
          <div class="weight-top">
            <div class="weight-title-group">
              <button class="strat-info-btn" type="button" data-info-sid="${esc(sid)}" aria-label="查看机制">ⓘ</button>
              <div>
                <div class="strat-name">${esc(s.short_name)}</div>
                <div class="sub-text">杠杆 ${Number(s.implied_leverage ?? 1).toFixed(1)}x${isTrap ? ' · 样本内高夏普' : ''}</div>
              </div>
            </div>
            <div class="weight-val num" data-w-display="${esc(sid)}">${val}%</div>
          </div>
          <input class="weight-slider" type="range" min="0" max="100" step="5" value="${val}" data-w-slider="${esc(sid)}" />
          <div class="weight-quick">
            <div class="quick-pills">
              ${[0, 25, 50, 100]
                .map((q) => `<button class="q-btn num" type="button" data-w-quick="${esc(sid)}" data-w-val="${q}">${q}%</button>`)
                .join('')}
            </div>
            ${level >= 4 ? `<button class="q-btn" type="button" data-info-sid="${esc(sid)}">看回测</button>` : ''}
          </div>
        </div>
      `;
    })
    .join('');

  const sum = getWeightSum();
  const sumOk = sum === 100;
  const stageLabel =
    level >= 4
      ? state.stepStage === 0
        ? 'T0 初始建仓配权'
        : state.stepStage === 1
        ? 'T+6M 中途调仓（换手费 0.25%）'
        : 'T+12M 最终调仓（换手费 0.25%）'
      : '2. 给候选策略分配权重（总和 100%）';

  return `
    ${
      state.stepStage === 0
        ? `<section class="card">
            <div class="section-label"><span>1. 预测未来 12 个月主导体制与置信度</span></div>
            <div class="chip-grid">${regimeChips}</div>
            <div class="conf-row">${confBtns}</div>
          </section>`
        : ''
    }
    <section class="card">
      <div class="section-label">
        <span>${stageLabel}</span>
        <button class="q-btn" type="button" id="btn-normalize-w">一键凑100%</button>
      </div>
      <div class="weight-list">${weightRows}</div>
      <div class="weight-sum-bar">
        <span>当前权重总和</span>
        <span id="weight-sum-text" class="num ${sumOk ? 'sum-ok' : 'sum-bad'}">${sum}% ${sumOk ? '✓' : '(需等于100%)'}</span>
      </div>
    </section>
  `;
}

function renderPlayView() {
  const ep = state.episode;
  const spec = state.spec;
  const level = spec.level;
  const extraMonths = level >= 4 ? state.stepStage * 6 : 0;

  const activeLights =
    level >= 4 && state.liveSurvival.snapshotLights
      ? state.liveSurvival.snapshotLights
      : ep.prompt.pulse_6_lights;
  const lightsSub =
    level >= 4 && state.stepStage > 0
      ? `T+${extraMonths}M 实时体检 · 图表已续画至 T+${extraMonths}M`
      : '盲盒真假未知 · 宏观滞后1M';

  const hintData = state.hintVisible ? buildPlayHint(ep, spec, state.bundle.strategies) : null;

  const showWelcome =
    (state.profile?.total_rounds || 0) === 0 &&
    (state.profile?.camp?.completed_lessons?.length || 0) === 0 &&
    !state.profile?.camp?.dismissed_welcome;

  const welcomeHtml = showWelcome
    ? `
      <section class="welcome-banner">
        <div class="welcome-copy">初次上手靠猜？先花 15 分钟练习 5 节<strong>训练营</strong>，建立「盘面 → 体制 → 策略」推导链。</div>
        <div class="welcome-actions">
          <button id="btn-go-camp" class="btn-xs" type="button">去训练营</button>
          <button id="btn-dismiss-welcome" class="btn-xs-ghost" type="button" aria-label="关闭">×</button>
        </div>
      </section>
    `
    : '';

  const deltas = state.liveSurvival.assetDeltas;
  const deltaStripHtml =
    level >= 4 && state.stepStage > 0 && deltas
      ? `
        <div class="delta-strip">
          <div class="delta-item"><span>股票 T+${extraMonths}M</span><strong class="num ${deltas.equity >= 0 ? 'pos' : 'neg'}">${deltas.equity >= 0 ? '+' : ''}${deltas.equity.toFixed(1)}%</strong></div>
          <div class="delta-item"><span>10Y债</span><strong class="num ${deltas.bond_10y >= 0 ? 'pos' : 'neg'}">${deltas.bond_10y >= 0 ? '+' : ''}${deltas.bond_10y.toFixed(1)}%</strong></div>
          <div class="delta-item"><span>商品</span><strong class="num ${deltas.commodity >= 0 ? 'pos' : 'neg'}">${deltas.commodity >= 0 ? '+' : ''}${deltas.commodity.toFixed(1)}%</strong></div>
          <div class="delta-item"><span>Carry</span><strong class="num ${deltas.fx_carry >= 0 ? 'pos' : 'neg'}">${deltas.fx_carry >= 0 ? '+' : ''}${deltas.fx_carry.toFixed(1)}%</strong></div>
        </div>
      `
      : '';

  const stepHeader =
    level >= 4
      ? `
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">L${level} 步进生存监控</h2>
            <span class="sub-text num">当前净值 <strong>${state.liveSurvival.nav.toFixed(1)}</strong></span>
          </div>
          <div class="step-bar">
            <div class="step-pill ${state.stepStage === 0 ? 'active' : 'done'}">T0 建仓</div>
            <div class="step-pill ${state.stepStage === 1 ? 'active' : state.stepStage > 1 ? 'done' : ''}">T+6M 调仓</div>
            <div class="step-pill ${state.stepStage === 2 ? 'active' : ''}">T+12M 调仓</div>
          </div>
          <div id="live-survival-bars"></div>
          ${deltaStripHtml}
        </section>
      `
      : '';

  const hintHtml = hintData
    ? `
      <section class="hint-card">
        <div class="hint-head">
          <span>思路提示 · 仅看开局信息</span>
          <button id="btn-jump-hint-tab" class="q-btn" type="button" data-jump-tab="${esc(hintData.recommended_tab)}">切到「${esc(hintData.recommended_tab_label)}」</button>
        </div>
        <div>${esc(hintData.signal_summary)}</div>
        <ul class="hint-steps">
          ${hintData.reasoning_steps.map((s) => `<li>${esc(s)}</li>`).join('')}
        </ul>
      </section>
    `
    : '';

  const tabsHtml = CHART_TABS.map(
    (t) => `<button class="chart-tab-btn ${state.chartTab === t.id ? 'active' : ''}" type="button" data-chart-tab="${t.id}">${t.label}</button>`
  ).join('');

  const cluesHtml = (ep.prompt.key_clues || []).map((c) => `<li>${esc(c)}</li>`).join('');

  $main.classList.remove('no-thumb');
  $main.innerHTML = `
    ${welcomeHtml}
    ${stepHeader}
    ${renderPulseLightsHtml(activeLights, `#${ep.id.replace(/^ep_/i, '')}`, {
      subtitle: lightsSub,
      focusLights: hintData ? hintData.focus_lights : [],
      showHintBtn: state.stepStage === 0,
      hintActive: state.hintVisible,
    })}
    ${hintHtml}

    <section class="card card-flush">
      <div class="chart-tab-bar">${tabsHtml}</div>
      <div class="chart-body">
        <div id="prompt-chart-readout" class="chart-readout"></div>
        <div class="canvas-wrap"><canvas id="prompt-chart-canvas"></canvas></div>
      </div>
      <details class="clues-strip">
        <summary>
          <span>T0 盘面线索（${(ep.prompt.key_clues || []).length} 条摘要）</span>
          <span class="sub-text">展开查看</span>
        </summary>
        <ul class="clues-list">${cluesHtml}</ul>
      </details>
    </section>

    ${state.checks ? '<details class="rules-box"><summary><span>计分和晋级规则</span><span class="sub-text">展开查看</span></summary><div class="sub-text">每道过程题 35 分，未来排名折算 30 分。使用思路提示仍可得分，晋级只统计独立作答。' + esc(learningProgress(state.profile,level).text) + '</div></details>' : ''}
    ${renderChecks()}
    ${renderDecisionSectionHtml()}
  `;

  if (level >= 4) {
    renderSurvivalDualBar(
      document.getElementById('live-survival-bars'),
      state.liveSurvival.margin,
      state.liveSurvival.lp
    );
  }
  mountInteractiveChart('prompt-chart-canvas', 'prompt-chart-readout', ep, state.chartTab, state.hiddenSeries, extraMonths);
  renderThumbBar();
  bindPlayEvents();
}

function canSubmitCurrentStep() {
  const level = state.spec.level;
  if (state.checks && (!state.answers.signal || !state.answers.risk)) return false;
  if (level === 1) return Boolean(state.pick);
  if (level === 2) return Boolean(state.pick && state.veto && state.pick !== state.veto);
  if (level === 3) return Boolean(state.regimeGuess && getWeightSum() === 100);
  if (state.stepStage === 0) return Boolean(state.regimeGuess && getWeightSum() === 100);
  return getWeightSum() === 100;
}

function renderThumbBar() {
  if (state.activeTab === 'camp') {
    renderCampThumbBar();
    return;
  }
  if (state.activeTab !== 'play') {
    $thumbBar.classList.add('hidden');
    return;
  }
  $thumbBar.classList.remove('hidden');

  if (state.phase === 'reveal') {
    $thumbBar.innerHTML = `
      <button id="btn-copy-md" class="btn btn-secondary" type="button">复制复盘</button>
      <button id="btn-next-round" class="btn btn-primary" type="button">下一题</button>
    `;
    document.getElementById('btn-copy-md').onclick = handleCopyMarkdown;
    document.getElementById('btn-next-round').onclick = () => startNewRound(state.episode?.id);
    return;
  }

  const level = state.spec.level;
  const ready = canSubmitCurrentStep();
  let ctaLabel = '确认出牌并开奖';
  if (!ready) {
    if (state.checks && !state.answers.signal) ctaLabel = '先判断两项变化';
    else if (state.checks && !state.answers.risk) ctaLabel = '请选择风险对应策略';
    else if (level === 1) ctaLabel = '请选择 1 个策略';
    else if (level === 2) ctaLabel = '请选 1 主攻 + 1 避雷';
    else if (!state.regimeGuess && state.stepStage === 0) ctaLabel = '请先诊断体制并配权 100%';
    else ctaLabel = '请将权重调整至 100%';
  } else if (level >= 4 && state.stepStage === 0) {
    ctaLabel = '建仓并推进至 T+6M';
  } else if (level >= 4 && state.stepStage === 1) {
    ctaLabel = '调仓并推进至 T+12M';
  } else if (level >= 4 && state.stepStage === 2) {
    ctaLabel = '确认最终调仓并开奖';
  }

  $thumbBar.innerHTML = `
    <button id="btn-skip-round" class="btn btn-secondary" type="button">换题</button>
    <button id="btn-submit-play" class="btn btn-primary" type="button" ${ready ? '' : 'disabled'}>${ctaLabel}</button>
  `;
  document.getElementById('btn-skip-round').onclick = () => startNewRound(state.episode?.id);
  document.getElementById('btn-submit-play').onclick = handleSubmitOrAdvance;
}

function updateSubmitButtonState() {
  renderThumbBar();
  const sumEl = document.getElementById('weight-sum-text');
  if (sumEl) {
    const s = getWeightSum();
    sumEl.textContent = `${s}% ${s === 100 ? '✓' : '(需等于100%)'}`;
    sumEl.className = `num ${s === 100 ? 'sum-ok' : 'sum-bad'}`;
  }
}

function bindPlayEvents() {
  document.getElementById('btn-metric-help')?.addEventListener('click', openMetricHelpSheet);

  document.getElementById('btn-go-camp')?.addEventListener('click', () => {
    state.activeTab = 'camp';
    render();
    window.scrollTo({ top: 0 });
  });

  document.getElementById('btn-dismiss-welcome')?.addEventListener('click', async () => {
    if (!state.profile.camp) state.profile.camp = { completed_lessons: [], lesson_scores: {}, dismissed_welcome: true };
    else state.profile.camp.dismissed_welcome = true;
    await saveProfile(state.profile);
    renderPlayView();
  });

  document.getElementById('btn-toggle-hint')?.addEventListener('click', () => {
    state.hintVisible = !state.hintVisible;
    if (state.hintVisible) state.usedHint = true;
    renderPlayView();
  });

  document.getElementById('btn-jump-hint-tab')?.addEventListener('click', (e) => {
    const targetTab = e.currentTarget.getAttribute('data-jump-tab');
    if (targetTab) {
      state.chartTab = targetTab;
      state.hiddenSeries = new Set();
      renderPlayView();
    }
  });

  $main.querySelectorAll('[data-chart-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartTab = btn.getAttribute('data-chart-tab');
      state.hiddenSeries = new Set();
      $main.querySelectorAll('[data-chart-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const extraMonths = state.spec.level >= 4 ? state.stepStage * 6 : 0;
      mountInteractiveChart('prompt-chart-canvas', 'prompt-chart-readout', state.episode, state.chartTab, state.hiddenSeries, extraMonths);
    });
  });

  $main.querySelectorAll('[data-info-sid]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openStrategySheet(btn.getAttribute('data-info-sid'));
    });
  });

  $main.querySelectorAll('[data-check]').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.check;
      state.answers[key] = btn.dataset.answer;
      btn.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      updateSubmitButtonState();
    };
  });
  // L1 single pick
  $main.querySelectorAll('[data-l1-pick]').forEach((card) => {
    card.addEventListener('click', () => {
      state.pick = card.getAttribute('data-l1-pick');
      $main.querySelectorAll('[data-l1-pick]').forEach((c) => c.classList.remove('selected-pick'));
      card.classList.add('selected-pick');
      updateSubmitButtonState();
    });
  });

  // L2 pick + veto
  $main.querySelectorAll('[data-l2-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-l2-pick');
      state.pick = sid;
      if (state.veto === sid) state.veto = null;
      renderPlayView();
    });
  });
  $main.querySelectorAll('[data-l2-veto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-l2-veto');
      state.veto = sid;
      if (state.pick === sid) state.pick = null;
      renderPlayView();
    });
  });

  // L3-L5 regime & confidence
  $main.querySelectorAll('[data-regime-guess]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.regimeGuess = btn.getAttribute('data-regime-guess');
      $main.querySelectorAll('[data-regime-guess]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      updateSubmitButtonState();
    });
  });

  $main.querySelectorAll('[data-conf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confidence = Number(btn.getAttribute('data-conf'));
      $main.querySelectorAll('[data-conf]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // Sliders & quick buttons
  $main.querySelectorAll('[data-w-slider]').forEach((slider) => {
    slider.addEventListener('input', () => {
      const sid = slider.getAttribute('data-w-slider');
      const v = Number(slider.value);
      state.weightsPct[sid] = v;
      const disp = $main.querySelector(`[data-w-display="${sid}"]`);
      if (disp) disp.textContent = `${v}%`;
      updateSubmitButtonState();
    });
  });

  $main.querySelectorAll('[data-w-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-w-quick');
      const v = Number(btn.getAttribute('data-w-val'));
      state.weightsPct[sid] = v;
      const slider = $main.querySelector(`[data-w-slider="${sid}"]`);
      if (slider) slider.value = String(v);
      const disp = $main.querySelector(`[data-w-display="${sid}"]`);
      if (disp) disp.textContent = `${v}%`;
      updateSubmitButtonState();
    });
  });

  document.getElementById('btn-normalize-w')?.addEventListener('click', () => {
    const ids = state.spec.candidate_ids;
    const sum = getWeightSum();
    if (sum <= 0) {
      state.weightsPct = initWeightsForCandidates(ids);
    } else {
      let rem = 100;
      ids.forEach((id, idx) => {
        if (idx === ids.length - 1) {
          state.weightsPct[id] = Math.max(0, rem);
        } else {
          const scaled = Math.round(((state.weightsPct[id] || 0) / sum) * 20) * 5;
          const clamped = Math.min(rem, Math.max(0, scaled));
          state.weightsPct[id] = clamped;
          rem -= clamped;
        }
      });
    }
    renderPlayView();
  });
}

function getNormalizedCurrentWeights() {
  const raw = {};
  for (const [k, v] of Object.entries(state.weightsPct)) {
    if (v > 0) raw[k] = v / 100;
  }
  return normalizeWeights(raw, state.spec.candidate_ids);
}

async function handleSubmitOrAdvance() {
  if (state.phase !== "play" || !canSubmitCurrentStep()) return;
  const level = state.spec.level;

  if (level >= 4 && state.stepStage < 2) {
    const stepMonth = state.stepStage * 6;
    state.stepWeights[stepMonth] = getNormalizedCurrentWeights();

    // Preview survival up to next checkpoint
    const nextMonth = (state.stepStage + 1) * 6;
    const sim = simulateSurvivalPath(state.episode, state.stepWeights, state.bundle.strategies);
    const hitEarlyFailure = !sim.survived && sim.failure_month <= nextMonth;

    if (hitEarlyFailure) {
      showToast(
        sim.failure_reason === 'margin_call'
          ? `T+${sim.failure_month}M 触发强平去杠杆，提前结束`
          : `T+${sim.failure_month}M 触发 LP 赎回清盘，提前结束`
      );
      await finalizeRound({
        regime_guess: state.regimeGuess,
        confidence: state.confidence,
        step_weights: state.stepWeights,
      });
      return;
    }

    const snap = state.episode.future_engine.step_snapshots?.[String(nextMonth)] || {};
    state.stepStage += 1;
    state.hintVisible = false;
    state.liveSurvival = {
      nav: sim.nav_curve[nextMonth] ?? 100,
      margin: sim.margin_curve[nextMonth] ?? 100,
      lp: sim.lp_curve[nextMonth] ?? 100,
      snapshotLights: snap.pulse_6_lights || null,
      assetDeltas: snap.assets_rebased_delta || null,
    };
    showToast(`已推进至 T+${nextMonth}M，图表已续画新行情`);
    renderPlayView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  // Final submission
  let submission = {};
  if (level === 1) {
    submission = { pick: state.pick };
  } else if (level === 2) {
    submission = { pick: state.pick, veto: state.veto };
  } else if (level === 3) {
    submission = {
      regime_guess: state.regimeGuess,
      confidence: state.confidence,
      weights: getNormalizedCurrentWeights(),
    };
  } else {
    state.stepWeights[12] = getNormalizedCurrentWeights();
    submission = {
      regime_guess: state.regimeGuess,
      confidence: state.confidence,
      step_weights: state.stepWeights,
    };
  }

  if (state.checks) Object.assign(submission,state.answers,{used_hint:state.usedHint});
  await finalizeRound(submission);
}

async function finalizeRound(submission) {
  const prevUnlocked = state.profile.unlocked_level;
  const evalResult = evaluateSubmission(
    state.episode,
    state.spec.level,
    submission,
    state.bundle.strategies
  );
  state.evalResult = evalResult;
  state.lastSubmission = submission;
  state.phase = 'reveal';

  state.profile = updateProfileAfterRound(state.profile, {
    episode: state.episode,
    level: state.spec.level,
    submission,
    evalResult,
  });
  await saveProfile(state.profile);
  updateTopBar();

  if (state.profile.unlocked_level > prevUnlocked) {
    showToast(`晋级成功：已解锁 L${state.profile.unlocked_level}`);
  }

  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------- Render Reveal View (Only here is episode.reveal read!) ----------------
function renderRevealView() {
  const ep = state.episode;
  const reveal = ep.reveal;
  const ev = state.evalResult;
  const pr = ev.process_review;
  const isReal = reveal.source === 'real';
  const domRegime = getRegimeMeta(reveal.dominant_regime);

  const alerts = [];
  if (!ev.survived) {
    const msg =
      ev.survival?.events?.[0]?.message ||
      (ev.failure_reason === 'margin_call'
        ? '触发强平去杠杆（Margin Call），总分上限封顶 35 分。'
        : '触发 LP 集中赎回清盘（Redemption Freeze），总分上限封顶 35 分。');
    alerts.push(`<div class="alert-box">${esc(msg)}</div>`);
  }
  if (ev.overfit_trap_triggered) {
    alerts.push(
      `<div class="alert-box"><strong>过拟合踩坑警示</strong>：你给高换手过拟合陷阱卡分配了超过 15% 权重（已扣除 15 分纪律分）。高夏普样本内回测遇到实盘滑点与体制微调即刻崩塌。</div>`
    );
  }

  const rowsHtml = (ev.ranked_candidates || [])
    .map((c, idx) => {
      const s = getStrategyMeta(c.id);
      const retCls = c.cum_ret >= 0 ? 'pos' : 'neg';
      return `
        <tr>
          <td>#${idx + 1} ${esc(s.short_name)}</td>
          <td class="num ${retCls}">${fmtPct(c.cum_ret, 1)}</td>
          <td class="num">${c.sharpe.toFixed(2)}</td>
          <td class="num neg">-${(c.max_dd * 100).toFixed(1)}%</td>
        </tr>
      `;
    })
    .join('');

  const attributionHtml = (pr?.points || []).map((pt) => `<li>${esc(pt)}</li>`).join('');
  const decodeHtml = (reveal.mechanism_decode || []).map((d) => `<li>${esc(d)}</li>`).join('');

  $main.classList.remove('no-thumb');
  $main.innerHTML = `
    <section class="reveal-banner ${isReal ? 'is-real' : 'is-synth'}">
      <div class="sub-text">${isReal ? '真实历史病例' : '参数化合成场景'} · ${esc(domRegime.name)}</div>
      <h2 style="margin:4px 0 2px;font-size:16px">${esc(reveal.event_title)}</h2>
      ${isReal && reveal.true_period ? `<div class="sub-text num">${esc(reveal.true_period)}</div>` : ''}
      <div>
        ${pr ? `<span class="process-pill tone-${esc(pr.tone)}">${esc(pr.label)}</span>` : ''}
        ${state.usedHint ? '<span class="meta-pill">辅助局 · 已用思路提示</span>' : ''}
      </div>
      <div class="score-row">
        <div>
          <div class="sub-text">本局总分</div>
          <div class="score-big num">${ev.score} <span style="font-size:13px;color:var(--muted)">/ 100</span></div>
          ${ev.brier !== null ? `<div class="sub-text num">Brier 校准: ${ev.brier.toFixed(3)} · 体制${ev.regime_correct ? '命中' : '偏差'}</div>` : ''}
        </div>
        <div class="grade-badge">${ev.grade}</div>
      </div>
    </section>

    ${state.spec.level <= 2 ? `<section class="card">
        <div class="section-label"><span>事前作答 ${ev.breakdown.process_score} / 70</span><span>后续表现 ${ev.breakdown.outcome_score} / 30</span></div>
        <div class="sub-text">开局环境（模型分类）· ${esc(getRegimeMeta(reveal.t0_observable_regime).name)} · ${state.usedHint ? '提示局不计晋级' : '独立作答'}</div>
        <div class="sub-text">${esc(learningProgress(state.profile,state.spec.level).text)}</div>
      </section>` : ''}
    ${alerts.join('')}

    ${
      attributionHtml
        ? `<section class="card">
            <h2 class="card-title">逐项复盘</h2>
            <ul class="decode-list">${attributionHtml}</ul>
          </section>`
        : ''
    }

    ${
      ev.survival
        ? `<section class="card">
            <div class="card-head">
              <h2 class="card-title">18M 生存防线终态</h2>
              <span class="sub-text num">换手成本 -${(ev.survival.total_tx_cost * 100).toFixed(2)}%</span>
            </div>
            <div id="reveal-survival-bars"></div>
          </section>`
        : ''
    }

    <section class="card">
      <div class="card-head">
        <h2 class="card-title">未来 ${state.spec.horizon_months}M 净值赛跑图</h2>
        <span class="sub-text">起点 = 100</span>
      </div>
      <div id="race-chart-readout" class="chart-readout"></div>
      <div class="canvas-wrap"><canvas id="race-chart-canvas"></canvas></div>
    </section>

    <section class="card">
      <h2 class="card-title" style="margin-bottom:8px">候选策略模拟排名</h2>
      <table class="rank-table">
        <thead>
          <tr><th>策略</th><th>累计收益</th><th>夏普</th><th>最大回撤</th></tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </section>

    <section class="card">
      <h2 class="card-title">市场语言对照解码</h2>
      <ul class="decode-list">${decodeHtml}</ul>
    </section>
  `;

  if (ev.survival) {
    renderSurvivalDualBar(
      document.getElementById('reveal-survival-bars'),
      ev.survival.final_margin_health,
      ev.survival.final_lp_patience
    );
  }

  // Mount future race chart
  const horizon = state.spec.horizon_months;
  const raceLabels = ['T0', ...(ep.future_engine.timeline_labels || []).slice(0, horizon)];
  const bestCand = ev.ranked_candidates[0];
  const worstCand = ev.ranked_candidates[ev.ranked_candidates.length - 1];
  const raceSeries = [
    { key: 'user', name: '你的决策', color: '#0284c7', width: 2.6, data: ev.user_nav_curve },
    { key: 'bench', name: '60/40基准', color: '#64748b', dash: [4, 4], data: ev.benchmark_nav_curve },
  ];
  if (bestCand) {
    raceSeries.push({
      key: bestCand.id,
      name: `最佳:${getStrategyMeta(bestCand.id).short_name}`,
      color: '#16a34a',
      data: bestCand.nav_curve,
    });
  }
  if (worstCand && worstCand.id !== bestCand?.id) {
    raceSeries.push({
      key: worstCand.id,
      name: `最差:${getStrategyMeta(worstCand.id).short_name}`,
      color: '#dc2626',
      data: worstCand.nav_curve,
    });
  }

  const raceCanvas = document.getElementById('race-chart-canvas');
  const raceReadout = document.getElementById('race-chart-readout');
  renderMultiLineChart(raceCanvas, raceSeries, raceLabels, {
    height: 204,
    baseLine: 100,
    onScrub(info) {
      const chips = info.values
        .map(
          (v) => `<span class="readout-chip">
            <span class="dot-sm" style="background:${v.color}"></span>
            <span>${esc(v.name)}</span>
            <strong class="num">${Number.isFinite(v.value) ? v.value.toFixed(1) : '—'}</strong>
          </span>`
        )
        .join('');
      raceReadout.innerHTML = `<span class="readout-time num">${esc(info.label)}</span>${chips}`;
    },
  });

  renderThumbBar();
}

async function handleCopyMarkdown() {
  const md = exportRoundMarkdown(
    state.episode,
    state.spec.level,
    state.lastSubmission,
    state.evalResult,
    state.bundle
  );
  try {
    await navigator.clipboard.writeText(md);
    showToast('已复制 Markdown 复盘包');
  } catch {
    openSheet('Markdown 复盘摘要（长按全选复制）', `<pre style="white-space:pre-wrap;font-size:12px;margin:0">${esc(md)}</pre>`);
  }
}

// ---------------- 5-Lesson Interactive Bootcamp View ----------------
function getActiveCampLesson() {
  return CAMP_LESSONS.find((l) => l.id === state.camp.lessonId) || null;
}

function startCampLesson(lessonId) {
  const lesson = CAMP_LESSONS.find((l) => l.id === lessonId);
  if (!lesson) return;
  state.camp.lessonId = lessonId;
  state.camp.qIdx = 0;
  state.camp.scores = [];
  loadCampQuestion(lesson, 0);
}

function loadCampQuestion(lesson, qIdx) {
  const qSpec = lesson.questions[qIdx];
  const ep = resolveCampEpisode(state.bundle, qSpec);
  state.camp.qIdx = qIdx;
  state.camp.phase = 'question';
  state.camp.episode = ep;
  state.camp.chartTab = qSpec.recommended_tab || 'assets';
  state.camp.hiddenSeries = new Set();
  state.camp.step1Idx = null;
  state.camp.regimeGuess = null;
  state.camp.pick = null;
  state.camp.veto = null;
  state.camp.lastResult = null;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function canSubmitCampQuestion() {
  const lesson = getActiveCampLesson();
  if (!lesson || state.camp.phase !== 'question') return false;
  if (state.camp.step1Idx === null) return false;
  if (lesson.mode === 'signal_regime') return Boolean(state.camp.regimeGuess);
  return Boolean(state.camp.pick && state.camp.veto && state.camp.pick !== state.camp.veto);
}

function renderCampThumbBar() {
  const lesson = getActiveCampLesson();
  if (!lesson || state.camp.phase === 'summary') {
    $thumbBar.classList.add('hidden');
    return;
  }
  $thumbBar.classList.remove('hidden');

  if (state.camp.phase === 'question') {
    const ready = canSubmitCampQuestion();
    let label = '核对本步判断';
    if (!ready) {
      if (state.camp.step1Idx === null) label = '请先完成第一步读盘定位';
      else if (lesson.mode === 'signal_regime') label = '请完成第二步体制诊断';
      else label = '请选 1 主攻 + 1 避雷';
    }
    $thumbBar.innerHTML = `
      <button id="btn-camp-exit" class="btn btn-secondary" type="button">目录</button>
      <button id="btn-camp-submit" class="btn btn-primary" type="button" ${ready ? '' : 'disabled'}>${label}</button>
    `;
    document.getElementById('btn-camp-exit').onclick = () => {
      state.camp.lessonId = null;
      render();
      window.scrollTo({ top: 0 });
    };
    document.getElementById('btn-camp-submit').onclick = handleCampSubmit;
    return;
  }

  // Feedback phase
  const isLast = state.camp.qIdx >= lesson.questions.length - 1;
  $thumbBar.innerHTML = `
    <button id="btn-camp-retry" class="btn btn-secondary" type="button">重做本题</button>
    <button id="btn-camp-next" class="btn btn-primary" type="button">${isLast ? '完成本课总结' : '下一道训练题'}</button>
  `;
  document.getElementById('btn-camp-retry').onclick = () => loadCampQuestion(lesson, state.camp.qIdx);
  document.getElementById('btn-camp-next').onclick = handleCampAdvance;
}

function handleCampSubmit() {
  const lesson = getActiveCampLesson();
  if (!lesson) return;
  const qSpec = lesson.questions[state.camp.qIdx];
  const res = evaluateCampQuestion(lesson, qSpec, {
    step1_idx: state.camp.step1Idx,
    regime_guess: state.camp.regimeGuess,
    pick: state.camp.pick,
    veto: state.camp.veto,
  });
  state.camp.lastResult = res;
  state.camp.scores[state.camp.qIdx] = res.score;
  state.camp.phase = 'feedback';
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function handleCampAdvance() {
  const lesson = getActiveCampLesson();
  if (!lesson) return;
  if (state.camp.qIdx < lesson.questions.length - 1) {
    loadCampQuestion(lesson, state.camp.qIdx + 1);
    return;
  }
  const avg =
    state.camp.scores.length > 0
      ? state.camp.scores.reduce((a, b) => a + b, 0) / state.camp.scores.length
      : 100;
  state.profile = markCampLessonCompleted(state.profile, lesson.id, avg);
  await saveProfile(state.profile);
  state.camp.phase = 'summary';
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderCampView() {
  const lesson = getActiveCampLesson();
  if (!lesson) {
    renderCampHub();
    return;
  }
  if (state.camp.phase === 'summary') {
    renderCampSummary(lesson);
    return;
  }
  if (state.camp.phase === 'feedback') {
    renderCampFeedback(lesson);
    return;
  }
  renderCampQuestion(lesson);
}

function renderCampHub() {
  $main.classList.add('no-thumb');
  $thumbBar.classList.add('hidden');

  const doneIds = state.profile?.camp?.completed_lessons || [];
  const scoreMap = state.profile?.camp?.lesson_scores || {};
  const doneCount = CAMP_LESSONS.filter((l) => doneIds.includes(l.id)).length;
  const pct = Math.round((doneCount / CAMP_LESSONS.length) * 100);
  const nextLesson = CAMP_LESSONS.find((l) => !doneIds.includes(l.id)) || CAMP_LESSONS[0];

  const cardsHtml = CAMP_LESSONS.map((l) => {
    const isDone = doneIds.includes(l.id);
    const bestScore = scoreMap[l.id];
    return `
      <div class="camp-card ${isDone ? 'is-done' : ''}" data-start-lesson="${esc(l.id)}">
        <div class="camp-card-top">
          <span class="camp-tag">${esc(l.tag)} · ${l.questions.length} 题 · 约 ${l.est_minutes} 分钟</span>
          <span class="camp-status ${isDone ? 'done' : ''}">${isDone ? `已练习${bestScore ? ` ${bestScore}分` : ''}` : '开始训练 →'}</span>
        </div>
        <div class="camp-title">${esc(l.title)}</div>
        <div class="sub-text">${esc(l.subtitle)}</div>
        <div class="camp-focus">对照机制：${esc(l.focus_concept)}</div>
      </div>
    `;
  }).join('');

  $main.innerHTML = `
    <section class="card camp-summary">
      <div class="card-head" style="margin-bottom:0">
        <h2 class="card-title">市场语言交互训练营</h2>
        <span class="sub-text num">已完成 ${doneCount} / ${CAMP_LESSONS.length} 课</span>
      </div>
      <div class="sub-text">每课先看一个算例，再用 13 道练习检验读盘与策略判断。随时可点「刷题」独立作答。</div>
      <div class="mastery-bar"><div class="mastery-fill" style="width:${pct}%"></div></div>
      <div style="display:flex;gap:8px;margin-top:2px">
        <button id="btn-camp-continue" class="btn btn-primary" type="button" style="min-height:40px">
          ${doneCount === CAMP_LESSONS.length ? '重温第 1 课' : `继续：${esc(nextLesson.tag)} ${esc(nextLesson.title)}`}
        </button>
        ${
          doneCount >= 2
            ? '<button id="btn-camp-to-play" class="btn btn-secondary" type="button" style="min-height:40px">去盲盒刷题</button>'
            : ''
        }
      </div>
    </section>

    <div class="camp-lesson-list">${cardsHtml}</div>
  `;

  document.getElementById('btn-camp-continue').onclick = () => startCampLesson(nextLesson.id);
  document.getElementById('btn-camp-to-play')?.addEventListener('click', () => {
    state.activeTab = 'play';
    render();
    window.scrollTo({ top: 0 });
  });
  $main.querySelectorAll('[data-start-lesson]').forEach((el) => {
    el.addEventListener('click', () => startCampLesson(el.getAttribute('data-start-lesson')));
  });
}

function renderCampQuestion(lesson) {
  const qSpec = lesson.questions[state.camp.qIdx];
  const ep = state.camp.episode;

  const tabsHtml = CHART_TABS.map(
    (t) => `<button class="chart-tab-btn ${state.camp.chartTab === t.id ? 'active' : ''}" type="button" data-camp-chart-tab="${t.id}">${t.label}</button>`
  ).join('');

  const step1Html = qSpec.step1_options
    .map(
      (opt, idx) => `
      <button class="step-option-btn ${state.camp.step1Idx === idx ? 'active' : ''}" type="button" data-camp-step1="${idx}">
        ${esc(opt)}
      </button>
    `
    )
    .join('');

  let step2Html = '';
  if (lesson.mode === 'signal_regime') {
    const chips = qSpec.regime_choices
      .map((rid) => {
        const rm = getRegimeMeta(rid);
        const active = state.camp.regimeGuess === rid ? 'active' : '';
        return `<button class="choice-chip ${active}" type="button" data-camp-regime="${esc(rid)}">${esc(rm.short_name)}</button>`;
      })
      .join('');
    step2Html = `
      <section class="card">
        <div class="section-label">
          <span>第二步：诊断底层物理体制</span>
          <span class="sub-text">根据高亮信号归类</span>
        </div>
        <div class="chip-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-bottom:0">${chips}</div>
      </section>
    `;
  } else {
    const cards = qSpec.candidates
      .map((sid) => {
        const s = getStrategyMeta(sid);
        const cls = state.camp.pick === sid ? 'selected-pick' : state.camp.veto === sid ? 'selected-veto' : '';
        return `
          <div class="strat-card ${cls}">
            <div class="strat-head">
              <div class="strat-name">${esc(s.short_name)}</div>
              <button class="strat-info-btn" type="button" data-camp-info="${esc(sid)}" aria-label="查看机制">ⓘ</button>
            </div>
            <div class="strat-one">${esc(s.one_liner)}</div>
            ${
              qSpec.show_in_sample_curves
                ? `<button class="q-btn" type="button" data-camp-info="${esc(sid)}" style="width:100%">查看 24M 样本内回测</button>`
                : ''
            }
            <div class="l2-actions">
              <button class="l2-btn ${state.camp.pick === sid ? 'active-pick' : ''}" type="button" data-camp-pick="${esc(sid)}">主攻</button>
              <button class="l2-btn ${state.camp.veto === sid ? 'active-veto' : ''}" type="button" data-camp-veto="${esc(sid)}">避雷</button>
            </div>
          </div>
        `;
      })
      .join('');
    step2Html = `
      <section class="card">
        <div class="section-label">
          <span>第二步：先排雷（避雷）、再主攻</span>
          <span class="sub-text">点击 ⓘ 查死穴与杠杆</span>
        </div>
        <div class="strat-grid">${cards}</div>
      </section>
    `;
  }

  $main.classList.remove('no-thumb');
  $main.innerHTML = `
    <div class="camp-nav-bar">
      <div>
        <strong>${esc(lesson.tag)} · ${esc(lesson.title)}</strong>
        <div class="sub-text">机制重点：${esc(lesson.focus_concept)}</div>
      </div>
      <span class="camp-tag num">${state.camp.qIdx + 1} / ${lesson.questions.length}</span>
    </div>

    <details class="card example" ${state.camp.qIdx===0 ? 'open' : ''}>
      <summary>课前算例 · ${esc(EXAMPLES[lesson.order-1][0])}</summary>
      <p>${esc(EXAMPLES[lesson.order-1][1])}</p>
    </details>
    ${renderPulseLightsHtml(ep.prompt.pulse_6_lights, `例题 ${state.camp.qIdx + 1}`, {
      subtitle: '已高亮本课重点观测信号',
      focusLights: qSpec.highlight_lights,
      showHintBtn: false,
    })}

    <section class="card card-flush">
      <div class="chart-tab-bar">${tabsHtml}</div>
      <div class="chart-body">
        <div id="camp-chart-readout" class="chart-readout"></div>
        <div class="canvas-wrap"><canvas id="camp-chart-canvas"></canvas></div>
      </div>
    </section>

    <section class="card">
      <div class="section-label"><span>${esc(qSpec.step1_prompt)}</span></div>
      <div class="step-option-list">${step1Html}</div>
    </section>

    ${step2Html}
  `;

  mountInteractiveChart('camp-chart-canvas', 'camp-chart-readout', ep, state.camp.chartTab, state.camp.hiddenSeries, 0);
  renderThumbBar();

  document.getElementById('btn-metric-help')?.addEventListener('click', openMetricHelpSheet);

  $main.querySelectorAll('[data-camp-chart-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.camp.chartTab = btn.getAttribute('data-camp-chart-tab');
      state.camp.hiddenSeries = new Set();
      $main.querySelectorAll('[data-camp-chart-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      mountInteractiveChart('camp-chart-canvas', 'camp-chart-readout', ep, state.camp.chartTab, state.camp.hiddenSeries, 0);
    });
  });

  $main.querySelectorAll('[data-camp-step1]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.camp.step1Idx = Number(btn.getAttribute('data-camp-step1'));
      $main.querySelectorAll('[data-camp-step1]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderCampThumbBar();
    });
  });

  $main.querySelectorAll('[data-camp-regime]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.camp.regimeGuess = btn.getAttribute('data-camp-regime');
      $main.querySelectorAll('[data-camp-regime]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderCampThumbBar();
    });
  });

  $main.querySelectorAll('[data-camp-info]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openStrategySheet(btn.getAttribute('data-camp-info'), {
        episode: ep,
        forceInSample: Boolean(qSpec.show_in_sample_curves),
      });
    });
  });

  $main.querySelectorAll('[data-camp-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-camp-pick');
      state.camp.pick = sid;
      if (state.camp.veto === sid) state.camp.veto = null;
      renderCampQuestion(lesson);
    });
  });

  $main.querySelectorAll('[data-camp-veto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-camp-veto');
      state.camp.veto = sid;
      if (state.camp.pick === sid) state.camp.pick = null;
      renderCampQuestion(lesson);
    });
  });
}

function renderCampFeedback(lesson) {
  const qSpec = lesson.questions[state.camp.qIdx];
  const ep = state.camp.episode;
  const res = state.camp.lastResult;
  const rev = ep.reveal;
  const domRegime = getRegimeMeta(rev.dominant_regime);

  const checks = [];
  checks.push(`<span class="check-chip ${res.step1_hit ? 'ok' : 'miss'}">读盘定位 ${res.step1_hit ? '✓' : '✗'}</span>`);
  if (lesson.mode === 'signal_regime') {
    checks.push(`<span class="check-chip ${res.step2_hit ? 'ok' : 'miss'}">体制诊断 ${res.step2_hit ? '✓' : '✗'}</span>`);
  } else {
    checks.push(`<span class="check-chip ${res.pick_hit ? 'ok' : 'miss'}">主攻选择 ${res.pick_hit ? '✓' : '✗'}</span>`);
    checks.push(`<span class="check-chip ${res.veto_hit ? 'ok' : 'miss'}">排雷否决 ${res.veto_hit ? '✓' : '✗'}</span>`);
  }

  let proofSection = '';
  if (lesson.mode === 'guided_pick_veto') {
    const s12 = ep.future_engine.strategy_summary_12m || {};
    const rows = [...qSpec.candidates]
      .map((id) => ({ id, ...(s12[id] || { cum_ret: 0, sharpe: 0, max_dd: 0 }) }))
      .sort((a, b) => b.cum_ret - a.cum_ret)
      .map((c) => {
        const meta = getStrategyMeta(c.id);
        const tag =
          c.id === state.camp.pick
            ? ' [你主攻]'
            : c.id === state.camp.veto
            ? ' [你避雷]'
            : '';
        return `
          <tr>
            <td>${esc(meta.short_name)}<span class="sub-text">${tag}</span></td>
            <td class="num ${c.cum_ret >= 0 ? 'pos' : 'neg'}">${fmtPct(c.cum_ret, 1)}</td>
            <td class="num">${Number(c.sharpe || 0).toFixed(2)}</td>
            <td class="num neg">-${(Number(c.max_dd || 0) * 100).toFixed(1)}%</td>
          </tr>
        `;
      })
      .join('');

    proofSection = `
      <section class="card">
        <h2 class="card-title" style="margin-bottom:8px">未来 12 个月模拟表现</h2>
        <table class="rank-table">
          <thead><tr><th>策略</th><th>12M收益</th><th>夏普</th><th>最大回撤</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </section>
    `;
  }

  $main.classList.remove('no-thumb');
  $main.innerHTML = `
    <section class="camp-feedback-banner ${res.passed ? '' : 'is-warn'}">
      <div class="sub-text">${esc(lesson.tag)} · 例题 ${state.camp.qIdx + 1}/${lesson.questions.length} · ${rev.source === 'real' ? '真实历史' : '高纯度合成'}</div>
      <h2 style="margin:4px 0 2px;font-size:16px">${esc(rev.event_title)}</h2>
      <div class="sub-text">${esc(domRegime.name)}${rev.true_period ? ` · ${esc(rev.true_period)}` : ''}</div>
      <div class="camp-check-row">${checks.join('')}</div>
      ${
        !res.step1_hit
          ? `<div class="sub-text">正确盘面读法：<strong>${esc(qSpec.step1_options[qSpec.step1_correct])}</strong></div>`
          : ''
      }
      ${
        lesson.mode === 'signal_regime' && !res.step2_hit
          ? `<div class="sub-text" style="margin-top:4px">对应体制：<strong>${esc(getRegimeMeta(qSpec.correct_regime).name)}</strong></div>`
          : ''
      }
      ${
        lesson.mode === 'guided_pick_veto' && (!res.pick_hit || !res.veto_hit)
          ? `<div class="sub-text" style="margin-top:4px">推荐主攻：<strong>${esc(qSpec.acceptable_picks.map((id) => getStrategyMeta(id).short_name).join(' / '))}</strong> · 重点避雷：<strong>${esc(qSpec.acceptable_vetos.map((id) => getStrategyMeta(id).short_name).join(' / '))}</strong></div>`
          : ''
      }
    </section>

    <section class="card">
      <h2 class="card-title" style="margin-bottom:6px">这题看什么</h2>
      <div class="takeaway-box">${esc(qSpec.takeaway)}</div>
    </section>

    ${proofSection}
  `;

  renderThumbBar();
}

function renderCampSummary(lesson) {
  $main.classList.add('no-thumb');
  $thumbBar.classList.add('hidden');
  const avg = Math.round(
    state.camp.scores.reduce((a, b) => a + b, 0) / Math.max(1, state.camp.scores.length)
  );
  const nextLesson = CAMP_LESSONS.find((l) => l.order === lesson.order + 1) || null;

  $main.innerHTML = `
    <section class="card camp-summary">
      <span class="camp-tag" style="align-self:flex-start">${esc(lesson.tag)} 已练习</span>
      <h2 style="margin:2px 0;font-size:18px">${esc(lesson.title)}</h2>
      <div class="sub-text">本课平均得分：<strong class="num" style="color:var(--text)">${avg} / 100</strong></div>
      <div class="takeaway-box">
        本课练习：<strong>${esc(lesson.focus_concept)}</strong>。<br/>
        ${nextLesson ? `下一课将进入【${esc(nextLesson.tag)} · ${esc(nextLesson.title)}】，继续练习。` : '本轮练习结束。可以回目录重做错题，或去刷题检验独立判断。'}
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
        ${
          nextLesson
            ? `<button id="btn-summary-next" class="btn btn-primary" type="button">进入下一课：${esc(nextLesson.title)}</button>`
            : '<button id="btn-summary-play" class="btn btn-primary" type="button">进入 L1 盲盒实战刷题</button>'
        }
        <button id="btn-summary-hub" class="btn btn-secondary" type="button">返回训练营目录</button>
      </div>
    </section>
  `;

  document.getElementById('btn-summary-next')?.addEventListener('click', () => startCampLesson(nextLesson.id));
  document.getElementById('btn-summary-play')?.addEventListener('click', () => {
    state.camp.lessonId = null;
    state.activeTab = 'play';
    render();
    window.scrollTo({ top: 0 });
  });
  document.getElementById('btn-summary-hub').onclick = () => {
    state.camp.lessonId = null;
    render();
    window.scrollTo({ top: 0 });
  };
}

// ---------------- Render Codex View (Fixed: all 12 strategies across A-E) ----------------
function renderCodexView() {
  $main.classList.add('no-thumb');
  $thumbBar.classList.add('hidden');

  const regimesHtml = state.bundle.regimes
    .map(
      (r) => `
      <div class="mech-block">
        <div class="mech-label" style="color:${r.color}">${esc(r.name)} (${esc(r.id)})</div>
        <div style="margin-bottom:4px">${esc(r.one_liner)}</div>
        <div class="sub-text">关键信号：${(r.signals || []).map(esc).join(' · ')}</div>
      </div>
    `
    )
    .join('');

  const grouped = {};
  for (const s of state.bundle.strategies) {
    if (!grouped[s.category]) grouped[s.category] = [];
    grouped[s.category].push(s);
  }

  const stratSections = Object.entries(CATEGORY_TITLES)
    .map(([cat, title]) => {
      const list = grouped[cat] || [];
      if (list.length === 0) return '';
      const items = list
        .map(
          (s) => `
          <div class="mech-block" data-codex-sid="${esc(s.id)}" style="cursor:pointer">
            <div class="card-head" style="margin-bottom:4px">
              <strong>${esc(s.name)}</strong>
              <span class="sub-text num">L${s.unlock_level} · ${Number(s.implied_leverage).toFixed(1)}x</span>
            </div>
            <div class="sub-text">${esc(s.one_liner)}</div>
          </div>
        `
        )
        .join('');
      return `<section class="card"><h2 class="card-title" style="margin-bottom:8px">${title}</h2><div style="display:flex;flex-direction:column;gap:8px">${items}</div></section>`;
    })
    .join('');

  $main.innerHTML = `
    <section class="card">
      <div class="card-head">
        <h2 class="card-title">六大宏观与流动性体制</h2>
        <span class="sub-text num">共 ${state.bundle.strategies.length} 个策略</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">${regimesHtml}</div>
    </section>
    ${stratSections}
  `;

  $main.querySelectorAll('[data-codex-sid]').forEach((el) => {
    el.addEventListener('click', () => openStrategySheet(el.getAttribute('data-codex-sid')));
  });
}

// ---------------- Render Profile & Settings View ----------------
function renderProfileView() {
  $main.classList.add('no-thumb');
  $thumbBar.classList.add('hidden');
  const p = state.profile;
  const modeLabel = getStorageMode() === 'lan-server' ? '局域网实时同步 (progress.json)' : '离线本地存储 (localStorage)';
  const campDone = (p.camp?.completed_lessons || []).length;

  const levelBtns = [1, 2, 3, 4, 5]
    .map((lvl) => {
      const active = p.current_level === lvl ? 'active' : '';
      const lockedTag = lvl > p.unlocked_level ? '试玩' : '已解';
      return `<button class="level-btn ${active}" type="button" data-set-level="${lvl}">L${lvl}<small>${lockedTag}</small></button>`;
    })
    .join('');

  const stratBars = STRATEGY_IDS.map((sid) => {
    const s = getStrategyMeta(sid);
    const val = Math.round(Number(p.strategy_mastery?.[sid] ?? 50));
    return `
      <div class="mastery-row">
        <div class="mastery-head">
          <span>${esc(s.short_name)}</span>
          <strong class="num">${val} / 100</strong>
        </div>
        <div class="mastery-bar"><div class="mastery-fill" style="width:${val}%"></div></div>
      </div>
    `;
  }).join('');

  $main.innerHTML = `
    <section class="card">
      <div class="card-head">
        <h2 class="card-title">能力雷达（6 大体制）</h2>
        <span class="sub-text num">训练营 ${campDone}/${CAMP_LESSONS.length} · 实战 ${p.total_rounds} 题 · 连胜 ${p.streak}</span>
      </div>
      <canvas id="profile-radar-canvas"></canvas>
    </section>

    <section class="card">
      <div class="card-head">
        <h2 class="card-title">等级切换（当前已解锁 L${p.unlocked_level}）</h2>
        <span class="sub-text">支持复习或高阶试玩</span>
      </div>
      <div class="level-grid">${levelBtns}</div>
      <div class="sub-text" style="margin-top:8px">${esc(LEVEL_CONFIG[p.current_level].description)}</div>
    </section>

    <section class="card">
      <h2 class="card-title" style="margin-bottom:8px">12 策略熟练度</h2>
      ${stratBars}
    </section>

    <section class="card">
      <h2 class="card-title" style="margin-bottom:8px">设置与进度备份</h2>
      <div class="sub-text" style="margin-bottom:10px">存储模式：<strong>${modeLabel}</strong></div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <button id="btn-toggle-theme" class="btn btn-secondary" type="button">
          界面主题：${(p.settings.theme || 'light') === 'dark' ? '深色夜间' : '纯净白底（默认）'}
        </button>
        <button id="btn-toggle-color" class="btn btn-secondary" type="button">
          涨跌配色：${p.settings.color_scheme === 'cn' ? '红涨绿跌（A股习惯）' : '绿涨红跌（国际金融）'}
        </button>
        <button id="btn-export-json" class="btn btn-secondary" type="button">导出进度 JSON 备份</button>
        <label class="btn btn-secondary" style="cursor:pointer">
          导入进度 JSON
          <input id="input-import-json" type="file" accept="application/json,.json" style="display:none" />
        </label>
        <button id="btn-reset-profile" class="btn btn-danger" type="button">重置全部刷题记录</button>
      </div>
    </section>
  `;

  const radarLabels = {};
  for (const r of state.bundle.regimes) radarLabels[r.id] = r.short_name;
  renderMasteryRadar(document.getElementById('profile-radar-canvas'), p.regime_mastery, radarLabels);

  $main.querySelectorAll('[data-set-level]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const lvl = Number(btn.getAttribute('data-set-level'));
      state.profile.current_level = lvl;
      await saveProfile(state.profile);
      updateTopBar();
      showToast(`已切换至 L${lvl} · ${LEVEL_CONFIG[lvl].name}`);
      state.activeTab = 'play';
      updateNavButtons();
      startNewRound();
    });
  });

  document.getElementById('btn-toggle-theme').onclick = async () => {
    state.profile.settings.theme =
      (state.profile.settings.theme || 'light') === 'dark' ? 'light' : 'dark';
    applyColorScheme();
    await saveProfile(state.profile);
    renderProfileView();
  };

  document.getElementById('btn-toggle-color').onclick = async () => {
    state.profile.settings.color_scheme =
      state.profile.settings.color_scheme === 'cn' ? 'intl' : 'cn';
    applyColorScheme();
    await saveProfile(state.profile);
    renderProfileView();
  };

  document.getElementById('btn-export-json').onclick = () => {
    const json = exportProfileJson(state.profile);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `strategy_arena_progress_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出进度 JSON 文件');
  };

  document.getElementById('input-import-json').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      state.profile = parseImportedProfileJson(txt);
      await saveProfile(state.profile);
      applyColorScheme();
      updateTopBar();
      renderProfileView();
      showToast('进度导入成功');
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    }
  };

  document.getElementById('btn-reset-profile').onclick = async () => {
    if (!window.confirm('确定重置全部刷题与训练营进度？（局域网模式下会自动备份旧档）')) return;
    state.profile = await resetProfile();
    applyColorScheme();
    updateTopBar();
    renderProfileView();
    showToast('进度已重置');
  };
}

function updateNavButtons() {
  document.querySelectorAll('.top-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === state.activeTab);
  });
}

function render() {
  updateTopBar();
  updateNavButtons();
  if (state.activeTab === 'camp') {
    renderCampView();
  } else if (state.activeTab === 'codex') {
    renderCodexView();
  } else if (state.activeTab === 'profile') {
    renderProfileView();
  } else if (state.phase === 'reveal') {
    renderRevealView();
  } else {
    renderPlayView();
  }
}

// ---------------- Bootstrap ----------------
async function bootstrap() {
  const bundle = window.STRATEGY_ARENA_BUNDLE;
  if (!bundle || !Array.isArray(bundle.episodes) || bundle.episodes.length === 0) {
    $main.innerHTML = `<div class="card">无法加载题库数据包 <code>web/data/episodes.js</code>，请先运行打包脚本。</div>`;
    return;
  }
  state.bundle = bundle;
  state.profile = await loadProfile();
  if (!state.profile.total_rounds && !state.profile.camp?.completed_lessons?.length &&
      !state.profile.camp?.dismissed_welcome) state.activeTab = 'camp';
  applyColorScheme();
  updateTopBar();

  // Global navigation events
  document.querySelectorAll('.top-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.getAttribute('data-tab');
      render();
      window.scrollTo({ top: 0 });
    });
  });

  $levelPill.addEventListener('click', () => {
    state.activeTab = 'profile';
    render();
  });

  $sheetClose.addEventListener('click', closeSheet);
  $sheetBackdrop.addEventListener('click', (e) => {
    if (e.target === $sheetBackdrop) closeSheet();
  });

  startNewRound();
}

bootstrap();
