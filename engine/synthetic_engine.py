"""WP-03: 6-Regime 参数化隐马尔可夫合成市场引擎。

生成 100 个确定性种子合成病例切片，通过与真实数据完全相同的 strategies.py 计算 12 策略收益。
输出: data/processed/synthetic_episodes.json
"""

import json
import math
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

from metadata import REGIME_IDS, REGIMES_META, STRATEGIES_META
from strategies import build_episode_from_panel, classify_t0_observable_regime

STRAT_CN_MAP = {s["id"]: s["short_name"] for s in STRATEGIES_META}

ROOT = Path(__file__).resolve().parent.parent
PROC_DIR = ROOT / "data" / "processed"
PROC_DIR.mkdir(parents=True, exist_ok=True)

REGIME_NAME_MAP = {r["id"]: r["name"] for r in REGIMES_META}

# 8 维基础回报顺序: [r_eq, r_bond, r_comm, r_fx_carry, hml, mom, rmw, st_rev]
# 月度均值 mu（小数）与月度标准差 sigma（小数）
REGIME_PARAMS: Dict[str, Dict] = {
    "goldilocks": {
        "mu": [0.0125, 0.0045, 0.0030, 0.0065, -0.0010, 0.0055, 0.0025, 0.0015],
        "sig": [0.032, 0.017, 0.042, 0.019, 0.022, 0.028, 0.018, 0.022],
        "corr_eq_bond": -0.35,
        "corr_eq_comm": 0.15,
        "corr_eq_fx": 0.35,
        "df": None,
        "macro_target": {"cpi": 2.2, "ind": 3.4, "unr": 4.2, "tb3": 2.4, "gs10": 3.8, "baa": 1.75, "nfci": -0.45},
        "bab_alpha": 0.0055,
    },
    "reflation": {
        "mu": [0.0110, -0.0035, 0.0165, 0.0060, 0.0065, 0.0050, -0.0025, 0.0010],
        "sig": [0.038, 0.021, 0.055, 0.024, 0.026, 0.032, 0.021, 0.025],
        "corr_eq_bond": -0.10,
        "corr_eq_comm": 0.40,
        "corr_eq_fx": 0.30,
        "df": None,
        "macro_target": {"cpi": 3.8, "ind": 5.2, "unr": 4.5, "tb3": 3.2, "gs10": 4.7, "baa": 1.85, "nfci": -0.25},
        "bab_alpha": 0.0020,
    },
    "stagflation": {
        "mu": [-0.0115, -0.0095, 0.0145, -0.0020, 0.0075, 0.0040, 0.0035, -0.0020],
        "sig": [0.048, 0.028, 0.062, 0.028, 0.030, 0.036, 0.022, 0.028],
        "corr_eq_bond": 0.54,
        "corr_eq_comm": -0.15,
        "corr_eq_fx": 0.25,
        "df": None,
        "macro_target": {"cpi": 7.2, "ind": -1.2, "unr": 5.8, "tb3": 6.2, "gs10": 5.7, "baa": 2.75, "nfci": 0.45},
        "bab_alpha": -0.0025,
    },
    "deflation_bust": {
        "mu": [-0.0210, 0.0135, -0.0190, -0.0085, -0.0045, -0.0035, 0.0075, -0.0015],
        "sig": [0.056, 0.026, 0.064, 0.032, 0.032, 0.045, 0.023, 0.032],
        "corr_eq_bond": -0.56,
        "corr_eq_comm": 0.42,
        "corr_eq_fx": 0.48,
        "df": 5,
        "macro_target": {"cpi": 1.1, "ind": -4.5, "unr": 7.6, "tb3": 1.5, "gs10": 2.9, "baa": 3.35, "nfci": 0.65},
        "bab_alpha": -0.0010,
    },
    "liquidity_crunch": {
        "mu": [-0.0245, 0.0020, -0.0220, -0.0165, -0.0055, -0.0050, 0.0065, -0.0095],
        "sig": [0.064, 0.032, 0.072, 0.040, 0.036, 0.050, 0.025, 0.038],
        "corr_eq_bond": -0.15,
        "corr_eq_comm": 0.52,
        "corr_eq_fx": 0.62,
        "df": 5,
        "macro_target": {"cpi": 2.0, "ind": -3.8, "unr": 7.2, "tb3": 2.6, "gs10": 3.1, "baa": 3.85, "nfci": 1.75},
        "bab_alpha": -0.0110,
    },
    "choppy_range": {
        "mu": [0.0015, 0.0010, -0.0010, 0.0025, 0.0010, -0.0030, 0.0030, 0.0085],
        "sig": [0.041, 0.020, 0.048, 0.021, 0.024, 0.030, 0.018, 0.024],
        "corr_eq_bond": -0.10,
        "corr_eq_comm": 0.15,
        "corr_eq_fx": 0.20,
        "df": None,
        "macro_target": {"cpi": 2.6, "ind": 1.1, "unr": 5.0, "tb3": 2.8, "gs10": 3.5, "baa": 2.15, "nfci": 0.05},
        "bab_alpha": 0.0035,
    },
}

# 合理的前导 -> 目标转折路径（模拟真实世界转折潜伏期）
PRECURSOR_MAP: Dict[str, List[str]] = {
    "goldilocks": ["choppy_range", "deflation_bust", "reflation"],
    "reflation": ["goldilocks", "deflation_bust", "choppy_range"],
    "stagflation": ["reflation", "goldilocks", "choppy_range"],
    "deflation_bust": ["reflation", "stagflation", "goldilocks"],
    "liquidity_crunch": ["stagflation", "reflation", "goldilocks"],
    "choppy_range": ["goldilocks", "reflation", "stagflation"],
}


def _build_psd_cholesky(regime: str) -> np.ndarray:
    p = REGIME_PARAMS[regime]
    c = np.eye(8, dtype=float)
    # 0:eq, 1:bond, 2:comm, 3:fx, 4:hml, 5:mom, 6:rmw, 7:st_rev
    c[0, 1] = c[1, 0] = p["corr_eq_bond"]
    c[0, 2] = c[2, 0] = p["corr_eq_comm"]
    c[0, 3] = c[3, 0] = p["corr_eq_fx"]
    c[0, 6] = c[6, 0] = -0.25  # 质量因子偏防御
    c[4, 5] = c[5, 4] = -0.35  # 价值与动量经典负相关
    c[2, 3] = c[3, 2] = 0.25 if regime != "stagflation" else 0.05
    if regime == "liquidity_crunch":
        c[3, 7] = c[7, 3] = 0.45  # 流动性挤兑下 Carry 与短期反转共振下跌

    # 半正定特征值截断兜底
    eigvals, eigvecs = np.linalg.eigh(c)
    eigvals = np.maximum(eigvals, 1e-4)
    c_psd = eigvecs @ np.diag(eigvals) @ eigvecs.T
    d_inv = np.diag(1.0 / np.sqrt(np.diag(c_psd)))
    c_norm = d_inv @ c_psd @ d_inv
    return np.linalg.cholesky(c_norm)


CHOLESKY_CACHE = {r: _build_psd_cholesky(r) for r in REGIME_IDS}


def _sample_regime_vector(regime: str, rng: np.random.Generator) -> np.ndarray:
    p = REGIME_PARAMS[regime]
    z = rng.standard_normal(8)
    corr_z = CHOLESKY_CACHE[regime] @ z
    if p["df"] is not None:
        df = float(p["df"])
        scale = math.sqrt((df - 2.0) / rng.chisquare(df))
        corr_z = corr_z * scale
    vec = np.asarray(p["mu"], dtype=float) + np.asarray(p["sig"], dtype=float) * corr_z
    return np.clip(vec, -0.28, 0.28)


def simulate_synthetic_panel(
    target_regime: str,
    seed: int,
    is_transition: bool,
    obs_noise_level: float = 0.18,
) -> Tuple[Dict[str, List], Dict]:
    """生成 54 个月合成面板（decision_idx=35：12M热身 + 24M观测 + 18M未来）。"""
    rng = np.random.default_rng(seed)
    n_total = 54
    decision_idx = 35

    if is_transition:
        pre_choices = PRECURSOR_MAP[target_regime]
        start_regime = str(pre_choices[int(rng.integers(0, len(pre_choices)))])
        # t=0..29 处于前导体制，t=30..35 进入潜伏过渡（提前发出滞后/领先预警信号），t=36..53 主导目标体制
        z_path = [start_regime] * 30 + [target_regime] * 24
        # 30% 概率在最后 6 个月发生次级切换，增加真实感
        if rng.random() < 0.30:
            alt = str(REGIME_IDS[int(rng.integers(0, len(REGIME_IDS)))])
            z_path[48:] = [alt] * 6
            future_path_summary = [target_regime, alt]
        else:
            future_path_summary = [target_regime]
    else:
        start_regime = target_regime
        z_path = [target_regime] * n_total
        future_path_summary = [target_regime]

    # 初始化宏观状态（AR(1) 向各月体制目标收敛）
    init_m = REGIME_PARAMS[z_path[0]]["macro_target"]
    state = dict(init_m)

    panel: Dict[str, List] = {
        "months": [f"SYN-{i:02d}" for i in range(n_total)],
        "r_eq": [], "r_bond": [], "r_comm": [], "r_rf": [], "r_fx_carry_raw": [],
        "funding_spread_m": [],
        "mkt_rf": [], "smb": [], "hml": [], "rmw": [], "cma": [], "mom": [], "st_rev": [],
        "beta_low": [], "beta_high": [],
        "tb3ms": [], "fedfunds": [], "gs10": [], "curve_10y_3m": [], "baa_spread": [], "nfci": [],
        "raw_cpi_yoy": [], "raw_indpro_yoy": [], "raw_unrate": [],
        "obs_cpi_yoy": [], "obs_indpro_yoy": [], "obs_unrate": [],
    }

    prev_raw_cpi = state["cpi"]
    prev_raw_ind = state["ind"]
    prev_raw_unr = state["unr"]

    for t in range(n_total):
        reg = z_path[t]
        p = REGIME_PARAMS[reg]
        tgt = p["macro_target"]

        # 宏观 AR(1) 演化（潜伏期与危机期提速，保证信号可辨识）
        phi = 0.72 if reg in ("liquidity_crunch", "stagflation", "deflation_bust") else 0.80
        state["cpi"] = float(np.clip(phi * state["cpi"] + (1 - phi) * tgt["cpi"] + rng.normal(0, 0.25), -1.0, 14.0))
        state["ind"] = float(np.clip(phi * state["ind"] + (1 - phi) * tgt["ind"] + rng.normal(0, 0.55), -12.0, 12.0))
        state["unr"] = float(np.clip(0.88 * state["unr"] + 0.12 * tgt["unr"] + rng.normal(0, 0.15), 2.8, 12.5))
        state["tb3"] = float(np.clip(0.82 * state["tb3"] + 0.18 * tgt["tb3"] + rng.normal(0, 0.12), 0.05, 14.0))
        state["gs10"] = float(np.clip(0.84 * state["gs10"] + 0.16 * tgt["gs10"] + rng.normal(0, 0.15), 0.5, 14.5))
        state["baa"] = float(np.clip(0.76 * state["baa"] + 0.24 * tgt["baa"] + rng.normal(0, 0.12), 1.1, 6.0))
        state["nfci"] = float(np.clip(0.68 * state["nfci"] + 0.32 * tgt["nfci"] + rng.normal(0, 0.14), -0.9, 3.5))

        vec = _sample_regime_vector(reg, rng)
        r_eq_v, r_bond_v, r_comm_v, r_fx_v, hml_v, mom_v, rmw_v, strev_v = [float(x) for x in vec]

        # 无方向震荡期注入负自相关（均值回归 / Whipsaw 特征）
        if reg == "choppy_range" and t > 0:
            r_eq_v = float(np.clip(r_eq_v - 0.32 * panel["r_eq"][-1], -0.22, 0.22))
            r_comm_v = float(np.clip(r_comm_v - 0.28 * panel["r_comm"][-1], -0.25, 0.25))

        r_rf_v = state["tb3"] / 1200.0
        stress = max(0.0, state["nfci"])
        fspread_v = (0.003 + 0.018 * stress + 0.012 * stress * stress) / 12.0

        # 构造与真实机制一致的 low/high Beta 组合回报
        eq_ex = r_eq_v - r_rf_v
        bab_a = p["bab_alpha"]
        b_low_v = r_rf_v + 0.65 * eq_ex + bab_a + float(rng.normal(0, 0.011))
        b_high_v = r_rf_v + 1.38 * eq_ex - 0.5 * bab_a + float(rng.normal(0, 0.018))

        # 严格 +1M 宏观滞后 + 轻度观测噪音（仅作用于观测列）
        obs_cpi = prev_raw_cpi + float(rng.normal(0, obs_noise_level * 0.4))
        obs_ind = prev_raw_ind + float(rng.normal(0, obs_noise_level * 0.8))
        obs_unr = max(2.5, prev_raw_unr + float(rng.normal(0, obs_noise_level * 0.2)))

        prev_raw_cpi, prev_raw_ind, prev_raw_unr = state["cpi"], state["ind"], state["unr"]

        panel["r_eq"].append(round(r_eq_v, 6))
        panel["r_bond"].append(round(r_bond_v, 6))
        panel["r_comm"].append(round(r_comm_v, 6))
        panel["r_rf"].append(round(r_rf_v, 6))
        panel["r_fx_carry_raw"].append(round(r_fx_v, 6))
        panel["funding_spread_m"].append(round(fspread_v, 6))

        panel["mkt_rf"].append(round(eq_ex, 6))
        panel["smb"].append(round(float(rng.normal(0, 0.025)), 6))
        panel["hml"].append(round(hml_v, 6))
        panel["rmw"].append(round(rmw_v, 6))
        panel["cma"].append(round(0.4 * hml_v + float(rng.normal(0, 0.015)), 6))
        panel["mom"].append(round(mom_v, 6))
        panel["st_rev"].append(round(strev_v, 6))
        panel["beta_low"].append(round(b_low_v, 6))
        panel["beta_high"].append(round(b_high_v, 6))

        panel["tb3ms"].append(round(state["tb3"], 4))
        panel["fedfunds"].append(round(state["tb3"] + 0.15, 4))
        panel["gs10"].append(round(state["gs10"], 4))
        panel["curve_10y_3m"].append(round(state["gs10"] - state["tb3"], 4))
        panel["baa_spread"].append(round(state["baa"], 4))
        panel["nfci"].append(round(state["nfci"], 4))

        panel["raw_cpi_yoy"].append(round(state["cpi"], 4))
        panel["raw_indpro_yoy"].append(round(state["ind"], 4))
        panel["raw_unrate"].append(round(state["unr"], 4))

        panel["obs_cpi_yoy"].append(round(obs_cpi, 4))
        panel["obs_indpro_yoy"].append(round(obs_ind, 4))
        panel["obs_unrate"].append(round(obs_unr, 4))

    syn_params = {
        "seed": seed,
        "start_regime": start_regime,
        "future_regime_path": future_path_summary,
        "is_transition": is_transition,
        "obs_noise_level": round(obs_noise_level, 2),
    }
    return panel, syn_params


def build_synthetic_decode(target_regime: str, syn_params: Dict, strat_summary: Dict) -> List[str]:
    ranked = sorted(
        [(k, v["composite_score"], v["cum_ret"]) for k, v in strat_summary.items() if k != "overfit_micro_alpha"],
        key=lambda x: x[1],
        reverse=True,
    )
    top0 = STRAT_CN_MAP.get(ranked[0][0], ranked[0][0])
    top1 = STRAT_CN_MAP.get(ranked[1][0], ranked[1][0])
    bot0 = STRAT_CN_MAP.get(ranked[-1][0], ranked[-1][0])
    top_str = f"{top0} ({ranked[0][2]*100:+.1f}%) 与 {top1} ({ranked[1][2]*100:+.1f}%)"
    bot_str = f"{bot0} ({ranked[-1][2]*100:+.1f}%)"
    start_cn = REGIME_NAME_MAP[syn_params["start_regime"]]
    target_cn = REGIME_NAME_MAP[target_regime]
    if syn_params["is_transition"]:
        line1 = f"本题为转折潜伏型合成推演：前段处于【{start_cn}】，决策点前 6M 市场语言开始转向，随后进入【{target_cn}】。"
    else:
        line1 = f"本题为持续延续型合成推演：整体保持在【{target_cn}】体制结构中运行。"
    return [
        line1,
        f"样本外 12M 综合领先策略：{top_str}。",
        f"样本外最容易踩雷的策略：{bot_str}（请核对其融资杠杆、股债相关性或震荡磨损死穴）。",
    ]


def main() -> int:
    # 均衡分配 100 道合成题，补强真实历史里相对偏少的 deflation_bust 与 choppy_range
    quota = {
        "goldilocks": 14,
        "reflation": 14,
        "stagflation": 16,
        "deflation_bust": 20,
        "liquidity_crunch": 16,
        "choppy_range": 20,
    }
    episodes = []
    seq = 0
    for regime in REGIME_IDS:
        count = quota[regime]
        for k in range(count):
            seq += 1
            seed = 50000 + seq * 37
            is_trans = (k % 100) < int(round(count * 0.55))
            noise = 0.15 if k < count // 2 else 0.30
            panel, syn_params = simulate_synthetic_panel(regime, seed, is_trans, obs_noise_level=noise)

            start_cn = REGIME_NAME_MAP[syn_params["start_regime"]]
            target_cn = REGIME_NAME_MAP[regime]
            title = f"合成推演：{start_cn} → {target_cn}" if is_trans else f"合成推演：{target_cn}体制压力测试"
            t0_obs_regime = classify_t0_observable_regime(panel, 35)
            sec = [syn_params["future_regime_path"][1]] if len(syn_params["future_regime_path"]) > 1 else []
            is_surprise = (t0_obs_regime != regime) and (t0_obs_regime not in sec)
            if not is_trans and t0_obs_regime == regime:
                diff_tags = [1, 2, 3, 4, 5]
            elif not is_surprise:
                diff_tags = [2, 3, 4, 5]
            else:
                diff_tags = [3, 4, 5]

            reveal_obj = {
                "source": "synthetic",
                "true_period": None,
                "event_title": title,
                "dominant_regime": regime,
                "secondary_regimes": sec,
                "t0_observable_regime": t0_obs_regime,
                "is_surprise_shift": is_surprise,
                "synthetic_params": syn_params,
                "mechanism_decode": [],
            }
            ep = build_episode_from_panel(
                panel=panel,
                decision_idx=35,
                episode_id=f"syn_{seq:04d}",
                difficulty_tags=diff_tags,
                reveal_obj=reveal_obj,
                rng_seed=seed + 7,
            )
            ep["reveal"]["mechanism_decode"] = build_synthetic_decode(
                regime, syn_params, ep["future_engine"]["strategy_summary_12m"]
            )
            episodes.append(ep)

    out_path = PROC_DIR / "synthetic_episodes.json"
    out_path.write_text(json.dumps(episodes, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Saved {out_path}: {len(episodes)} synthetic episodes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
