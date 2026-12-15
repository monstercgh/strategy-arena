// Strategy Arena - Mobile-First Web Application Controller
// Strict anti-spoiler invariant: never render episode.reveal before state.phase === 'reveal'

import {
  LEVEL_CONFIG,
  REGIME_IDS,
  STRATEGY_IDS,
  selectNextEpisode,
  buildQuestionSpec,
  evaluateSubmission,
  simulateSurvivalPath,
  updateProfileAfterRound,
  exportRoundMarkdown,
  normalizeWeights,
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
  carry_arb_trap: 'D 类 · 利差套利、反转与陷阱',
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
  activeTab: 'play', // 'play' | 'codex' | 'profile'
  phase: 'play', // 'play' | 'reveal'
  episode: null,
  spec: null,
  chartTab: 'assets',
  hiddenSeries: new Set(),
  // Current round user inputs
  pick: null,
  veto: null,
  regimeGuess: null,
  confidence: 0.7,
  weightsPct: {}, // integer 0..100 summing to 100
  // L4/L5 stepped simulation
  stepStage: 0, // 0 (T0), 1 (T+6M), 2 (T+12M)
  stepWeights: {}, // { 0: {...}, 6: {...}, 12: {...} }
  liveSurvival: { nav: 100, margin: 100, lp: 100, snapshotLights: null },
  evalResult: null,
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

// ---------------- Bottom Sheet Drawer (Never resets play state) ----------------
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

function openStrategySheet(sid) {
  const s = getStrategyMeta(sid);
  const mc = s.mechanism_card || {};
  const thrives = (s.thrives_in || []).map((r) => getRegimeMeta(r).short_name).join('、') || '—';
  const killed = (s.killed_by || []).map((r) => getRegimeMeta(r).short_name).join('、') || '—';
  const inSample = state.episode?.prompt?.in_sample_strategy_curves?.[sid];
  const showInSample = state.spec?.level >= 4 && Array.isArray(inSample) && inSample.length > 2;

  openSheet(
    `${s.name}`,
    `
      <div class="sub-text">${esc(s.one_liner)} · 隐含杠杆 <strong class="num">${Number(s.implied_leverage || 1).toFixed(1)}x</strong></div>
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
          state.episode.prompt.timeline_labels,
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
        <div>正斜率代表政策宽松/扩张预期；倒挂（&lt; 0%）说明短端紧缩压制融资，常领先衰退或去杠杆 6–18 个月。</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">融资流动性 (NFCI)</div>
        <div>芝加哥联储金融条件指数。&lt; 0 宽松；&gt; +0.6 偏紧；&gt; +1.2 往往触发杠杆策略（BAB / Carry / 全天候）踩踏强平。</div>
      </div>
      <div class="mech-block">
        <div class="mech-label">股债 12M 滚动相关性</div>
        <div>负相关（-0.3 ~ -0.6）时美债是股市天然盾牌（60/40、全天候顺风）；翻正（&gt; +0.3）代表通胀冲击打破股债对冲。</div>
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
  state.chartTab = 'assets';
  state.hiddenSeries = new Set();
  state.pick = null;
  state.veto = null;
  state.regimeGuess = null;
  state.confidence = 0.7;
  state.weightsPct = initWeightsForCandidates(spec.candidate_ids);
  state.stepStage = 0;
  state.stepWeights = {};
  state.liveSurvival = { nav: 100, margin: 100, lp: 100, snapshotLights: null };
  state.evalResult = null;

  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------- Chart Builders ----------------
function getChartConfigForTab(prompt, tabId) {
  const c = prompt.charts;
  const labels = prompt.timeline_labels;
  if (tabId === 'assets') {
    return {
      labels,
      opts: { baseLine: 100, height: 176 },
      series: [
        { key: 'equity', name: '股票', color: '#2563eb', data: c.assets_rebased.equity },
        { key: 'bond_10y', name: '10Y债', color: '#7c3aed', data: c.assets_rebased.bond_10y },
        { key: 'commodity', name: '商品', color: '#d97706', data: c.assets_rebased.commodity },
        { key: 'fx_carry', name: 'Carry', color: '#059669', data: c.assets_rebased.fx_carry },
      ],
    };
  }
  if (tabId === 'macro') {
    return {
      labels,
      opts: { zeroLine: true, ySuffix: '%', height: 176 },
      series: [
        { key: 'cpi_yoy', name: 'CPI同比', color: '#dc2626', data: c.macro_lagged.cpi_yoy },
        { key: 'indpro_yoy', name: '工业产出', color: '#15803d', data: c.macro_lagged.indpro_yoy },
        { key: 'unrate', name: '失业率', color: '#d97706', data: c.macro_lagged.unrate },
      ],
    };
  }
  if (tabId === 'rates') {
    return {
      labels,
      opts: { zeroLine: true, height: 176 },
      series: [
        { key: 'tb3ms', name: '3M利率%', color: '#2563eb', data: c.rates_plumbing.tb3ms },
        { key: 'gs10', name: '10Y利率%', color: '#7c3aed', data: c.rates_plumbing.gs10 },
        { key: 'curve_10y_3m', name: '曲线10-3M', color: '#15803d', data: c.rates_plumbing.curve_10y_3m },
        { key: 'baa_spread', name: 'Baa利差', color: '#d97706', data: c.rates_plumbing.baa_spread },
        { key: 'nfci', name: 'NFCI', color: '#dc2626', data: c.rates_plumbing.nfci },
      ],
    };
  }
  return {
    labels,
    opts: { zeroLine: true, height: 176 },
    series: [
      { key: 'eq_vol_12m', name: '股波%', color: '#2563eb', data: c.style_vol.eq_vol_12m },
      {
        key: 'eq_bond_corr',
        name: '股债相关×100',
        color: '#dc2626',
        data: (c.style_vol.eq_bond_corr || []).map((v) => Number((v * 100).toFixed(1))),
      },
      { key: 'value_12m', name: '价值12M%', color: '#d97706', data: c.style_vol.value_12m },
      { key: 'mom_12m', name: '动量12M%', color: '#059669', data: c.style_vol.mom_12m },
    ],
  };
}

function mountPromptChart() {
  const canvas = document.getElementById('prompt-chart-canvas');
  const readout = document.getElementById('prompt-chart-readout');
  if (!canvas || !readout || !state.episode) return;

  const cfg = getChartConfigForTab(state.episode.prompt, state.chartTab);
  const ctrl = renderMultiLineChart(canvas, cfg.series, cfg.labels, {
    ...cfg.opts,
    hiddenKeys: Array.from(state.hiddenSeries),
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
    if (state.hiddenSeries.has(key)) state.hiddenSeries.delete(key);
    else state.hiddenSeries.add(key);
    ctrl.setHidden(Array.from(state.hiddenSeries));
  };
}

// ---------------- Render Play View (Zero Spoiler, High Screen Efficiency) ----------------
function renderPulseLightsHtml(lightsObj, epId, subtitle = 'T-0 盲态体检 · 宏观滞后1M') {
  const items = Object.keys(PULSE_TITLES)
    .map((k) => {
      const p = lightsObj?.[k];
      if (!p) return '';
      const lvlCls = `lvl-${p.level || 'ok'}`;
      const arrow = DIR_ARROW[p.dir] || '';
      const numVal = extractCompactNumber(p.value_text);
      return `
        <div class="metric-cell">
          <div class="metric-top">
            <span class="metric-name">${PULSE_TITLES[k]}</span>
            <span class="status-dot ${lvlCls}"></span>
          </div>
          <div class="metric-val num">${esc(numVal)}</div>
          <div class="metric-status ${lvlCls}">${arrow} ${esc(p.label)}</div>
        </div>
      `;
    })
    .join('');

  return `
    <section class="card card-flush">
      <div class="case-bar">
        <div class="case-left">
          <span class="case-id num">#${esc(epId.replace(/^ep_/i, ''))}</span>
          <span class="case-dot">/</span>
          <span>${esc(subtitle)}</span>
        </div>
        <button id="btn-metric-help" class="help-link" type="button">指标说明</button>
      </div>
      <div class="metric-matrix">${items}</div>
    </section>
  `;
}

function getWeightSum() {
  return Object.values(state.weightsPct).reduce((a, b) => a + Number(b || 0), 0);
}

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
          <span>你的决策（L1 · 4选1最佳适配）</span>
          <span class="sub-text">点击 ⓘ 查原理与死穴</span>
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
          <span>你的决策（L2 · 1主攻 + 1避雷）</span>
          <span class="sub-text">分出赢家与爆雷者</span>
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
                <div class="sub-text">杠杆 ${Number(s.implied_leverage || 1).toFixed(1)}x${isTrap ? ' · 样本内高夏普' : ''}</div>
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
            <div class="section-label"><span>1. 体制诊断与置信度（Brier 校准）</span></div>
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
  const activeLights =
    level >= 4 && state.liveSurvival.snapshotLights
      ? state.liveSurvival.snapshotLights
      : ep.prompt.pulse_6_lights;
  const lightsSub =
    level >= 4 && state.stepStage > 0
      ? `T+${state.stepStage * 6}M 体检 · 已推进 ${state.stepStage * 6}M`
      : '盲盒真假未知 · 宏观滞后1M';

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
        </section>
      `
      : '';

  const tabsHtml = CHART_TABS.map(
    (t) => `<button class="chart-tab-btn ${state.chartTab === t.id ? 'active' : ''}" type="button" data-chart-tab="${t.id}">${t.label}</button>`
  ).join('');

  const cluesHtml = (ep.prompt.key_clues || []).map((c) => `<li>${esc(c)}</li>`).join('');

  $main.classList.remove('no-thumb');
  $main.innerHTML = `
    ${stepHeader}
    ${renderPulseLightsHtml(activeLights, ep.id, lightsSub)}

    <section class="card card-flush">
      <div class="chart-tab-bar">${tabsHtml}</div>
      <div class="chart-body">
        <div id="prompt-chart-readout" class="chart-readout"></div>
        <div class="canvas-wrap"><canvas id="prompt-chart-canvas"></canvas></div>
      </div>
      <details class="clues-strip">
        <summary>
          <span>盘面关键线索（${(ep.prompt.key_clues || []).length} 条摘要）</span>
          <span class="sub-text">展开查看</span>
        </summary>
        <ul class="clues-list">${cluesHtml}</ul>
      </details>
    </section>

    ${renderDecisionSectionHtml()}
  `;

  if (level >= 4) {
    renderSurvivalDualBar(
      document.getElementById('live-survival-bars'),
      state.liveSurvival.margin,
      state.liveSurvival.lp
    );
  }
  mountPromptChart();
  renderThumbBar();
  bindPlayEvents();
}

function canSubmitCurrentStep() {
  const level = state.spec.level;
  if (level === 1) return Boolean(state.pick);
  if (level === 2) return Boolean(state.pick && state.veto && state.pick !== state.veto);
  if (level === 3) return Boolean(state.regimeGuess && getWeightSum() === 100);
  if (state.stepStage === 0) return Boolean(state.regimeGuess && getWeightSum() === 100);
  return getWeightSum() === 100;
}

function renderThumbBar() {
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
    if (level === 1) ctaLabel = '请选择 1 个策略';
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

  $main.querySelectorAll('[data-chart-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartTab = btn.getAttribute('data-chart-tab');
      state.hiddenSeries = new Set();
      $main.querySelectorAll('[data-chart-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      mountPromptChart();
    });
  });

  $main.querySelectorAll('[data-info-sid]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openStrategySheet(btn.getAttribute('data-info-sid'));
    });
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

    state.stepStage += 1;
    state.liveSurvival = {
      nav: sim.nav_curve[nextMonth] ?? 100,
      margin: sim.margin_curve[nextMonth] ?? 100,
      lp: sim.lp_curve[nextMonth] ?? 100,
      snapshotLights: state.episode.future_engine.step_snapshots?.[String(nextMonth)]?.pulse_6_lights || null,
    };
    showToast(`已推进至 T+${nextMonth}M，请查看最新体检单决定是否调仓`);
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

  const decodeHtml = (reveal.mechanism_decode || [])
    .map((d) => `<li>${esc(d)}</li>`)
    .join('');

  $main.classList.remove('no-thumb');
  $main.innerHTML = `
    <section class="reveal-banner ${isReal ? 'is-real' : 'is-synth'}">
      <div class="sub-text">${isReal ? '真实历史病例' : '参数化合成场景'} · ${esc(domRegime.name)}</div>
      <h2 style="margin:4px 0 2px;font-size:16px">${esc(reveal.event_title)}</h2>
      ${isReal && reveal.true_period ? `<div class="sub-text num">${esc(reveal.true_period)}</div>` : ''}
      <div class="score-row">
        <div>
          <div class="sub-text">本局综合得分</div>
          <div class="score-big num">${ev.score} <span style="font-size:13px;color:var(--muted)">/ 100</span></div>
          ${ev.brier !== null ? `<div class="sub-text num">Brier 校准: ${ev.brier.toFixed(3)} · 体制${ev.regime_correct ? '命中' : '偏差'}</div>` : ''}
        </div>
        <div class="grade-badge">${ev.grade}</div>
      </div>
    </section>

    ${alerts.join('')}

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
      <h2 class="card-title" style="margin-bottom:8px">候选策略实盘排名</h2>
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

// ---------------- Render Codex View ----------------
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
      const items = (grouped[cat] || [])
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
      <h2 class="card-title" style="margin-bottom:8px">六大宏观与流动性体制</h2>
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

  const levelBtns = [1, 2, 3, 4, 5]
    .map((lvl) => {
      const cfg = LEVEL_CONFIG[lvl];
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
        <span class="sub-text num">已刷 ${p.total_rounds} 题 · 连胜 ${p.streak}</span>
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
    if (!window.confirm('确定重置全部刷题进度与熟练度？（局域网模式下会自动备份旧档）')) return;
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
  if (state.activeTab === 'codex') {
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
    $main.innerHTML = `<div class="card">无法加载题库数据包 <code>web/data/episodes.js</code>，请先运行 WP-03 打包脚本。</div>`;
    return;
  }
  state.bundle = bundle;
  state.profile = await loadProfile();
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
