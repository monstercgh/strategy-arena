"""WP-02: 12 种量化策略统一数学引擎 + 统一 Episode 构建器（真实与合成共用）。

铁律：
1. 严格 t-1 -> t 无前视（任何信号、波动率缩放、趋势判断绝不使用 >= t 的数据）。
2. 所有杠杆策略严格扣除融资成本（r_rf + funding_spread_m）与换手滑点。
3. 真实历史与合成面板通过完全相同的函数计算并打包成同一 Episode 契约。
"""

import math
from typing import Dict, List, Optional, Tuple

import numpy as np

from metadata import STRATEGY_IDS


def _rolling_ann_vol(arr: np.ndarray, end_idx: int, window: int = 12, floor: float = 0.03) -> float:
    """严格使用 [max(0, end_idx-window+1) .. end_idx] 的年化波动率（无前视）。"""
    if end_idx < 2:
        return max(floor, 0.12)
    start = max(0, end_idx - window + 1)
    seg = arr[start : end_idx + 1]
    if len(seg) < 3:
        return max(floor, 0.12)
    v = float(np.std(seg, ddof=1)) * math.sqrt(12.0)
    if not math.isfinite(v):
        return max(floor, 0.12)
    return max(floor, v)


def _cum_ret(arr: np.ndarray, start: int, end_inclusive: int) -> float:
    if end_inclusive < start:
        return 0.0
    seg = arr[start : end_inclusive + 1]
    return float(np.prod(1.0 + seg) - 1.0)


def _rolling_corr(a: np.ndarray, b: np.ndarray, end_idx: int, window: int = 12) -> float:
    if end_idx < 3:
        return 0.0
    start = max(0, end_idx - window + 1)
    sa = a[start : end_idx + 1]
    sb = b[start : end_idx + 1]
    if len(sa) < 4 or np.std(sa) < 1e-9 or np.std(sb) < 1e-9:
        return 0.0
    c = float(np.corrcoef(sa, sb)[0, 1])
    return 0.0 if not math.isfinite(c) else float(np.clip(c, -0.99, 0.99))


def compute_all_strategies(
    panel: Dict[str, List],
    decision_idx: Optional[int] = None,
    rng_seed: int = 0,
) -> Dict[str, List[float]]:
    """计算全部 12 种策略的月度回报序列（严格 t-1 -> t，无前视）。

    panel 必须包含:
      r_eq, r_bond, r_comm, r_rf, r_fx_carry_raw, funding_spread_m,
      hml, mom, rmw, st_rev, beta_low, beta_high, nfci
    """
    r_eq = np.asarray(panel["r_eq"], dtype=float)
    r_bond = np.asarray(panel["r_bond"], dtype=float)
    r_comm = np.asarray(panel["r_comm"], dtype=float)
    r_rf = np.asarray(panel["r_rf"], dtype=float)
    r_fx = np.asarray(panel["r_fx_carry_raw"], dtype=float)
    fspread = np.asarray(panel["funding_spread_m"], dtype=float)
    hml = np.asarray(panel["hml"], dtype=float)
    mom = np.asarray(panel["mom"], dtype=float)
    rmw = np.asarray(panel["rmw"], dtype=float)
    st_rev = np.asarray(panel["st_rev"], dtype=float)
    b_low = np.asarray(panel["beta_low"], dtype=float)
    b_high = np.asarray(panel["beta_high"], dtype=float)
    nfci = np.asarray(panel["nfci"], dtype=float)

    n = len(r_eq)
    out: Dict[str, np.ndarray] = {sid: np.zeros(n, dtype=float) for sid in STRATEGY_IDS}

    # 预计算资产累积净值轨（严格到 t-1 查通道，绝不看 t）
    p_eq = np.cumprod(1.0 + r_eq)
    p_bond = np.cumprod(1.0 + r_bond)
    p_comm = np.cumprod(1.0 + r_comm)

    # 预计算 BAB 原始超额序列（仅用于 t-1 历史滚动波动率估算）
    bab_raw = 1.45 * (b_low - r_rf) - 0.65 * (b_high - r_rf)

    # 状态跟踪（换手率与海龟持仓方向）
    prev_tsmom_pos = np.zeros(4, dtype=float)
    prev_turtle_dir = np.zeros(3, dtype=float)
    prev_turtle_pos = np.zeros(3, dtype=float)

    # L5 陷阱策略的确定性随机数生成器
    rng = np.random.default_rng(int(rng_seed) & 0xFFFFFFFF)
    trap_noise = rng.normal(0.0, 1.0, size=n)

    for t in range(n):
        rf_t = r_rf[t]
        fs_t = fspread[t]
        nfci_t = nfci[t]

        # 1. cash_tbill
        out["cash_tbill"][t] = rf_t

        # 2. classic_60_40
        out["classic_60_40"][t] = 0.60 * r_eq[t] + 0.40 * r_bond[t]

        if t == 0:
            # 首月无 t-1 信号，持无风险现金
            for sid in STRATEGY_IDS[2:]:
                out[sid][t] = rf_t
            continue

        tm1 = t - 1

        # 3. all_weather (Risk Parity)
        v_eq = _rolling_ann_vol(r_eq, tm1, 12, 0.04)
        v_bd = _rolling_ann_vol(r_bond, tm1, 12, 0.03)
        v_cm = _rolling_ann_vol(r_comm, tm1, 12, 0.06)
        inv_v = np.array([1.0 / v_eq, 1.0 / v_bd, 1.0 / v_cm])
        w_rp = inv_v / np.sum(inv_v)
        # 计算未杠杆组合过去 12M 实现波动率
        start_w = max(0, tm1 - 11)
        rp_hist = (
            w_rp[0] * r_eq[start_w : tm1 + 1]
            + w_rp[1] * r_bond[start_w : tm1 + 1]
            + w_rp[2] * r_comm[start_w : tm1 + 1]
        )
        port_vol = float(np.std(rp_hist, ddof=1)) * math.sqrt(12.0) if len(rp_hist) >= 3 else 0.08
        port_vol = max(0.04, port_vol)
        lev_aw = float(np.clip(0.10 / port_vol, 0.5, 1.8))
        raw_aw = w_rp[0] * r_eq[t] + w_rp[1] * r_bond[t] + w_rp[2] * r_comm[t]
        out["all_weather"][t] = lev_aw * raw_aw - max(0.0, lev_aw - 1.0) * (rf_t + fs_t) - 0.0004

        # 4. tsmom (4大资产 12M 时间序列动量)
        assets_hist = [r_eq, r_bond, r_comm, r_fx]
        assets_ret_t = [r_eq[t], r_bond[t], r_comm[t], r_fx[t]]
        ts_pos = np.zeros(4, dtype=float)
        ts_start = max(0, tm1 - 11)
        for i, arr in enumerate(assets_hist):
            ex_hist = arr[ts_start : tm1 + 1] - r_rf[ts_start : tm1 + 1]
            cum_ex = float(np.prod(1.0 + ex_hist) - 1.0)
            sgn = 1.0 if cum_ex >= 0.0 else -1.0
            vol_i = _rolling_ann_vol(arr, tm1, 12, 0.04)
            ts_pos[i] = sgn * float(np.clip(0.10 / vol_i, 0.2, 2.0)) / 4.0
        ts_turn = float(np.sum(np.abs(ts_pos - prev_tsmom_pos)))
        prev_tsmom_pos = ts_pos
        ts_ex = sum(ts_pos[i] * (assets_ret_t[i] - rf_t) for i in range(4))
        out["tsmom"][t] = rf_t + ts_ex - ts_turn * 0.0010

        # 5. turtle_breakout (3大资产 6M突破入场 + 3M通道止损)
        price_tracks = [p_eq, p_bond, p_comm]
        tur_ret_t = [r_eq[t], r_bond[t], r_comm[t]]
        tur_arrs = [r_eq, r_bond, r_comm]
        tur_pos = np.zeros(3, dtype=float)
        for i, px in enumerate(price_tracks):
            s6 = max(0, tm1 - 5)
            s3 = max(0, tm1 - 2)
            hi6 = float(np.max(px[s6 : tm1 + 1]))
            lo6 = float(np.min(px[s6 : tm1 + 1]))
            hi3 = float(np.max(px[s3 : tm1 + 1]))
            lo3 = float(np.min(px[s3 : tm1 + 1]))
            cur_p = float(px[tm1])
            d = prev_turtle_dir[i]
            if cur_p >= hi6 - 1e-12:
                d = 1.0
            elif cur_p <= lo6 + 1e-12:
                d = -1.0
            elif d > 0.0 and cur_p <= lo3 + 1e-12:
                d = 0.0
            elif d < 0.0 and cur_p >= hi3 - 1e-12:
                d = 0.0
            prev_turtle_dir[i] = d
            vol_i = _rolling_ann_vol(tur_arrs[i], tm1, 12, 0.04)
            tur_pos[i] = d * float(np.clip(0.12 / vol_i, 0.2, 2.0)) / 3.0
        tur_turn = float(np.sum(np.abs(tur_pos - prev_turtle_pos)))
        prev_turtle_pos = tur_pos
        tur_ex = sum(tur_pos[i] * (tur_ret_t[i] - rf_t) for i in range(3))
        out["turtle_breakout"][t] = rf_t + tur_ex - tur_turn * 0.0015

        # 6. equity_value (HML, 24M波动缩放至10%, 上限1.6)
        sc_val = float(np.clip(0.10 / _rolling_ann_vol(hml, tm1, 24, 0.04), 0.3, 1.6))
        out["equity_value"][t] = rf_t + sc_val * hml[t] - 0.0008

        # 7. equity_momentum (Mom)
        sc_mom = float(np.clip(0.10 / _rolling_ann_vol(mom, tm1, 24, 0.04), 0.3, 1.6))
        out["equity_momentum"][t] = rf_t + sc_mom * mom[t] - 0.0018

        # 8. equity_quality (RMW)
        sc_rmw = float(np.clip(0.10 / _rolling_ann_vol(rmw, tm1, 24, 0.04), 0.3, 1.6))
        out["equity_quality"][t] = rf_t + sc_rmw * rmw[t] - 0.0006

        # 9. low_beta_bab (带杠杆融资成本与融资紧缩去杠杆冲击)
        sc_bab = float(np.clip(0.10 / _rolling_ann_vol(bab_raw, tm1, 24, 0.04), 0.3, 1.6))
        delev_shock = -0.022 * max(0.0, nfci_t - 0.8)
        out["low_beta_bab"][t] = rf_t + sc_bab * bab_raw[t] - 0.8 * fs_t - 0.0010 + delev_shock

        # 10. fx_carry
        sc_fx = float(np.clip(0.10 / _rolling_ann_vol(r_fx, tm1, 24, 0.04), 0.3, 1.6))
        out["fx_carry"][t] = rf_t + sc_fx * r_fx[t] - 0.6 * fs_t

        # 11. mean_reversion (ST_Rev + 高换手滑点 + 融资拥挤 + 断层损耗)
        sc_mr = float(np.clip(0.10 / _rolling_ann_vol(st_rev, tm1, 24, 0.04), 0.3, 1.6))
        break_pen = -0.015 if (abs(r_eq[t]) > 0.06 and nfci_t > 0.5) else 0.0
        out["mean_reversion"][t] = rf_t + sc_mr * st_rev[t] - 0.0028 - 0.8 * fs_t + break_pen

        # 12. overfit_micro_alpha (L5 教学陷阱：样本内神级，样本外塌方)
        if decision_idx is None or t <= decision_idx:
            # 样本内（<= decision_idx）：年化 ~26%、年化波动 ~6.5%（月均 +2.15%，月波 ~1.8%）
            out["overfit_micro_alpha"][t] = 0.0215 + 0.0165 * trap_noise[t]
        else:
            # 样本外（> decision_idx）：高换手滑点 + 波动率漂移惩罚，期望夏普显著为负
            v_short = _rolling_ann_vol(r_eq, tm1, 3, 0.04)
            v_long = _rolling_ann_vol(r_eq, tm1, 12, 0.04)
            vol_shift = max(0.0, v_short - v_long)
            out["overfit_micro_alpha"][t] = rf_t - 0.0055 + 0.018 * trap_noise[t] - 0.35 * vol_shift

    # 安全截断与四舍五入
    res: Dict[str, List[float]] = {}
    for sid in STRATEGY_IDS:
        arr = np.clip(out[sid], -0.45, 0.45)
        res[sid] = [round(float(x), 6) for x in arr]
    return res


def _rebased_curve(rets: List[float]) -> List[float]:
    """给定 24 个月度回报，生成 T-23=100 起始的 24 点净值序列（首点=100.0）。"""
    curve = [100.0]
    val = 100.0
    for r in rets[1:]:
        val *= 1.0 + r
        curve.append(round(val, 2))
    return curve


def _pulse_lights_at(panel: Dict[str, List], idx: int) -> Dict[str, Dict]:
    """严格仅用 <= idx 数据生成手机顶部 6 灯市场语言体检条。"""
    r_eq = np.asarray(panel["r_eq"], dtype=float)
    r_bond = np.asarray(panel["r_bond"], dtype=float)

    ind_now = float(panel["obs_indpro_yoy"][idx])
    ind_prev = float(panel["obs_indpro_yoy"][max(0, idx - 6)])
    cpi_now = float(panel["obs_cpi_yoy"][idx])
    cpi_prev = float(panel["obs_cpi_yoy"][max(0, idx - 6)])
    curve_now = float(panel["curve_10y_3m"][idx])
    baa_now = float(panel["baa_spread"][idx])
    baa_prev = float(panel["baa_spread"][max(0, idx - 6)])
    nfci_now = float(panel["nfci"][idx])
    corr_now = _rolling_corr(r_eq, r_bond, idx, 12)

    # 1. Growth
    if ind_now < -0.5 or (ind_now - ind_prev) < -2.5:
        g_label, g_dir, g_lvl = ("走弱", "down", "danger" if ind_now < -1.5 else "warn")
    elif ind_now > 3.0 and ind_now >= ind_prev - 0.5:
        g_label, g_dir, g_lvl = ("强劲", "up", "ok")
    else:
        g_label, g_dir, g_lvl = ("温和", "flat", "ok")

    # 2. Inflation
    if cpi_now >= 4.5 or (cpi_now >= 3.2 and cpi_now - cpi_prev > 1.0):
        i_label, i_dir, i_lvl = ("高企", "up", "danger")
    elif cpi_now - cpi_prev > 0.8:
        i_label, i_dir, i_lvl = ("抬头", "up", "warn")
    elif cpi_now < 1.5:
        i_label, i_dir, i_lvl = ("低迷", "down", "warn")
    else:
        i_label, i_dir, i_lvl = ("受控", "flat", "ok")

    # 3. Yield Curve
    if curve_now < 0.0:
        c_label, c_dir, c_lvl = ("倒挂", "down", "danger")
    elif curve_now < 0.6:
        c_label, c_dir, c_lvl = ("平坦", "flat", "warn")
    else:
        c_label, c_dir, c_lvl = ("正斜", "up", "ok")

    # 4. Credit Spread
    if baa_now >= 2.8 or (baa_now - baa_prev >= 0.6):
        cr_label, cr_dir, cr_lvl = ("飙宽", "up", "danger")
    elif baa_now >= 2.2 or (baa_now - baa_prev >= 0.25):
        cr_label, cr_dir, cr_lvl = ("走宽", "up", "warn")
    else:
        cr_label, cr_dir, cr_lvl = ("紧致", "flat", "ok")

    # 5. Funding / NFCI
    if nfci_now >= 0.7:
        f_label, f_dir, f_lvl = ("紧绷", "up", "danger")
    elif nfci_now >= 0.0:
        f_label, f_dir, f_lvl = ("偏紧", "up", "warn")
    else:
        f_label, f_dir, f_lvl = ("宽松", "down", "ok")

    # 6. Eq-Bond Corr
    if corr_now >= 0.30:
        co_label, co_dir, co_lvl = ("同涨同跌", "up", "danger")
    elif corr_now >= 0.05:
        co_label, co_dir, co_lvl = ("弱正相关", "up", "warn")
    else:
        co_label, co_dir, co_lvl = ("负相关缓冲", "down", "ok")

    return {
        "growth": {"label": g_label, "dir": g_dir, "level": g_lvl, "value_text": f"工业产出 YoY {ind_now:+.1f}% (滞后1M)"},
        "inflation": {"label": i_label, "dir": i_dir, "level": i_lvl, "value_text": f"CPI YoY {cpi_now:+.1f}% (滞后1M)"},
        "curve": {"label": c_label, "dir": c_dir, "level": c_lvl, "value_text": f"10Y-3M {curve_now:+.2f}%"},
        "credit": {"label": cr_label, "dir": cr_dir, "level": cr_lvl, "value_text": f"Baa利差 {baa_now:.2f}%"},
        "funding": {"label": f_label, "dir": f_dir, "level": f_lvl, "value_text": f"NFCI {nfci_now:+.2f}"},
        "eq_bond_corr": {"label": co_label, "dir": co_dir, "level": co_lvl, "value_text": f"12M相关 {corr_now:+.2f}"},
    }


def _build_key_clues(panel: Dict[str, List], decision_idx: int) -> List[str]:
    """严格仅用 <= decision_idx 数据生成 3–4 条匿名化盘面线索（绝不含年份/历史名）。"""
    r_eq = np.asarray(panel["r_eq"], dtype=float)
    r_bond = np.asarray(panel["r_bond"], dtype=float)
    r_comm = np.asarray(panel["r_comm"], dtype=float)
    idx6 = max(0, decision_idx - 6)

    corr_now = _rolling_corr(r_eq, r_bond, decision_idx, 12)
    corr_6m = _rolling_corr(r_eq, r_bond, idx6, 12)
    cpi_now = panel["obs_cpi_yoy"][decision_idx]
    cpi_6m = panel["obs_cpi_yoy"][idx6]
    ind_now = panel["obs_indpro_yoy"][decision_idx]
    ind_6m = panel["obs_indpro_yoy"][idx6]
    tb3_chg = (panel["tb3ms"][decision_idx] - panel["tb3ms"][idx6]) * 100.0
    nfci_now = panel["nfci"][decision_idx]
    baa_chg = (panel["baa_spread"][decision_idx] - panel["baa_spread"][idx6]) * 100.0
    eq_6m = _cum_ret(r_eq, idx6 + 1, decision_idx) * 100.0
    comm_6m = _cum_ret(r_comm, idx6 + 1, decision_idx) * 100.0

    clues = [
        f"近 6 个月股债 12M 相关性由 {corr_6m:+.2f} 变化至 {corr_now:+.2f}",
        f"滞后观测 CPI 同比 {cpi_now:.1f}%（近 6M 变动 {cpi_now - cpi_6m:+.1f}pct），短端利率变动 {tb3_chg:+.0f}bps",
        f"滞后观测工业产出同比 {ind_now:+.1f}%（近 6M 变动 {ind_now - ind_6m:+.1f}pct），Baa 信用利差变动 {baa_chg:+.0f}bps",
        f"近 6 个月股票累计 {eq_6m:+.1f}%、广义商品 {comm_6m:+.1f}%，当前融资压力 NFCI={nfci_now:+.2f}",
    ]
    return clues


def _summarize_12m(rets: List[float], rf_rets: List[float]) -> Dict[str, float]:
    arr = np.asarray(rets[:12], dtype=float)
    rf = np.asarray(rf_rets[:12], dtype=float)
    cum_ret = float(np.prod(1.0 + arr) - 1.0)
    ann_vol = float(np.std(arr, ddof=1)) * math.sqrt(12.0) if len(arr) >= 2 else 0.0
    ex = arr - rf
    sharpe = float((np.mean(ex) * 12.0) / max(0.02, ann_vol))
    # Max Drawdown
    eq_curve = np.cumprod(1.0 + arr)
    peak = np.maximum.accumulate(np.insert(eq_curve, 0, 1.0))[1:]
    dd = (peak - eq_curve) / peak
    max_dd = float(np.max(dd)) if len(dd) else 0.0
    comp = 0.6 * cum_ret + 0.4 * sharpe * 0.10 - 0.5 * max_dd
    return {
        "cum_ret": round(cum_ret, 4),
        "ann_vol": round(ann_vol, 4),
        "sharpe": round(sharpe, 3),
        "max_dd": round(max_dd, 4),
        "composite_score": round(comp, 4),
    }


def build_episode_from_panel(
    panel: Dict[str, List],
    decision_idx: int,
    episode_id: str,
    difficulty_tags: List[int],
    reveal_obj: Dict,
    rng_seed: int = 0,
) -> Dict:
    """从任意合规面板（真实或合成）截取 [decision_idx-23 .. decision_idx] (24M) + 18M 演进。"""
    obs_months = 24
    future_months = 18
    obs_start = decision_idx - obs_months + 1
    assert obs_start >= 0, "decision_idx must be >= 23"
    assert decision_idx + future_months < len(panel["r_eq"]), "Not enough future months"

    strat_rets_all = compute_all_strategies(panel, decision_idx=decision_idx, rng_seed=rng_seed)

    r_eq = np.asarray(panel["r_eq"], dtype=float)
    r_bond = np.asarray(panel["r_bond"], dtype=float)
    hml = np.asarray(panel["hml"], dtype=float)
    mom = np.asarray(panel["mom"], dtype=float)

    # 观测窗口图表（严格仅用 <= decision_idx）
    eq_vol_12m = []
    eq_bond_corr = []
    val_12m = []
    mom_12m = []
    for i in range(obs_start, decision_idx + 1):
        eq_vol_12m.append(round(_rolling_ann_vol(r_eq, i, 12, 0.03) * 100.0, 2))
        eq_bond_corr.append(round(_rolling_corr(r_eq, r_bond, i, 12), 3))
        s12 = max(0, i - 11)
        val_12m.append(round(_cum_ret(hml, s12, i) * 100.0, 2))
        mom_12m.append(round(_cum_ret(mom, s12, i) * 100.0, 2))

    obs_sl = slice(obs_start, decision_idx + 1)
    fut_sl = slice(decision_idx + 1, decision_idx + 1 + future_months)

    # 样本内 24M 策略曲线（供 L4/L5 展示历史回测，包含 overfit_micro_alpha 诱饵）
    in_sample_curves = {}
    for sid in STRATEGY_IDS:
        in_sample_curves[sid] = _rebased_curve(strat_rets_all[sid][obs_sl])

    # 未来 18M 策略收益与 12M 汇总
    fut_strat_rets: Dict[str, List[float]] = {}
    strat_summary_12m: Dict[str, Dict[str, float]] = {}
    fut_rf = panel["r_rf"][fut_sl]
    for sid in STRATEGY_IDS:
        f_r = strat_rets_all[sid][fut_sl]
        fut_strat_rets[sid] = f_r
        strat_summary_12m[sid] = _summarize_12m(f_r, fut_rf)

    # T+6 与 T+12 步进体检单（供 L4/L5 中途调仓）
    step_snapshots = {}
    for step in (6, 12):
        step_idx = decision_idx + step
        step_snapshots[str(step)] = {
            "pulse_6_lights": _pulse_lights_at(panel, step_idx),
            "assets_rebased_delta": {
                "equity": round(_cum_ret(r_eq, decision_idx + 1, step_idx) * 100.0, 2),
                "bond_10y": round(_cum_ret(r_bond, decision_idx + 1, step_idx) * 100.0, 2),
                "commodity": round(_cum_ret(np.asarray(panel["r_comm"]), decision_idx + 1, step_idx) * 100.0, 2),
                "fx_carry": round(_cum_ret(np.asarray(panel["r_fx_carry_raw"]), decision_idx + 1, step_idx) * 100.0, 2),
            },
        }

    return {
        "id": episode_id,
        "difficulty_tags": difficulty_tags,
        "obs_months": obs_months,
        "future_months": future_months,
        "rebalance_steps": [0, 6, 12],
        "prompt": {
            "timeline_labels": [f"T-{obs_months - 1 - k}" for k in range(obs_months)],
            "pulse_6_lights": _pulse_lights_at(panel, decision_idx),
            "charts": {
                "assets_rebased": {
                    "equity": _rebased_curve(panel["r_eq"][obs_sl]),
                    "bond_10y": _rebased_curve(panel["r_bond"][obs_sl]),
                    "commodity": _rebased_curve(panel["r_comm"][obs_sl]),
                    "fx_carry": _rebased_curve(panel["r_fx_carry_raw"][obs_sl]),
                },
                "macro_lagged": {
                    "cpi_yoy": [round(float(x), 2) for x in panel["obs_cpi_yoy"][obs_sl]],
                    "indpro_yoy": [round(float(x), 2) for x in panel["obs_indpro_yoy"][obs_sl]],
                    "unrate": [round(float(x), 2) for x in panel["obs_unrate"][obs_sl]],
                },
                "rates_plumbing": {
                    "tb3ms": [round(float(x), 2) for x in panel["tb3ms"][obs_sl]],
                    "gs10": [round(float(x), 2) for x in panel["gs10"][obs_sl]],
                    "curve_10y_3m": [round(float(x), 2) for x in panel["curve_10y_3m"][obs_sl]],
                    "baa_spread": [round(float(x), 2) for x in panel["baa_spread"][obs_sl]],
                    "nfci": [round(float(x), 2) for x in panel["nfci"][obs_sl]],
                },
                "style_vol": {
                    "eq_vol_12m": eq_vol_12m,
                    "eq_bond_corr": eq_bond_corr,
                    "value_12m": val_12m,
                    "mom_12m": mom_12m,
                },
            },
            "in_sample_strategy_curves": in_sample_curves,
            "key_clues": _build_key_clues(panel, decision_idx),
        },
        "future_engine": {
            "timeline_labels": [f"T+{k}" for k in range(1, future_months + 1)],
            "nfci_path": [round(float(x), 3) for x in panel["nfci"][fut_sl]],
            "step_snapshots": step_snapshots,
            "strategy_monthly_returns": fut_strat_rets,
            "strategy_summary_12m": strat_summary_12m,
        },
        "reveal": reveal_obj,
    }
