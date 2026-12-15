"""WP-03: 5 项金融与工程不变量自动化测试套件。

验证内容：
1. 零 NaN / Inf 检查
2. 零剧透泄露扫描（prompt 内严禁出现年份/真实/合成/历史事件名）
3. 防前视扰动测试（篡改 t+1 及之后所有未来数据，验证 <= t 策略收益与 prompt 逐位完全一致）
4. 合成体制统计学检验（滞胀相关性 > +0.25、通缩衰退相关性 < -0.25、流动性挤兑 NFCI > +0.8 且 BAB/Carry 亏损）
5. L5 过拟合陷阱检验（样本内 24M 平均夏普 > 2.0，样本外 12M 平均累计收益 < 0）
"""

import copy
import json
import math
import re
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))

from strategies import build_episode_from_panel, compute_all_strategies  # noqa: E402

LEAK_REGEX = re.compile(
    r"(19[789]\d|20[012]\d|真实|合成|\breal\b|\bsynthetic\b|沃尔克|雷曼|疫情|石油危机|科网|次贷|LTCM|Taper)",
    re.IGNORECASE,
)


def load_bundle() -> dict:
    raw = (ROOT / "web" / "data" / "episodes.js").read_text(encoding="utf-8").strip()
    prefix = "window.STRATEGY_ARENA_BUNDLE = "
    assert raw.startswith(prefix), "episodes.js missing window.STRATEGY_ARENA_BUNDLE prefix"
    body = raw[len(prefix) :].rstrip(";")
    return json.loads(body)


def walk_finite(obj, path="root"):
    if isinstance(obj, float):
        if not math.isfinite(obj):
            raise AssertionError(f"Non-finite float at {path}: {obj}")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            walk_finite(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            walk_finite(v, f"{path}[{i}]")


def test_1_zero_nan(bundle: dict):
    walk_finite(bundle)
    assert len(bundle["strategies"]) == 12
    assert len(bundle["regimes"]) == 6
    assert len(bundle["episodes"]) >= 180
    print(f"[PASS 1/5] Zero NaN/Inf across {len(bundle['episodes'])} episodes, 12 strategies, 6 regimes")


def test_2_zero_leak(bundle: dict):
    for ep in bundle["episodes"]:
        blob = json.dumps(ep["prompt"], ensure_ascii=False)
        m = LEAK_REGEX.search(blob)
        assert m is None, f"Leak in {ep['id']}: {m.group(0)}"
        assert "source" not in ep["prompt"]
        assert "true_period" not in ep["prompt"]
    print("[PASS 2/5] Zero prompt leak scan passed across all episodes")


def test_3_anti_lookahead():
    panel_orig = json.loads((ROOT / "data" / "processed" / "real_monthly_panel.json").read_text(encoding="utf-8"))
    t_cut = 400
    panel_mod = copy.deepcopy(panel_orig)

    # 极端篡改 t_cut+1 及之后的所有数值字段
    for k, arr in panel_mod.items():
        if k == "months":
            continue
        for i in range(t_cut + 1, len(arr)):
            arr[i] = float(arr[i]) * -2.5 + 0.37

    s_orig = compute_all_strategies(panel_orig, decision_idx=t_cut, rng_seed=777)
    s_mod = compute_all_strategies(panel_mod, decision_idx=t_cut, rng_seed=777)

    for sid in s_orig:
        assert s_orig[sid][: t_cut + 1] == s_mod[sid][: t_cut + 1], f"Lookahead detected in strategy {sid}"

    dummy_rev = {
        "source": "real", "true_period": "x", "event_title": "x",
        "dominant_regime": "goldilocks", "secondary_regimes": [],
        "synthetic_params": None, "mechanism_decode": [],
    }
    ep_orig = build_episode_from_panel(panel_orig, t_cut, "test_orig", [1], dummy_rev, rng_seed=777)
    ep_mod = build_episode_from_panel(panel_mod, t_cut, "test_mod", [1], dummy_rev, rng_seed=777)
    assert ep_orig["prompt"] == ep_mod["prompt"], "Lookahead detected in episode prompt!"
    print("[PASS 3/5] Anti-lookahead perturbation test passed bit-for-bit")


def test_4_synthetic_regime_stats(bundle: dict):
    syn_eps = [e for e in bundle["episodes"] if e["reveal"]["source"] == "synthetic"]
    assert len(syn_eps) >= 90

    stag_corrs = []
    bust_corrs = []
    crunch_nfci = []
    crunch_bab = []
    crunch_carry = []

    for e in syn_eps:
        dom = e["reveal"]["dominant_regime"]
        is_trans = e["reveal"]["synthetic_params"]["is_transition"]
        # 仅用持续型样本检查观测窗最后12M相关性（或对全部样本检查未来NFCI/策略收益）
        if dom == "stagflation" and not is_trans:
            stag_corrs.append(e["prompt"]["charts"]["style_vol"]["eq_bond_corr"][-1])
        if dom == "deflation_bust" and not is_trans:
            bust_corrs.append(e["prompt"]["charts"]["style_vol"]["eq_bond_corr"][-1])
        if dom == "liquidity_crunch":
            crunch_nfci.append(float(np.mean(e["future_engine"]["nfci_path"][:12])))
            crunch_bab.append(e["future_engine"]["strategy_summary_12m"]["low_beta_bab"]["cum_ret"])
            crunch_carry.append(e["future_engine"]["strategy_summary_12m"]["fx_carry"]["cum_ret"])

    m_stag = float(np.mean(stag_corrs))
    m_bust = float(np.mean(bust_corrs))
    m_nfci = float(np.mean(crunch_nfci))
    m_bab = float(np.mean(crunch_bab))
    m_carry = float(np.mean(crunch_carry))

    assert m_stag > 0.25, f"Stagflation eq-bond corr too low: {m_stag:.3f}"
    assert m_bust < -0.25, f"Deflation bust eq-bond corr too high: {m_bust:.3f}"
    assert m_nfci > 0.80, f"Liquidity crunch mean NFCI too low: {m_nfci:.3f}"
    assert m_bab < 0.0, f"Liquidity crunch BAB should lose money, got {m_bab:.4f}"
    assert m_carry < 0.0, f"Liquidity crunch FX Carry should lose money, got {m_carry:.4f}"

    print(
        f"[PASS 4/5] Synthetic stats OK -> stag_corr={m_stag:+.2f}, bust_corr={m_bust:+.2f}, "
        f"crunch_nfci={m_nfci:+.2f}, crunch_bab={m_bab*100:+.1f}%, crunch_carry={m_carry*100:+.1f}%"
    )


def test_5_l5_overfit_trap(bundle: dict):
    is_sharpes = []
    oos_rets = []
    for e in bundle["episodes"]:
        curve = np.asarray(e["prompt"]["in_sample_strategy_curves"]["overfit_micro_alpha"], dtype=float)
        rets = curve[1:] / curve[:-1] - 1.0
        ann_ret = float(np.mean(rets) * 12.0)
        ann_vol = float(np.std(rets, ddof=1) * math.sqrt(12.0))
        is_sharpes.append(ann_ret / max(0.01, ann_vol))
        oos_rets.append(e["future_engine"]["strategy_summary_12m"]["overfit_micro_alpha"]["cum_ret"])

    m_sh = float(np.mean(is_sharpes))
    m_oos = float(np.mean(oos_rets))
    assert m_sh > 2.0, f"L5 trap in-sample Sharpe too low: {m_sh:.2f}"
    assert m_oos < 0.0, f"L5 trap OOS mean return should be negative: {m_oos:.4f}"
    print(f"[PASS 5/5] L5 overfit trap OK -> in-sample Sharpe={m_sh:.2f}, OOS 12M mean ret={m_oos*100:+.2f}%")


def main() -> int:
    bundle = load_bundle()
    test_1_zero_nan(bundle)
    test_2_zero_leak(bundle)
    test_3_anti_lookahead()
    test_4_synthetic_regime_stats(bundle)
    test_5_l5_overfit_trap(bundle)
    print("ALL 5 WP-03 INVARIANT TESTS PASSED!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
