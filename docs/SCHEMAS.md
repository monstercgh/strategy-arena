# Strategy Arena · 冻结数据结构契约（SCHEMAS.md）

> **状态**：冻结契约。Python 数据管线、Node 局域网服务端、前端浏览器 JS 必须严格遵循本文件字段名与类型，**严禁私自改名或增删必填字段**。

---

## 1. 全局数据包结构（`web/data/episodes.js`）

为兼容“直接打开静态网页 / GitHub Pages / 局域网服务”且避免 `file://` CORS 问题，打包脚本直接导出一个标准全局脚本（或 ES Module，统一采用 `window.STRATEGY_ARENA_BUNDLE = { ... };` 并在 `index.html` 中通过 `<script src="./data/episodes.js"></script>` 同步挂载，最稳妥零报错）：

```json
{
  "schema_version": "1.0.0",
  "generated_at": "2026-12-15T00:00:00Z",
  "strategies": [ /* StrategyMeta[12] */ ],
  "regimes": [ /* RegimeMeta[6] */ ],
  "episodes": [ /* Episode[180..240] — 真实与合成混排打乱 */ ]
}
```

---

## 2. 策略元信息与机制知识卡（`StrategyMeta`）

用于前端策略选择卡片、移动端底部抽屉知识卡（Bottom Sheet）和复盘解释：

```json
{
  "id": "low_beta_bab",
  "name": "低 Beta 套利 (BAB)",
  "short_name": "低Beta·BAB",
  "category": "equity_factor",
  "unlock_level": 3,
  "convexity": "negative_tail",
  "implied_leverage": 2.1,
  "one_liner": "加杠杆做多低波动股票、做空高波动股票，赚杠杆受限者的结构性溢价。",
  "reads_language": ["融资流动性(NFCI)", "短端利率", "信用利差"],
  "thrives_in": ["goldilocks", "choppy_range"],
  "killed_by": ["liquidity_crunch", "stagflation"],
  "mechanism_card": {
    "source_of_return": "许多机构被禁止加杠杆，被迫超配高 Beta 股票博收益，压低其风险调整后回报。",
    "payoff_shape": "平时曲线较稳、胜率偏高，但带有隐蔽的融资去杠杆负尾部。",
    "kill_switch": "货币市场融资紧缩（NFCI 急升）导致低 Beta 多头被迫去杠杆踩踏。",
    "classic_case": "2007年8月量化地震 / 2020年3月美元荒期间与市场一同急跌。",
    "paper_ref": "Frazzini & Pedersen (2014), Betting Against Beta, JFE"
  }
}
```

---

## 3. 单道题目 / 市场病例契约（`Episode`）

> **盲态隔离铁律**：`prompt` 下严禁出现任何年份、历史名称、或 `real`/`synthetic` 标志；所有真相信息必须全部收拢在 `reveal` 对象内，前端只有在 `state.phase === 'reveal'` 后才允许读取 `episode.reveal`！

```json
{
  "id": "ep_0042",
  "difficulty_tags": [1, 2, 3, 4],
  "obs_months": 24,
  "future_months": 18,
  "rebalance_steps": [0, 6, 12],

  "prompt": {
    "timeline_labels": ["T-23", "T-22", "...", "T-0"],
    "pulse_6_lights": {
      "growth":     { "label": "走弱", "dir": "down", "level": "warn", "value_text": "工业产出 YoY -1.4% (滞后1M)" },
      "inflation":  { "label": "高企", "dir": "up",   "level": "danger", "value_text": "CPI YoY +6.8% (滞后1M)" },
      "curve":      { "label": "倒挂", "dir": "down", "level": "danger", "value_text": "10Y-3M -0.45%" },
      "credit":     { "label": "走宽", "dir": "up",   "level": "warn", "value_text": "Baa利差 2.65%" },
      "funding":    { "label": "偏紧", "dir": "up",   "level": "warn", "value_text": "NFCI +0.42" },
      "eq_bond_corr": { "label": "同涨同跌", "dir": "up", "level": "danger", "value_text": "12M相关 +0.51" }
    },
    "charts": {
      "assets_rebased": {
        "equity":    [100.0, 102.1, "...共24个浮点，T-23=100"],
        "bond_10y":  [100.0, 99.4, "..."],
        "commodity": [100.0, 103.8, "..."],
        "fx_carry":  [100.0, 100.9, "..."]
      },
      "macro_lagged": {
        "cpi_yoy":    [2.1, 2.3, "...单位%"],
        "indpro_yoy": [3.4, 3.1, "...单位%"],
        "unrate":     [3.8, 3.8, "...单位%"]
      },
      "rates_plumbing": {
        "tb3ms":   [0.1, 0.1, "...单位%"],
        "gs10":    [1.5, 1.6, "..."],
        "curve_10y_3m": [1.4, 1.5, "..."],
        "baa_spread":   [1.9, 2.0, "..."],
        "nfci":         [-0.4, -0.3, "..."]
      },
      "style_vol": {
        "eq_vol_12m":   [14.2, 14.5, "...年化%"],
        "eq_bond_corr": [-0.32, -0.28, "...12M滚动相关"],
        "value_12m":    [-4.1, -2.5, "...近12M超额%"],
        "mom_12m":      [8.2, 7.1, "..."]
      }
    },
    "in_sample_strategy_curves": {
      "tsmom": [100.0, "...24个点，供 L4/L5 展示历史回测诱饵（含 overfit_micro_alpha 漂亮假曲线）"]
    },
    "key_clues": [
      "近 6 个月股债滚动相关性由 -0.25 翻正至 +0.51",
      "CPI 同比连续 5 个月抬升，短端政策利率快速上行 +175bps",
      "工业产出增速已从高点回落 2.8 个百分点"
    ]
  },

  "future_engine": {
    "timeline_labels": ["T+1", "T+2", "...", "T+18"],
    "nfci_path": [0.55, 0.72, "...18个点，用于 L4/L5 生存保证金递推"],
    "step_snapshots": {
      "6":  { "pulse_6_lights": { "...T+6 时刻体检单，供 L4/L5 中途调仓看盘" }, "assets_rebased_delta": {} },
      "12": { "pulse_6_lights": { "...T+12 时刻体检单" }, "assets_rebased_delta": {} }
    },
    "strategy_monthly_returns": {
      "cash_tbill":          [0.0021, "...18个月度小数回报"],
      "classic_60_40":       [-0.031, "..."],
      "all_weather":         [-0.028, "..."],
      "tsmom":               [0.034,  "..."],
      "turtle_breakout":     [0.029,  "..."],
      "equity_value":        [0.018,  "..."],
      "equity_momentum":     [0.005,  "..."],
      "equity_quality":      [0.011,  "..."],
      "low_beta_bab":        [-0.019, "..."],
      "fx_carry":            [0.008,  "..."],
      "mean_reversion":      [-0.022, "..."],
      "overfit_micro_alpha": [-0.012, "..."]
    },
    "strategy_summary_12m": {
      "tsmom": { "cum_ret": 0.214, "ann_vol": 0.108, "sharpe": 1.75, "max_dd": 0.052, "composite_score": 0.172 }
    }
  },

  "reveal": {
    "source": "real",
    "true_period": "2020-01 ~ 2023-06 (决策点: 2022-01)",
    "event_title": "2022 全球通胀冲击与股债双杀",
    "dominant_regime": "stagflation",
    "secondary_regimes": ["liquidity_crunch"],
    "synthetic_params": null,
    "mechanism_decode": [
      "核心市场语言：高通胀迫使央行暴力加息，股债相关性翻正，债券丧失对冲股市的避险功能。",
      "为何趋势跟踪(TSMOM/海龟)大胜：做空债券 + 做多大宗商品 + 顺势空股票，正凸性吃满单边宏大趋势。",
      "为何 60/40 与全天候重挫：高通胀打破了股债负相关前提，且全天候的债券杠杆叠加短端融资成本飙升形成双重失血。"
    ]
  }
}
```

> 当 `reveal.source === "synthetic"` 时，`true_period` 为 `null`，`event_title` 为 `"合成推演：隐性滞胀转融资紧缩"`，`synthetic_params` 记录 `{ "seed": 42019, "start_regime": "reflation", "future_regime_path": ["stagflation", "liquidity_crunch"], "obs_noise_level": 0.25 }`。

---

## 4. 玩家进度与刷题档案契约（`data/progress.json` & `localStorage["strategy_arena_v1"]`）

```json
{
  "schema_version": "1.0.0",
  "updated_at": "2026-12-15T15:00:00Z",
  "current_level": 2,
  "unlocked_level": 2,
  "streak": 4,
  "total_rounds": 14,
  "settings": {
    "color_scheme": "intl",
    "show_hints": true,
    "blind_mode_strict": true
  },
  "regime_mastery": {
    "goldilocks": 62,
    "reflation": 55,
    "stagflation": 74,
    "deflation_bust": 48,
    "liquidity_crunch": 41,
    "choppy_range": 50
  },
  "strategy_mastery": {
    "cash_tbill": 68,
    "classic_60_40": 60,
    "all_weather": 58,
    "tsmom": 71,
    "turtle_breakout": 52,
    "equity_value": 49,
    "equity_momentum": 45,
    "equity_quality": 55,
    "low_beta_bab": 42,
    "fx_carry": 63,
    "mean_reversion": 44,
    "overfit_micro_alpha": 50
  },
  "history": [
    {
      "round_id": "r_1765782000",
      "played_at": "2026-12-15T14:50:00Z",
      "episode_id": "ep_0042",
      "level": 2,
      "source": "real",
      "dominant_regime": "stagflation",
      "user_action": { "pick": "tsmom", "veto": "all_weather", "regime_guess": "stagflation", "confidence": 0.7 },
      "score": 92,
      "brier": 0.09,
      "survived": true,
      "failure_reason": null
    }
  ]
}
```

---

## 5. 局域网 Node 服务端 API 契约（`server.js`，端口 `3895`）

| 方法与路径 | 说明 | 请求 / 响应 |
|---|---|---|
| `GET /` | 返回 `web/index.html` 与静态资源 | 支持 `.html/.css/.js/.json/.svg/.png`，禁止目录穿越 |
| `GET /api/health` | 检测是否处于服务端模式 | `200 { "ok": true, "mode": "lan-server", "lan_urls": [...] }` |
| `GET /api/progress` | 读取 `data/progress.json`（若不存在返回默认初始档案） | `200 PlayerProfile` |
| `PUT /api/progress` | 原子写入 `data/progress.json`（先写 `.tmp` 再 rename 防损坏） | Req: `PlayerProfile` → Res: `200 { "ok": true, "updated_at": "..." }` |
| `POST /api/reset` | 备份旧档案至 `data/progress.bak.json` 并重置 | `200 PlayerProfile` |
