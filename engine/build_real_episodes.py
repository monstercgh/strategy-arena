"""WP-02: 从 real_monthly_panel.json 提取 95-105 个跨年代真实历史病例切片。

输出: data/processed/real_episodes.json
"""

import json
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

from metadata import STRATEGIES_META
from strategies import build_episode_from_panel, classify_t0_observable_regime

STRAT_CN_MAP: Dict[str, str] = {s["id"]: s["short_name"] for s in STRATEGIES_META}

ROOT = Path(__file__).resolve().parent.parent
PROC_DIR = ROOT / "data" / "processed"

# 16 个必选经典历史事件锚点（decision_ym -> 揭示信息）
HISTORICAL_ANCHORS: Dict[str, Dict] = {
    "1973-09": {
        "event_title": "第一次石油危机与 70 年代大滞胀爆发",
        "dominant_regime": "stagflation",
        "secondary_regimes": ["liquidity_crunch"],
        "difficulty_tags": [1, 2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：通胀失控叠加能源供给冲击，利率大幅上行且经济陷入衰退，股债相关性转正。",
            "为何趋势策略(TSMOM/海龟)与商品大胜：顺势做多大宗商品并做空股债，正凸性完整捕获宏观大趋势。",
            "为何 60/40 与全天候重挫：高通胀下长债无法对冲股票下跌，传统股债分散彻底失灵。",
        ],
    },
    "1979-09": {
        "event_title": "第二次石油危机与沃尔克暴力加息",
        "dominant_regime": "stagflation",
        "secondary_regimes": ["liquidity_crunch"],
        "difficulty_tags": [1, 2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：两位数通胀迫使美联储将短端利率推向历史极值，收益率曲线深度倒挂，融资条件急剧收紧。",
            "为何现金短债与趋势策略占优：高短端无风险利率本身提供丰厚护城河，趋势策略顺势做空长债获利。",
            "为何杠杆风险平价与低Beta受损：极高融资利率直接吞噬杠杆债券与低波多头的息差空间。",
        ],
    },
    "1981-08": {
        "event_title": "沃尔克高利率衰退与通胀见顶前夜",
        "dominant_regime": "deflation_bust",
        "secondary_regimes": ["liquidity_crunch"],
        "difficulty_tags": [2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：紧缩货币终于压垮工业产出与信用，失业率飙升但长债高票息开始提供罕见安全垫。",
            "为何质量防御与债券多头逐步接管：信用利差高位阶段高盈利质量企业抗冲击，随后衰退降息引爆债券大牛市。",
            "为何高杠杆套息与周期股承压：衰退初期信用与融资双重挤压。",
        ],
    },
    "1987-08": {
        "event_title": "1987 黑色星期一前夜与利率飙升冲击",
        "dominant_regime": "liquidity_crunch",
        "secondary_regimes": ["choppy_range"],
        "difficulty_tags": [3, 4, 5],
        "is_surprise_shift": True,
        "mechanism_decode": [
            "核心市场语言：美债收益率急剧攀升与股市估值极度背离，风险资产脆弱性急剧累积。",
            "为何防御质量与现金干粉抗跌：闪崩发生时跨资产流动性瞬间蒸发，无杠杆现金与防御因子免于强平。",
            "为何高 Beta 与套利策略受损：极端单月波动率跃升击穿所有短期风控模型。",
        ],
    },
    "1994-01": {
        "event_title": "1994 格林斯潘意外加息与债市大屠杀",
        "dominant_regime": "stagflation",
        "secondary_regimes": ["choppy_range"],
        "difficulty_tags": [3, 4, 5],
        "is_surprise_shift": True,
        "mechanism_decode": [
            "核心市场语言：经济过热苗头下央行突然连续加息，长端美债收益率年内飙升超 200bps，股债同步承压。",
            "为何杠杆债券配置(全天候)与 60/40 难受：债市暴跌直接打击风险平价的核心压舱石。",
            "为何短债现金与大宗商品趋势胜出：零久期避开利率杀伤，商品顺势走强。",
        ],
    },
    "1998-06": {
        "event_title": "1998 亚洲危机余波与 LTCM 融资挤兑",
        "dominant_regime": "liquidity_crunch",
        "secondary_regimes": ["deflation_bust"],
        "difficulty_tags": [3, 4, 5],
        "is_surprise_shift": True,
        "mechanism_decode": [
            "核心市场语言：新兴市场动荡蔓延至核心美元融资市场，信用利差跳涨、避险资金疯狂涌入美债。",
            "为何 FX Carry 与统计套利/低Beta惨烈回撤：高杠杆套利盘遭遇保证金追缴引发踩踏平仓（日元暴涨）。",
            "为何美债多头、质量防御与危机趋势胜出：避险资金推动利率下行，低杠杆防御资产逆势获益。",
        ],
    },
    "2000-03": {
        "event_title": "2000 科网泡沫破裂与价值风格史诗级逆袭",
        "dominant_regime": "deflation_bust",
        "secondary_regimes": ["stagflation"],
        "difficulty_tags": [2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：政策利率高位、曲线倒挂、成长股估值极度泡沫化且盈利质量分化达到顶峰。",
            "为何价值(HML)、质量(RMW)与趋势策略大胜：成长泡沫出清时价值因子迎来数年级别暴涨，美债在衰退中大涨对冲。",
            "为何纯权益多头与后期动量受损：高估值板块连续阴跌重创传统多头。",
        ],
    },
    "2007-06": {
        "event_title": "2007.08 量化地震与次贷危机序幕",
        "dominant_regime": "liquidity_crunch",
        "secondary_regimes": ["deflation_bust"],
        "difficulty_tags": [2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：曲线倒挂后信用利差与 NFCI 开始同步抬头，表层股市尚未大跌但货币市场管道已发紧。",
            "为何统计套利、低Beta(BAB)率先爆雷：同业高杠杆多空策略拥挤去杠杆引发 Quant Quake。",
            "为何现金、质量与跨资产趋势保护组合：提早降低融资依赖并在大宗/利率上顺势应对。",
        ],
    },
    "2008-08": {
        "event_title": "2008 雷曼时刻与全球流动性冻结",
        "dominant_regime": "liquidity_crunch",
        "secondary_regimes": ["deflation_bust"],
        "difficulty_tags": [1, 2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：NFCI 与 Baa 信用利差飙升至数十年极值，全球进入恐慌性去杠杆与美元荒。",
            "为何 TSMOM/海龟趋势与现金短债封神：全面做空股票与商品、做多美债，正凸性在系统性危机中大放异彩。",
            "为何 FX Carry、低Beta 与 60/40 重创：卖尾部保险的 Carry 与高杠杆套利在流动性黑洞中被瞬间吞噬。",
        ],
    },
    "2011-06": {
        "event_title": "2011 欧债危机与美债评级下调避险潮",
        "dominant_regime": "deflation_bust",
        "secondary_regimes": ["choppy_range"],
        "difficulty_tags": [2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：增长放缓叠加油价回落，信用利差走宽，股债保持深度负相关。",
            "为何全天候、质量防御与长债策略占优：通缩避险格局下美债大涨完美抵消股票回撤。",
            "为何高风险 FX Carry 与周期价值承压：风险偏好骤降打击高息货币与低估值周期股。",
        ],
    },
    "2013-04": {
        "event_title": "2013 缩减恐慌 Taper Tantrum",
        "dominant_regime": "reflation",
        "secondary_regimes": ["goldilocks"],
        "difficulty_tags": [2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：增长稳步复苏下美联储释放缩减购债信号，长端利率急跳但权益基本面依然强劲。",
            "为何权益动量、60/40 与顺周期因子胜出：股市盈利扩张消化了利率上行。",
            "为何高杠杆长债配置短期承压：债券久期突遭利率重估冲击。",
        ],
    },
    "2015-06": {
        "event_title": "2015–16 大宗商品崩盘与工业通缩震荡",
        "dominant_regime": "choppy_range",
        "secondary_regimes": ["deflation_bust"],
        "difficulty_tags": [2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：原油与广义商品腰斩、工业产出转负、高收益信用利差走宽，但美国消费仍支撑股市箱体震荡。",
            "为何质量防御与低波动相对稳健：避开能源与高负债垃圾债敞口。",
            "为何商品多头与纯趋势反复拉锯：股市宽幅箱体来回假突破，考验止损纪律。",
        ],
    },
    "2018-09": {
        "event_title": "2018 Q4 缩表紧缩与流动性急冻",
        "dominant_regime": "liquidity_crunch",
        "secondary_regimes": ["choppy_range"],
        "difficulty_tags": [3, 4, 5],
        "is_surprise_shift": True,
        "mechanism_decode": [
            "核心市场语言：美联储持续加息叠加缩表，收益率曲线趋平、NFCI 从低位快速上冲、几乎所有资产同步转跌。",
            "为何现金短债与质量防御抗跌：短端利率已抬升至 2%+，避险等待央行转向。",
            "为何趋势策略面临 V 型急反抽考验：Q4 暴跌后次年 Q1 央行鸽派转向暴力反弹，容易两头打脸。",
        ],
    },
    "2020-01": {
        "event_title": "2020.03 美元荒 Dash for Cash 与史诗级放水",
        "dominant_regime": "liquidity_crunch",
        "secondary_regimes": ["reflation"],
        "difficulty_tags": [4, 5],
        "is_surprise_shift": True,
        "mechanism_decode": [
            "核心市场语言：外生冲击瞬间引爆全球美元流动性挤兑，NFCI 飙升，连美债与黄金一度被同步抛售换现金。",
            "为何低Beta(BAB)、Carry 与杠杆全天候瞬间遭遇强平压力：高杠杆在波动率爆表时触发保证金红线。",
            "为何 L4/L5 中途调仓至关重要：危机初期靠现金/质量活下来，央行无限量 QE 后再切回风险资产。",
        ],
    },
    "2022-01": {
        "event_title": "2022 40年通胀冲击与股债双杀",
        "dominant_regime": "stagflation",
        "secondary_regimes": ["liquidity_crunch"],
        "difficulty_tags": [1, 2, 3, 4, 5],
        "mechanism_decode": [
            "核心市场语言：CPI 创 40 年新高迫使美联储暴力加息，股债滚动相关性翻正至 +0.5 以上，债券彻底丧失避险盾牌功能。",
            "为何 TSMOM/海龟趋势、价值与现金大胜：趋势策略做空美债+做多商品狂揽收益，价值因子受益高利率杀估值。",
            "为何 60/40 与全天候遭遇历史级回撤：股债双杀叠加短端融资利率飙升，直接击穿风险平价前提。",
        ],
    },
    "2024-06": {
        "event_title": "2024 日元加息与全球 Carry 踩踏",
        "dominant_regime": "choppy_range",
        "secondary_regimes": ["liquidity_crunch"],
        "difficulty_tags": [3, 4, 5],
        "is_surprise_shift": True,
        "mechanism_decode": [
            "核心市场语言：美日政策利差见顶收窄叠加前期拥挤度极高，日元突然暴力升值引爆套息平仓链条。",
            "为何 FX Carry 遭遇剧烈短期回撤：典型负凸性策略在政策预期反转时的电梯式下跌。",
            "为何分散配置与质量防御缓冲波动：避免单一拥挤因子暴露。",
        ],
    },
}


def classify_future_regime(panel: Dict[str, List], decision_idx: int) -> Tuple[str, List[str]]:
    """根据未来 12M 实际宏观与跨资产表现，客观标注主导体制与次级体制（仅用于 reveal 标签）。"""
    sl = slice(decision_idx + 1, decision_idx + 13)
    r_eq = np.asarray(panel["r_eq"][sl], dtype=float)
    r_bond = np.asarray(panel["r_bond"][sl], dtype=float)
    r_comm = np.asarray(panel["r_comm"][sl], dtype=float)
    cpi = np.asarray(panel["raw_cpi_yoy"][sl], dtype=float)
    ind = np.asarray(panel["raw_indpro_yoy"][sl], dtype=float)
    nfci = np.asarray(panel["nfci"][sl], dtype=float)
    baa = np.asarray(panel["baa_spread"][sl], dtype=float)

    eq_cum = float(np.prod(1.0 + r_eq) - 1.0)
    bd_cum = float(np.prod(1.0 + r_bond) - 1.0)
    cm_cum = float(np.prod(1.0 + r_comm) - 1.0)
    max_nfci = float(np.max(nfci))
    mean_cpi = float(np.mean(cpi))
    mean_ind = float(np.mean(ind))
    max_baa = float(np.max(baa))
    corr = float(np.corrcoef(r_eq, r_bond)[0, 1]) if np.std(r_eq) > 1e-9 and np.std(r_bond) > 1e-9 else 0.0

    scores = {
        "liquidity_crunch": (2.5 if max_nfci > 0.7 else 0.0) + (1.5 if max_baa > 2.9 else 0.0) + (1.0 if eq_cum < -0.10 else 0.0),
        "stagflation": (2.0 if mean_cpi > 4.2 else 0.0) + (1.5 if (eq_cum < 0.02 and bd_cum < -0.02) else 0.0) + (1.2 if corr > 0.2 else 0.0) + (0.8 if cm_cum > 0.08 else 0.0),
        "deflation_bust": (2.0 if mean_ind < -0.5 else 0.0) + (1.5 if (eq_cum < -0.05 and bd_cum > 0.04) else 0.0) + (1.0 if corr < -0.2 else 0.0),
        "reflation": (1.8 if (mean_ind > 2.5 and mean_cpi > 2.6) else 0.0) + (1.5 if (eq_cum > 0.08 and cm_cum > 0.08) else 0.0) + (0.8 if bd_cum < 0.01 else 0.0),
        "goldilocks": (2.0 if (eq_cum > 0.10 and bd_cum > 0.0 and mean_cpi < 3.6 and max_nfci < 0.1) else 0.0) + (1.0 if mean_ind > 1.0 else 0.0),
        "choppy_range": (2.2 if (abs(eq_cum) < 0.09 and abs(bd_cum) < 0.06 and max_nfci < 0.4) else 0.5),
    }
    ordered = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    dom = ordered[0][0]
    sec = [ordered[1][0]] if ordered[1][1] >= 1.5 else []
    return dom, sec


def default_decode_for_regime(regime: str, strat_summary: Dict[str, Dict]) -> List[str]:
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
    regime_notes = {
        "goldilocks": "低通胀温和扩张区间：融资条件宽松、股债负相关稳健，配置型 Beta 与顺风因子占优，持现金踏空成本高。",
        "reflation": "再通胀扩张区间：增长与商品同步走强，顺周期价值与跨资产趋势占优，长端债券承压。",
        "stagflation": "滞胀与利率上行冲击：通胀粘性打破股债负相关，趋势跟踪与短债/价值相对抗打，股债多头双杀。",
        "deflation_bust": "通缩衰退避险：增长下滑与信用走宽打压风险资产，长债避险、质量防御与危机趋势胜出。",
        "liquidity_crunch": "融资流动性紧缩：NFCI 与信用利差抬升触发高杠杆策略去化，现金干粉与低杠杆防御保命第一。",
        "choppy_range": "宽幅震荡拉锯：宏观方向不明、假突破频发，均值回归/质量相对稳健，趋势突破容易反复磨损。",
    }
    return [
        regime_notes[regime],
        f"未来 12 个月综合表现领先：{top_str}。",
        f"同期最易踩雷/回撤较深：{bot_str}，需关注其对应死穴与资金约束。",
    ]


def main() -> int:
    panel_path = PROC_DIR / "real_monthly_panel.json"
    panel = json.loads(panel_path.read_text(encoding="utf-8"))
    months: List[str] = panel["months"]
    month_to_idx = {m: i for i, m in enumerate(months)}

    max_decision_idx = len(months) - 19  # 保留 18M 未来演进
    min_decision_idx = 24  # 保留 24M 观测窗口

    selected_indices: List[int] = []
    used_set = set()

    # 1. 加入全部经典历史锚点
    for ym in HISTORICAL_ANCHORS:
        idx = month_to_idx.get(ym)
        if idx is not None and min_decision_idx <= idx <= max_decision_idx:
            selected_indices.append(idx)
            used_set.add(idx)

    # 2. 均匀抽样补充至 ~100 个切片（每 6 个月采样一个，避开与锚点距离 <= 2 个月的重复）
    for idx in range(min_decision_idx + 2, max_decision_idx + 1, 6):
        if any(abs(idx - u) <= 2 for u in used_set):
            continue
        selected_indices.append(idx)
        used_set.add(idx)

    selected_indices.sort()
    episodes = []
    regime_counts: Dict[str, int] = {}

    for seq_no, idx in enumerate(selected_indices, start=1):
        dec_ym = months[idx]
        start_ym = months[idx - 23]
        end_ym = months[idx + 18]
        true_period = f"{start_ym} ~ {end_ym} (决策点: {dec_ym})"

        t0_obs_regime = classify_t0_observable_regime(panel, idx)

        if dec_ym in HISTORICAL_ANCHORS:
            meta = HISTORICAL_ANCHORS[dec_ym]
            dom_regime = meta["dominant_regime"]
            sec_regimes = meta["secondary_regimes"]
            diff_tags = meta["difficulty_tags"]
            event_title = meta["event_title"]
            decode = meta["mechanism_decode"]
            is_surprise = bool(
                meta.get(
                    "is_surprise_shift",
                    t0_obs_regime != dom_regime and t0_obs_regime not in sec_regimes,
                )
            )
        else:
            dom_regime, sec_regimes = classify_future_regime(panel, idx)
            is_surprise = (t0_obs_regime != dom_regime) and (t0_obs_regime not in sec_regimes)
            # 严格按 T0 信号与未来体制的一致度分配难度标签，清洗 L1/L2 题池，剔除无征兆黑天鹅
            if t0_obs_regime == dom_regime:
                diff_tags = [1, 2, 3, 4, 5]
            elif not is_surprise:
                diff_tags = [2, 3, 4, 5]
            elif dom_regime in ("liquidity_crunch", "deflation_bust", "stagflation") and t0_obs_regime in ("goldilocks", "reflation", "choppy_range"):
                diff_tags = [4, 5]
            else:
                diff_tags = [3, 4, 5]
            event_title = f"历史切片 · {dec_ym[:4]} 年周期演进"
            decode = []  # 构建后再补全带实际收益的解码

        reveal_obj = {
            "source": "real",
            "true_period": true_period,
            "event_title": event_title,
            "dominant_regime": dom_regime,
            "secondary_regimes": sec_regimes,
            "t0_observable_regime": t0_obs_regime,
            "is_surprise_shift": is_surprise,
            "synthetic_params": None,
            "mechanism_decode": decode,
        }

        ep = build_episode_from_panel(
            panel=panel,
            decision_idx=idx,
            episode_id=f"real_{seq_no:04d}",
            difficulty_tags=diff_tags,
            reveal_obj=reveal_obj,
            rng_seed=10000 + idx,
        )
        if not ep["reveal"]["mechanism_decode"]:
            ep["reveal"]["mechanism_decode"] = default_decode_for_regime(
                dom_regime, ep["future_engine"]["strategy_summary_12m"]
            )
        episodes.append(ep)
        regime_counts[dom_regime] = regime_counts.get(dom_regime, 0) + 1

    out_path = PROC_DIR / "real_episodes.json"
    out_path.write_text(json.dumps(episodes, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Saved {out_path}: {len(episodes)} real episodes")
    print(f"[INFO] Real regime distribution: {regime_counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
