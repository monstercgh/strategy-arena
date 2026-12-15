"""WP-01: 清洗 FRED 与 Kenneth French 原始数据，构建严格防前视的月度跨资产面板。

输出: data/processed/real_monthly_panel.json
仅依赖 Python 3.14 标准库 + numpy。
"""

import csv
import io
import json
import math
import re
import sys
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw"
PROC_DIR = ROOT / "data" / "processed"
PROC_DIR.mkdir(parents=True, exist_ok=True)


def parse_fred_monthly(sid: str) -> Dict[str, float]:
    """解析 FRED CSV，按 YYYY-MM 聚合（同月多条如周度 NFCI 取月末最后一条）。"""
    path = RAW_DIR / f"fred_{sid}.csv"
    if not path.exists():
        raise FileNotFoundError(f"Missing FRED raw file: {path}")
    out: Dict[str, float] = {}
    with path.open("r", encoding="utf-8", errors="replace") as f:
        reader = csv.reader(f)
        header = next(reader, None)
        if not header:
            return out
        for row in reader:
            if len(row) < 2:
                continue
            dt = row[0].strip()
            val_s = row[1].strip()
            if len(dt) < 7 or not val_s or val_s == ".":
                continue
            try:
                val = float(val_s)
            except ValueError:
                continue
            if math.isnan(val) or math.isinf(val):
                continue
            ym = dt[:7]  # YYYY-MM
            out[ym] = val  # FRED 按日期升序，覆盖即取月末最后值
    return out


def parse_kf_monthly_zip(zname: str) -> Tuple[List[str], Dict[str, Dict[str, Optional[float]]]]:
    """解析 Ken French ZIP 中第一张月度 Value-Weighted 表（严格遇空行或 Annual/Equal 停止）。"""
    path = RAW_DIR / f"kf_{zname}"
    if not path.exists():
        raise FileNotFoundError(f"Missing Ken French raw file: {path}")

    with zipfile.ZipFile(path, "r") as zf:
        csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
        if not csv_names:
            raise ValueError(f"No CSV inside {zname}")
        raw_text = zf.read(csv_names[0]).decode("latin-1", errors="replace")

    lines = raw_text.splitlines()
    date_re = re.compile(r"^\s*(\d{6})\s*,")

    headers: List[str] = []
    data: Dict[str, Dict[str, Optional[float]]] = {}
    in_table = False

    for idx, line in enumerate(lines):
        m = date_re.match(line)
        if not in_table:
            if m:
                # 回溯寻找紧邻的表头行
                for back in range(idx - 1, max(-1, idx - 5), -1):
                    cand = lines[back].strip()
                    if cand and "," in cand:
                        cols = [c.strip() for c in lines[back].split(",")]
                        headers = cols[1:]  # 第 0 列为空/日期
                        break
                if not headers:
                    raise ValueError(f"Could not find header in {zname}")
                in_table = True
            else:
                continue

        if in_table:
            stripped = line.strip()
            if not stripped:
                break
            low = stripped.lower()
            if "annual" in low or "equal" in low:
                break
            if not m:
                break
            parts = [p.strip() for p in line.split(",")]
            ym_raw = parts[0]
            ym = f"{ym_raw[:4]}-{ym_raw[4:6]}"
            row_dict: Dict[str, Optional[float]] = {}
            for col_name, val_s in zip(headers, parts[1:]):
                if not col_name:
                    continue
                try:
                    v = float(val_s)
                    if v <= -99.0:
                        row_dict[col_name] = None
                    else:
                        row_dict[col_name] = v / 100.0
                except ValueError:
                    row_dict[col_name] = None
            data[ym] = row_dict

    return headers, data


def prev_month(ym: str, k: int = 1) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    total = y * 12 + (m - 1) - k
    ny, nm = divmod(total, 12)
    return f"{ny:04d}-{nm + 1:02d}"


def build_month_list(start_ym: str, end_ym: str) -> List[str]:
    res = []
    y, m = int(start_ym[:4]), int(start_ym[5:7])
    ey, em = int(end_ym[:4]), int(end_ym[5:7])
    while (y, m) <= (ey, em):
        res.append(f"{y:04d}-{m:02d}")
        m += 1
        if m > 12:
            m = 1
            y += 1
    return res


def extract_beta_legs(
    beta_headers: List[str],
    beta_data: Dict[str, Dict[str, Optional[float]]],
    ym: str,
) -> Tuple[Optional[float], Optional[float]]:
    """提取低 Beta (最低2十分位均值或 Lo 20) 与高 Beta (最高2十分位均值或 Hi 20)。"""
    row = beta_data.get(ym)
    if not row:
        return None, None
    # 优先使用 Lo 10 + 次低10分位，以及 次高10分位 + Hi 10
    low_keys = [k for k in beta_headers if k in ("Lo 10", "2-Dec", "Dec 2")]
    high_keys = [k for k in beta_headers if k in ("9-Dec", "Dec 9", "Hi 10")]
    if len(low_keys) >= 2 and len(high_keys) >= 2:
        l_vals = [row.get(k) for k in low_keys[:2]]
        h_vals = [row.get(k) for k in high_keys[:2]]
        if all(v is not None for v in l_vals) and all(v is not None for v in h_vals):
            return float(np.mean(l_vals)), float(np.mean(h_vals))
    # 备选：Lo 20 与 Hi 20（数学上等价于最低/最高 2 十分位组合）
    if row.get("Lo 20") is not None and row.get("Hi 20") is not None:
        return float(row["Lo 20"]), float(row["Hi 20"])
    return None, None


def fill_foreign_rate(
    months: List[str],
    raw_series: Dict[str, float],
    tb3ms_series: Dict[str, float],
    default_spread: float,
    label: str,
) -> List[float]:
    """严格无前视填充外国短端利率：
    - 早期缺失：tb3ms + default_spread（下限 0.0）
    - 局部/尾部缺失：最多 forward-fill 6 个月，超过 6 个月用 tb3ms + 过去可用利差均值（仅用历史！）
    """
    out: List[float] = []
    last_val: Optional[float] = None
    stale_count = 0
    hist_spreads: List[float] = []
    fallback_count = 0

    for ym in months:
        us_r = tb3ms_series[ym]
        v = raw_series.get(ym)
        if v is not None:
            out.append(v)
            last_val = v
            stale_count = 0
            hist_spreads.append(v - us_r)
        else:
            fallback_count += 1
            if last_val is not None and stale_count < 6:
                out.append(last_val)
                stale_count += 1
            else:
                spread = float(np.mean(hist_spreads[-36:])) if hist_spreads else default_spread
                out.append(max(0.0, us_r + spread))
                stale_count += 1

    if fallback_count > 0:
        print(f"[INFO] {label}: {fallback_count}/{len(months)} months used causal fallback (no backfill)")
    return out


def main() -> int:
    fred_ids = [
        "CPIAUCSL", "INDPRO", "UNRATE", "FEDFUNDS", "TB3MS", "GS10",
        "BAA10YM", "NFCI", "WTISPLC", "PPIACO", "EXJPUS", "EXUSUK", "EXUSAL",
        "IRSTCI01JPM156N", "IRSTCI01GBM156N", "IRSTCI01AUM156N",
    ]
    fred = {sid: parse_fred_monthly(sid) for sid in fred_ids}

    ff5_h, ff5 = parse_kf_monthly_zip("F-F_Research_Data_5_Factors_2x3_CSV.zip")
    mom_h, mom = parse_kf_monthly_zip("F-F_Momentum_Factor_CSV.zip")
    strev_h, strev = parse_kf_monthly_zip("F-F_ST_Reversal_Factor_CSV.zip")
    beta_h, beta = parse_kf_monthly_zip("Portfolios_Formed_on_BETA_CSV.zip")

    mom_col = mom_h[0]
    strev_col = strev_h[0]
    print(f"[INFO] KF headers -> FF5: {ff5_h}, Mom: {mom_col}, ST_Rev: {strev_col}, Beta sample: {beta_h[:6]} ... {beta_h[-4:]}")

    # 确定共同有效结束月份（核心序列均有值）
    core_maps = [
        fred["CPIAUCSL"], fred["INDPRO"], fred["UNRATE"],
        fred["TB3MS"], fred["GS10"], fred["BAA10YM"], fred["NFCI"],
        fred["WTISPLC"], fred["PPIACO"], fred["EXJPUS"], fred["EXUSUK"], fred["EXUSAL"],
        ff5, mom, strev, beta,
    ]
    start_ym = "1971-02"  # 需要 1971-01 作为 t-1 基准计算首月回报与滞后
    end_ym = min(max(m.keys()) for m in core_maps)
    print(f"[INFO] Common window: {start_ym} -> {end_ym}")

    months = build_month_list(start_ym, end_ym)

    # 验证核心序列在 [1971-01 .. end_ym] 无空洞（允许极个别月对 FRED 价格做最多 1M 前值填充）
    def get_causal(m_dict: Dict[str, float], ym: str) -> float:
        if ym in m_dict:
            return m_dict[ym]
        pm = prev_month(ym, 1)
        if pm in m_dict:
            return m_dict[pm]
        pm2 = prev_month(ym, 2)
        if pm2 in m_dict:
            return m_dict[pm2]
        raise KeyError(f"Missing core value at {ym}")

    tb3ms_aligned = {ym: get_causal(fred["TB3MS"], ym) for ym in [prev_month(start_ym, 1)] + months}
    rate_jp_list = fill_foreign_rate(
        [prev_month(start_ym, 1)] + months, fred["IRSTCI01JPM156N"], tb3ms_aligned, -1.5, "rate_jp"
    )
    rate_uk_list = fill_foreign_rate(
        [prev_month(start_ym, 1)] + months, fred["IRSTCI01GBM156N"], tb3ms_aligned, 1.0, "rate_uk"
    )
    rate_au_list = fill_foreign_rate(
        [prev_month(start_ym, 1)] + months, fred["IRSTCI01AUM156N"], tb3ms_aligned, 1.2, "rate_au"
    )

    all_months_with_prev = [prev_month(start_ym, 1)] + months
    rate_jp = dict(zip(all_months_with_prev, rate_jp_list))
    rate_uk = dict(zip(all_months_with_prev, rate_uk_list))
    rate_au = dict(zip(all_months_with_prev, rate_au_list))

    # 预先计算全历史宏观 YoY（严格仅用 t 与 t-12）
    def cpi_yoy_at(ym: str) -> float:
        return (get_causal(fred["CPIAUCSL"], ym) / get_causal(fred["CPIAUCSL"], prev_month(ym, 12)) - 1.0) * 100.0

    def indpro_yoy_at(ym: str) -> float:
        return (get_causal(fred["INDPRO"], ym) / get_causal(fred["INDPRO"], prev_month(ym, 12)) - 1.0) * 100.0

    panel: Dict[str, List] = {
        "months": [],
        # 跨资产基础回报（十进制小数）
        "r_eq": [],
        "r_bond": [],
        "r_comm": [],
        "r_rf": [],
        "r_fx_carry_raw": [],
        "funding_spread_m": [],
        # Ken French 因子（十进制小数）
        "mkt_rf": [],
        "smb": [],
        "hml": [],
        "rmw": [],
        "cma": [],
        "mom": [],
        "st_rev": [],
        "beta_low": [],
        "beta_high": [],
        # 市场即时可见利率与管道（% 或指数值）
        "tb3ms": [],
        "fedfunds": [],
        "gs10": [],
        "curve_10y_3m": [],
        "baa_spread": [],
        "nfci": [],
        # 原始当月宏观（仅用于事后分析，严禁用于决策前特征）
        "raw_cpi_yoy": [],
        "raw_indpro_yoy": [],
        "raw_unrate": [],
        # 严格 +1M 滞后观测宏观（决策时点 t 真实可见！）
        "obs_cpi_yoy": [],
        "obs_indpro_yoy": [],
        "obs_unrate": [],
    }

    for ym in months:
        pm = prev_month(ym, 1)

        # 1. Ken French 因子
        f5 = ff5.get(ym, {})
        mkt_rf_v = f5.get("Mkt-RF")
        rf_v = f5.get("RF")
        hml_v = f5.get("HML")
        rmw_v = f5.get("RMW")
        smb_v = f5.get("SMB")
        cma_v = f5.get("CMA")
        mom_v = mom.get(ym, {}).get(mom_col)
        strev_v = strev.get(ym, {}).get(strev_col)
        b_low, b_high = extract_beta_legs(beta_h, beta, ym)

        if any(x is None for x in (mkt_rf_v, rf_v, hml_v, rmw_v, mom_v, strev_v, b_low, b_high)):
            continue

        # 2. 资产回报
        r_rf_v = float(rf_v)
        r_eq_v = float(mkt_rf_v) + r_rf_v

        y_prev = get_causal(fred["GS10"], pm) / 100.0
        y_curr = get_causal(fred["GS10"], ym) / 100.0
        d_mod = 9.5 if y_prev < 0.005 else (1.0 - (1.0 + y_prev / 2.0) ** (-20.0)) / y_prev
        conv = 0.5 * d_mod * (d_mod + 1.0)
        dy = y_curr - y_prev
        r_bond_v = float(np.clip(y_prev / 12.0 - d_mod * dy + 0.5 * conv * dy * dy, -0.15, 0.15))

        r_wti = get_causal(fred["WTISPLC"], ym) / get_causal(fred["WTISPLC"], pm) - 1.0
        r_ppi = get_causal(fred["PPIACO"], ym) / get_causal(fred["PPIACO"], pm) - 1.0
        r_comm_v = float(np.clip(0.6 * r_wti + 0.4 * r_ppi, -0.45, 0.55))

        nfci_v = get_causal(fred["NFCI"], ym)
        stress = max(0.0, nfci_v)
        fspread_v = (0.003 + 0.018 * stress + 0.012 * stress * stress) / 12.0

        # 3. G4 FX Carry（t-1 利率排序，作用于 t 月）
        spot_rets = {
            "USD": 0.0,
            "GBP": get_causal(fred["EXUSUK"], ym) / get_causal(fred["EXUSUK"], pm) - 1.0,
            "AUD": get_causal(fred["EXUSAL"], ym) / get_causal(fred["EXUSAL"], pm) - 1.0,
            "JPY": get_causal(fred["EXJPUS"], pm) / get_causal(fred["EXJPUS"], ym) - 1.0,
        }
        prev_rates = {
            "USD": tb3ms_aligned[pm],
            "GBP": rate_uk[pm],
            "AUD": rate_au[pm],
            "JPY": rate_jp[pm],
        }
        ranked = sorted(prev_rates.keys(), key=lambda c: prev_rates[c])
        short_ccys = ranked[:2]
        long_ccys = ranked[2:]
        long_leg = 0.5 * sum(spot_rets[c] + prev_rates[c] / 1200.0 for c in long_ccys)
        short_leg = 0.5 * sum(spot_rets[c] + prev_rates[c] / 1200.0 for c in short_ccys)
        r_fx_carry_v = float(np.clip(long_leg - short_leg - 0.0008, -0.25, 0.25))

        tb3_v = get_causal(fred["TB3MS"], ym)
        ff_v = get_causal(fred["FEDFUNDS"], ym)
        gs10_v = get_causal(fred["GS10"], ym)
        baa_v = get_causal(fred["BAA10YM"], ym)

        # 4. 宏观当月原始值 & 严格 +1M 滞后观测值
        raw_cpi = cpi_yoy_at(ym)
        raw_ind = indpro_yoy_at(ym)
        raw_unr = get_causal(fred["UNRATE"], ym)

        obs_cpi = cpi_yoy_at(pm)
        obs_ind = indpro_yoy_at(pm)
        obs_unr = get_causal(fred["UNRATE"], pm)

        panel["months"].append(ym)
        panel["r_eq"].append(round(r_eq_v, 6))
        panel["r_bond"].append(round(r_bond_v, 6))
        panel["r_comm"].append(round(r_comm_v, 6))
        panel["r_rf"].append(round(r_rf_v, 6))
        panel["r_fx_carry_raw"].append(round(r_fx_carry_v, 6))
        panel["funding_spread_m"].append(round(fspread_v, 6))

        panel["mkt_rf"].append(round(float(mkt_rf_v), 6))
        panel["smb"].append(round(float(smb_v or 0.0), 6))
        panel["hml"].append(round(float(hml_v), 6))
        panel["rmw"].append(round(float(rmw_v), 6))
        panel["cma"].append(round(float(cma_v or 0.0), 6))
        panel["mom"].append(round(float(mom_v), 6))
        panel["st_rev"].append(round(float(strev_v), 6))
        panel["beta_low"].append(round(float(b_low), 6))
        panel["beta_high"].append(round(float(b_high), 6))

        panel["tb3ms"].append(round(tb3_v, 4))
        panel["fedfunds"].append(round(ff_v, 4))
        panel["gs10"].append(round(gs10_v, 4))
        panel["curve_10y_3m"].append(round(gs10_v - tb3_v, 4))
        panel["baa_spread"].append(round(baa_v, 4))
        panel["nfci"].append(round(nfci_v, 4))

        panel["raw_cpi_yoy"].append(round(raw_cpi, 4))
        panel["raw_indpro_yoy"].append(round(raw_ind, 4))
        panel["raw_unrate"].append(round(raw_unr, 4))

        panel["obs_cpi_yoy"].append(round(obs_cpi, 4))
        panel["obs_indpro_yoy"].append(round(obs_ind, 4))
        panel["obs_unrate"].append(round(obs_unr, 4))

    # 严苛完整性校验：确保无 NaN / Inf
    n = len(panel["months"])
    for k, arr in panel.items():
        if k == "months":
            continue
        assert len(arr) == n, f"Length mismatch on {k}"
        for v in arr:
            if not math.isfinite(v):
                raise ValueError(f"Non-finite value in {k}: {v}")

    out_path = PROC_DIR / "real_monthly_panel.json"
    out_path.write_text(json.dumps(panel, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Saved {out_path} ({n} months: {panel['months'][0]} -> {panel['months'][-1]})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
