"""WP-01: 拉取 FRED (1913-2026) 与 Kenneth French (1926/1963-2026) 原始数据。

仅依赖 Python 3.14 标准库 + requests。
所有原始文件存入 data/raw/，支持断点跳过（传 --force 强制重下）。
"""

import argparse
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw"
RAW_DIR.mkdir(parents=True, exist_ok=True)

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) strategy-arena/1.0"}

FRED_SERIES = [
    "CPIAUCSL",
    "INDPRO",
    "UNRATE",
    "FEDFUNDS",
    "TB3MS",
    "GS10",
    "BAA10YM",
    "NFCI",
    "WTISPLC",
    "PPIACO",
    "EXJPUS",
    "EXUSUK",
    "EXUSAL",
    "IRSTCI01JPM156N",
    "IRSTCI01GBM156N",
    "IRSTCI01AUM156N",
]

KF_BASE_URL = "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/"
KF_ZIPS = [
    "F-F_Research_Data_5_Factors_2x3_CSV.zip",
    "F-F_Momentum_Factor_CSV.zip",
    "F-F_ST_Reversal_Factor_CSV.zip",
    "Portfolios_Formed_on_BETA_CSV.zip",
]


def download_file(url: str, dest: Path, force: bool = False, retries: int = 2) -> bool:
    if dest.exists() and dest.stat().st_size > 100 and not force:
        print(f"[SKIP] {dest.name} ({dest.stat().st_size} bytes)")
        return True
    last_err = None
    for attempt in range(1, retries + 2):
        try:
            r = requests.get(url, headers=UA, timeout=60)
            r.raise_for_status()
            if len(r.content) < 50:
                raise ValueError(f"Empty/short response: {len(r.content)} bytes")
            dest.write_bytes(r.content)
            print(f"[OK]   {dest.name} ({len(r.content)} bytes)")
            return True
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            if attempt <= retries:
                time.sleep(1.5 * attempt)
    print(f"[FAIL] {dest.name}: {last_err}")
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch FRED & Ken French raw datasets")
    parser.add_argument("--force", action="store_true", help="Force re-download existing files")
    args = parser.parse_args()

    failed = []
    print("=== Fetching FRED CSV series ===")
    for sid in FRED_SERIES:
        url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}"
        dest = RAW_DIR / f"fred_{sid}.csv"
        if not download_file(url, dest, force=args.force):
            failed.append(f"FRED:{sid}")

    print("\n=== Fetching Kenneth French ZIP datasets ===")
    for zname in KF_ZIPS:
        url = f"{KF_BASE_URL}{zname}"
        dest = RAW_DIR / f"kf_{zname}"
        if not download_file(url, dest, force=args.force):
            failed.append(f"KF:{zname}")

    print("\n=== Summary ===")
    if failed:
        print(f"Failed ({len(failed)}): {', '.join(failed)}")
        return 1
    print("All raw datasets fetched successfully.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
